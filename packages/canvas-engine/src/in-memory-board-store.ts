import type { BoardObjectUpdateEntry, BoardStore, BoardStoreListener } from "./board-store.js";
import { getRectBounds } from "./geometry.js";
import type { Rect } from "./geometry.js";
import { computeConnectorBounds } from "./object-factory.js";
import { getBoardObjectBounds } from "./types.js";
import type { BoardMeta, BoardObject, BoardObjectPatch, BoardSnapshot } from "./types.js";

export interface InMemoryBoardStoreOptions {
  meta?: Partial<BoardMeta>;
  initialObjects?: readonly BoardObject[];
}

function cloneBoardObject<T extends BoardObject>(object: T): T {
  if (object.type === "connector") {
    return {
      ...object,
      start: { ...object.start },
      end: { ...object.end },
      ...(object.startAnchor ? { startAnchor: { ...object.startAnchor } } : {}),
      ...(object.endAnchor ? { endAnchor: { ...object.endAnchor } } : {}),
    };
  }
  return { ...object };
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

/**
 * Pure in-memory implementation of BoardStore for local/offline whiteboard usage
 * and unit testing. Emits a new immutable snapshot reference on every mutation.
 */
export class InMemoryBoardStore implements BoardStore {
  private meta: BoardMeta;
  private objects: BoardObject[];
  private objectsById: Map<string, number>;
  private version = 0;
  private snapshot: BoardSnapshot;
  private readonly listeners = new Set<BoardStoreListener>();

  constructor(options?: InMemoryBoardStoreOptions) {
    this.meta = createDefaultMeta(options?.meta);
    this.objects = [];
    this.objectsById = new Map<string, number>();

    if (options?.initialObjects) {
      for (const object of options.initialObjects) {
        if (this.objectsById.has(object.id)) {
          throw new Error(`Duplicate board object id "${object.id}" in initialObjects`);
        }
        this.objectsById.set(object.id, this.objects.length);
        this.objects.push(cloneBoardObject(object));
      }
    }

    this.snapshot = this.buildSnapshot();
  }

  private buildSnapshot(): BoardSnapshot {
    // Structural sharing: objects stored internally are already defensively cloned on write,
    // so unchanged object references stay stable across commits for O(1) diffing and memoization.
    return {
      meta: { ...this.meta },
      objects: this.objects.slice(),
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

  private rebuildIndex(): void {
    this.objectsById = new Map<string, number>();
    for (let i = 0; i < this.objects.length; i += 1) {
      const object = this.objects[i];
      if (object) {
        this.objectsById.set(object.id, i);
      }
    }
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
    const index = this.objectsById.get(id);
    if (index === undefined) {
      return undefined;
    }
    const found = this.objects[index];
    return found ? cloneBoardObject(found) : undefined;
  }

  getContentBounds(): Rect | null {
    if (this.objects.length === 0) {
      return null;
    }
    return getRectBounds(this.objects.map(getBoardObjectBounds));
  }

  private applyPatch(current: BoardObject, patch: BoardObjectPatch): BoardObject {
    const updated = {
      ...current,
      ...patch,
      id: current.id,
      type: current.type,
    } as BoardObject;

    const updatedRecord = updated as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(patch)) {
      if (key !== "id" && key !== "type" && value === undefined) {
        delete updatedRecord[key];
      }
    }

    if (updated.type === "connector") {
      updated.start = { ...updated.start };
      updated.end = { ...updated.end };
      if (updated.startAnchor) {
        updated.startAnchor = { ...updated.startAnchor };
      }
      if (updated.endAnchor) {
        updated.endAnchor = { ...updated.endAnchor };
      }
      const patchRecord = patch as Record<string, unknown>;
      const hasExplicitBounds =
        typeof patchRecord["x"] === "number" &&
        typeof patchRecord["y"] === "number" &&
        typeof patchRecord["width"] === "number" &&
        typeof patchRecord["height"] === "number";
      if (!hasExplicitBounds && ("start" in patchRecord || "end" in patchRecord)) {
        const bounds = computeConnectorBounds(updated.start, updated.end);
        updated.x = bounds.x;
        updated.y = bounds.y;
        updated.width = bounds.width;
        updated.height = bounds.height;
      }
    }

    return updated;
  }

  addObject(object: BoardObject): void {
    if (this.objectsById.has(object.id)) {
      throw new Error(`Board object with id "${object.id}" already exists`);
    }
    this.objectsById.set(object.id, this.objects.length);
    this.objects.push(cloneBoardObject(object));
    this.commit();
  }

  addObjects(objects: readonly BoardObject[]): void {
    if (objects.length === 0) {
      return;
    }
    const seen = new Set<string>();
    for (const object of objects) {
      if (this.objectsById.has(object.id) || seen.has(object.id)) {
        throw new Error(`Board object with id "${object.id}" already exists`);
      }
      seen.add(object.id);
    }
    for (const object of objects) {
      this.objectsById.set(object.id, this.objects.length);
      this.objects.push(cloneBoardObject(object));
    }
    this.commit();
  }

  updateObject(id: string, patch: BoardObjectPatch): BoardObject {
    const index = this.objectsById.get(id);
    if (index === undefined) {
      throw new Error(`Board object with id "${id}" was not found`);
    }
    const current = this.objects[index];
    if (!current) {
      throw new Error(`Board object with id "${id}" was not found`);
    }

    const updated = this.applyPatch(current, patch);
    this.objects[index] = updated;
    this.commit();
    return cloneBoardObject(updated);
  }

  updateObjects(updates: readonly BoardObjectUpdateEntry[]): BoardObject[] {
    if (updates.length === 0) {
      return [];
    }
    // Validate all targets before mutating to keep batch updates atomic.
    const staged: { index: number; updated: BoardObject }[] = [];
    const latestById = new Map<string, BoardObject>();
    for (const entry of updates) {
      const index = this.objectsById.get(entry.id);
      if (index === undefined) {
        throw new Error(`Board object with id "${entry.id}" was not found`);
      }
      const base = latestById.get(entry.id) ?? this.objects[index];
      if (!base) {
        throw new Error(`Board object with id "${entry.id}" was not found`);
      }
      const updated = this.applyPatch(base, entry.patch);
      latestById.set(entry.id, updated);
      staged.push({ index, updated });
    }

    for (const item of staged) {
      this.objects[item.index] = item.updated;
    }
    this.commit();
    return staged.map((item) => cloneBoardObject(item.updated));
  }

  deleteObject(id: string): boolean {
    const index = this.objectsById.get(id);
    if (index === undefined) {
      return false;
    }
    this.objects.splice(index, 1);
    this.rebuildIndex();
    this.commit();
    return true;
  }

  deleteObjects(ids: readonly string[]): number {
    if (ids.length === 0) {
      return 0;
    }
    const toDelete = new Set<string>();
    for (const id of ids) {
      if (this.objectsById.has(id)) {
        toDelete.add(id);
      }
    }
    if (toDelete.size === 0) {
      return 0;
    }
    this.objects = this.objects.filter((object) => !toDelete.has(object.id));
    this.rebuildIndex();
    this.commit();
    return toDelete.size;
  }

  replaceObjects(objects: readonly BoardObject[]): void {
    const nextObjects: BoardObject[] = [];
    const seen = new Set<string>();
    for (const object of objects) {
      if (seen.has(object.id)) {
        throw new Error(`Duplicate board object id "${object.id}" in replaceObjects`);
      }
      seen.add(object.id);
      nextObjects.push(cloneBoardObject(object));
    }
    this.objects = nextObjects;
    this.rebuildIndex();
    this.commit();
  }

  updateBoardMeta(patch: Partial<Pick<BoardMeta, "title" | "updatedAt">>): void {
    this.meta = {
      ...this.meta,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      updatedAt: patch.updatedAt ?? new Date().toISOString(),
    };
    this.commit();
  }

  clear(): void {
    if (this.objects.length === 0) {
      return;
    }
    this.objects = [];
    this.objectsById.clear();
    this.commit();
  }

  readonly subscribe = (listener: BoardStoreListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  dispose(): void {
    this.listeners.clear();
  }
}

export function createInMemoryBoardStore(options?: InMemoryBoardStoreOptions): BoardStore {
  return new InMemoryBoardStore(options);
}
