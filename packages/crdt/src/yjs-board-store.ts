import { getBoardObjectBounds, getRectBounds } from "@mirro/canvas-engine";
import type {
  BoardMeta,
  BoardObject,
  BoardObjectPatch,
  BoardObjectUpdateEntry,
  BoardSnapshot,
  BoardStore,
  BoardStoreListener,
  Rect,
} from "@mirro/canvas-engine";
import * as Y from "yjs";
import {
  createObject,
  createObjects,
  deleteObject,
  deleteObjects,
  replaceObjects,
  updateObject,
  updateObjects,
} from "./mutations.js";
import {
  BOARD_DOC_KEYS,
  BOARD_META_KEYS,
  cloneBoardObjectPlain,
  readBoardObjectFromEntry,
  type BoardObjectMapEntry,
} from "./object-encoding.js";
import { TRANSACTION_ORIGINS, type BoardTransactionOrigin } from "./origins.js";

export interface YjsBoardStoreOptions {
  doc?: Y.Doc;
  meta?: Partial<BoardMeta>;
  initialObjects?: readonly BoardObject[];
  origin?: BoardTransactionOrigin;
}

function createDefaultMeta(overrides?: Partial<BoardMeta>): BoardMeta {
  const now = new Date().toISOString();
  return {
    id: overrides?.id ?? "local-board",
    title: overrides?.title ?? "Untitled board",
    createdAt: overrides?.createdAt ?? now,
    updatedAt: overrides?.updatedAt ?? now,
  };
}

function sortObjects(objects: BoardObject[]): BoardObject[] {
  objects.sort((a, b) => a.zIndex - b.zIndex || a.id.localeCompare(b.id));
  return objects;
}

/**
 * Framework-independent `BoardStore` backed directly by a Yjs `Y.Doc`.
 *
 * Maintains an immutable snapshot cache with structural sharing: when a Yjs
 * transaction mutates a subset of objects, only those object references are
 * rebuilt so unchanged slots stay `===` for fast canvas diffing/memoization.
 */
export class YjsBoardStore implements BoardStore {
  readonly doc: Y.Doc;
  private readonly ownsDoc: boolean;
  private readonly objectsMap: Y.Map<BoardObjectMapEntry>;
  private readonly metaMap: Y.Map<unknown>;
  private readonly listeners = new Set<BoardStoreListener>();

  private meta: BoardMeta;
  private objectCache = new Map<string, BoardObject>();
  private version = 0;
  private snapshot: BoardSnapshot;
  private activeOrigin: BoardTransactionOrigin;
  private disposed = false;

  private readonly handleObjectsDeepChange = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
    if (this.disposed) {
      return;
    }

    const dirtyIds = new Set<string>();
    for (const event of events) {
      if (event.target === this.objectsMap && event instanceof Y.YMapEvent) {
        for (const key of event.keysChanged) {
          dirtyIds.add(key);
        }
      } else if (event.path.length > 0) {
        const rootKey = event.path[0];
        if (typeof rootKey === "string") {
          dirtyIds.add(rootKey);
        }
      }
    }

    if (dirtyIds.size === 0) {
      return;
    }

    for (const id of dirtyIds) {
      const entry = this.objectsMap.get(id);
      if (!entry) {
        this.objectCache.delete(id);
      } else {
        const decoded = readBoardObjectFromEntry(entry);
        if (decoded) {
          this.objectCache.set(id, decoded);
        } else {
          this.objectCache.delete(id);
        }
      }
    }

    this.commit();
  };

  private readonly handleMetaChange = (event: Y.YMapEvent<unknown>) => {
    if (this.disposed) {
      return;
    }
    let changed = false;
    if (event.keysChanged.has(BOARD_META_KEYS.title)) {
      const nextTitle = this.metaMap.get(BOARD_META_KEYS.title);
      if (typeof nextTitle === "string" && nextTitle !== this.meta.title) {
        this.meta = { ...this.meta, title: nextTitle };
        changed = true;
      }
    }
    if (event.keysChanged.has("updatedAt")) {
      const nextUpdatedAt = this.metaMap.get("updatedAt");
      if (typeof nextUpdatedAt === "string" && nextUpdatedAt !== this.meta.updatedAt) {
        this.meta = { ...this.meta, updatedAt: nextUpdatedAt };
        changed = true;
      }
    }
    if (changed) {
      this.commit();
    }
  };

  constructor(options?: YjsBoardStoreOptions) {
    this.ownsDoc = !options?.doc;
    this.doc = options?.doc ?? new Y.Doc();
    this.objectsMap = this.doc.getMap<BoardObjectMapEntry>(BOARD_DOC_KEYS.objects);
    this.metaMap = this.doc.getMap<unknown>(BOARD_DOC_KEYS.meta);
    this.activeOrigin = options?.origin ?? TRANSACTION_ORIGINS.LOCAL_USER;

    this.meta = createDefaultMeta(options?.meta);

    // Seed initial doc content with HYDRATE origin so UndoManager ignores initial state.
    if (options?.initialObjects && options.initialObjects.length > 0) {
      createObjects(this.doc, options.initialObjects, TRANSACTION_ORIGINS.HYDRATE);
    }

    const docTitle = this.metaMap.get(BOARD_META_KEYS.title);
    if (typeof docTitle === "string" && docTitle.length > 0) {
      this.meta = { ...this.meta, title: docTitle };
    }

    this.rebuildCacheFromDoc();
    this.snapshot = this.buildSnapshot();

    this.objectsMap.observeDeep(this.handleObjectsDeepChange);
    this.metaMap.observe(this.handleMetaChange);
  }

  private rebuildCacheFromDoc(): void {
    const nextCache = new Map<string, BoardObject>();
    this.objectsMap.forEach((raw, id) => {
      const decoded = readBoardObjectFromEntry(raw);
      if (decoded) {
        nextCache.set(id, decoded);
      }
    });
    this.objectCache = nextCache;
  }

  private buildSnapshot(): BoardSnapshot {
    const objects = sortObjects(Array.from(this.objectCache.values()));
    return {
      meta: { ...this.meta },
      objects,
      version: this.version,
    };
  }

  private commit(): void {
    this.version += 1;
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) {
      listener();
    }
  }

  getDoc(): Y.Doc {
    return this.doc;
  }

  /**
   * Executes store mutations under a specific Yjs transaction origin
   * (e.g. `TRANSACTION_ORIGINS.HYDRATE` or tagged local user origin).
   */
  runWithOrigin<T>(origin: BoardTransactionOrigin, fn: () => T): T {
    const previous = this.activeOrigin;
    this.activeOrigin = origin;
    try {
      return fn();
    } finally {
      this.activeOrigin = previous;
    }
  }

  /**
   * Applies an incoming remote binary Yjs update without polluting local undo history.
   */
  applyRemoteUpdate(
    update: Uint8Array,
    origin: BoardTransactionOrigin = TRANSACTION_ORIGINS.REMOTE_SYNC,
  ): void {
    if (update.byteLength === 0 || this.disposed) {
      return;
    }
    Y.applyUpdate(this.doc, update, origin);
  }

  /**
   * Updates local display metadata (e.g. initial board title fetched from REST)
   * without writing a Yjs transaction or advancing the document clock.
   */
  setBoardMetaLocal(patch: Partial<Pick<BoardMeta, "title" | "updatedAt">>): void {
    const nextTitle = patch.title ?? this.meta.title;
    const nextUpdatedAt = patch.updatedAt ?? this.meta.updatedAt;
    if (nextTitle === this.meta.title && nextUpdatedAt === this.meta.updatedAt) {
      return;
    }
    this.meta = { ...this.meta, title: nextTitle, updatedAt: nextUpdatedAt };
    this.commit();
  }

  /**
   * Replaces board objects (and optional title) under `HYDRATE` origin so server
   * hydration or snapshot restore does not land on the local undo stack.
   */
  hydrate(objects: readonly BoardObject[], meta?: Partial<Pick<BoardMeta, "title" | "updatedAt">>): void {
    this.runWithOrigin(TRANSACTION_ORIGINS.HYDRATE, () => {
      replaceObjects(this.doc, objects, meta?.title, TRANSACTION_ORIGINS.HYDRATE);
      if (meta?.updatedAt !== undefined) {
        this.meta = { ...this.meta, updatedAt: meta.updatedAt };
        this.commit();
      }
    });
  }

  readonly getSnapshot = (): BoardSnapshot => {
    return this.snapshot;
  };

  getBoardMeta(): BoardMeta {
    return this.snapshot.meta;
  }

  getObjects(): readonly BoardObject[] {
    return this.snapshot.objects;
  }

  getObjectById(id: string): BoardObject | undefined {
    const cached = this.objectCache.get(id);
    return cached ? cloneBoardObjectPlain(cached) : undefined;
  }

  getContentBounds(): Rect | null {
    if (this.snapshot.objects.length === 0) {
      return null;
    }
    return getRectBounds(this.snapshot.objects.map(getBoardObjectBounds));
  }

  addObject(object: BoardObject): void {
    createObject(this.doc, object, this.activeOrigin);
  }

  addObjects(objects: readonly BoardObject[]): void {
    createObjects(this.doc, objects, this.activeOrigin);
  }

  updateObject(id: string, patch: BoardObjectPatch): BoardObject {
    const result = updateObject(this.doc, id, patch, this.activeOrigin);
    if (!result) {
      throw new Error(`Board object with id "${id}" was not found`);
    }
    return cloneBoardObjectPlain(result.object);
  }

  updateObjects(updates: readonly BoardObjectUpdateEntry[]): BoardObject[] {
    const result = updateObjects(this.doc, updates, this.activeOrigin);
    return result.objects.map(cloneBoardObjectPlain);
  }

  deleteObject(id: string): boolean {
    return deleteObject(this.doc, id, this.activeOrigin) !== null;
  }

  deleteObjects(ids: readonly string[]): number {
    return deleteObjects(this.doc, ids, this.activeOrigin).deletedCount;
  }

  replaceObjects(objects: readonly BoardObject[]): void {
    const seen = new Set<string>();
    for (const object of objects) {
      if (seen.has(object.id)) {
        throw new Error(`Duplicate board object id "${object.id}" in replaceObjects`);
      }
      seen.add(object.id);
    }
    replaceObjects(this.doc, objects, undefined, this.activeOrigin);
  }

  updateBoardMeta(patch: Partial<Pick<BoardMeta, "title" | "updatedAt">>): void {
    const nextUpdatedAt = patch.updatedAt ?? new Date().toISOString();
    const titleChanged = patch.title !== undefined && patch.title !== this.meta.title;
    if (titleChanged) {
      this.doc.transact(() => {
        this.metaMap.set(BOARD_META_KEYS.title, patch.title!);
        this.metaMap.set("updatedAt", nextUpdatedAt);
      }, this.activeOrigin);
      return;
    }

    if (nextUpdatedAt !== this.meta.updatedAt) {
      this.meta = { ...this.meta, updatedAt: nextUpdatedAt };
      this.commit();
    }
  }

  clear(): void {
    if (this.objectsMap.size === 0) {
      return;
    }
    const allIds: string[] = [];
    this.objectsMap.forEach((_val, id) => {
      allIds.push(id);
    });
    deleteObjects(this.doc, allIds, this.activeOrigin);
  }

  readonly subscribe = (listener: BoardStoreListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.objectsMap.unobserveDeep(this.handleObjectsDeepChange);
    this.metaMap.unobserve(this.handleMetaChange);
    this.listeners.clear();
    if (this.ownsDoc) {
      this.doc.destroy();
    }
  }
}

export function createYjsBoardStore(options?: YjsBoardStoreOptions): YjsBoardStore {
  return new YjsBoardStore(options);
}
