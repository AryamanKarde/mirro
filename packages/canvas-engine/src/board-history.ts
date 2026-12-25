import type { BoardObjectUpdateEntry, BoardStore, BoardStoreListener } from "./board-store.js";
import type {
  BoardMeta,
  BoardObject,
  BoardObjectPatch,
  BoardSnapshot,
  ConnectorAnchor,
} from "./types.js";

export interface BoardObjectChange {
  readonly id: string;
  readonly before: BoardObject | null;
  readonly after: BoardObject | null;
}

export interface BoardMetaChange {
  readonly beforeTitle: string;
  readonly afterTitle: string;
}

export interface BoardHistoryEntry {
  readonly id: number;
  readonly label: string;
  readonly timestamp: number;
  readonly coalesceKey?: string;
  readonly objectChanges: readonly BoardObjectChange[];
  readonly metaChange?: BoardMetaChange;
}

export interface BoardHistoryState {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
}

export interface TransactionOptions {
  coalesceKey?: string;
  coalesceWindowMs?: number;
}

export interface BoardHistoryOptions {
  maxEntries?: number;
  coalesceWindowMs?: number;
  now?: () => number;
}

const DEFAULT_MAX_ENTRIES = 100;
const DEFAULT_COALESCE_WINDOW_MS = 500;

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

function areAnchorsEqual(
  a: ConnectorAnchor | undefined,
  b: ConnectorAnchor | undefined,
): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return a.mode === b.mode && a.rx === b.rx && a.ry === b.ry && a.side === b.side;
}

function areObjectsEqualIgnoringTimestamp(a: BoardObject, b: BoardObject): boolean {
  if (a.id !== b.id || a.type !== b.type) {
    return false;
  }
  if (a.type === "connector" && b.type === "connector") {
    if (
      a.start.x !== b.start.x ||
      a.start.y !== b.start.y ||
      a.end.x !== b.end.x ||
      a.end.y !== b.end.y ||
      !areAnchorsEqual(a.startAnchor, b.startAnchor) ||
      !areAnchorsEqual(a.endAnchor, b.endAnchor)
    ) {
      return false;
    }
  }

  const recordA = a as unknown as Record<string, unknown>;
  const recordB = b as unknown as Record<string, unknown>;

  for (const key in recordA) {
    if (
      !Object.prototype.hasOwnProperty.call(recordA, key) ||
      key === "updatedAt" ||
      key === "start" ||
      key === "end" ||
      key === "startAnchor" ||
      key === "endAnchor"
    ) {
      continue;
    }
    if (recordA[key] !== recordB[key]) {
      return false;
    }
  }

  for (const key in recordB) {
    if (
      !Object.prototype.hasOwnProperty.call(recordB, key) ||
      key === "updatedAt" ||
      key === "start" ||
      key === "end" ||
      key === "startAnchor" ||
      key === "endAnchor"
    ) {
      continue;
    }
    if (recordA[key] !== recordB[key]) {
      return false;
    }
  }

  return true;
}

function diffSnapshots(
  before: BoardSnapshot,
  after: BoardSnapshot,
): { objectChanges: BoardObjectChange[]; metaChange: BoardMetaChange | undefined } {
  const objectChanges: BoardObjectChange[] = [];
  const beforeObjects = before.objects;
  const afterObjects = after.objects;

  // Fast path: most mutations (move, resize, text, style, lock, reorder) keep object count
  // and array order intact. With structural sharing, unchanged slots match by reference (===)
  // in O(N) with zero Map allocations.
  let usedFastPath = false;
  if (beforeObjects.length === afterObjects.length) {
    usedFastPath = true;
    for (let i = 0; i < beforeObjects.length; i += 1) {
      const obj = beforeObjects[i]!;
      const next = afterObjects[i]!;
      if (obj === next) {
        continue;
      }
      if (obj.id !== next.id) {
        usedFastPath = false;
        objectChanges.length = 0;
        break;
      }
      if (!areObjectsEqualIgnoringTimestamp(obj, next)) {
        objectChanges.push({
          id: obj.id,
          before: cloneBoardObject(obj),
          after: cloneBoardObject(next),
        });
      }
    }
  }

  if (!usedFastPath) {
    const beforeMap = new Map<string, BoardObject>();
    for (const obj of beforeObjects) {
      beforeMap.set(obj.id, obj);
    }

    const afterMap = new Map<string, BoardObject>();
    for (const obj of afterObjects) {
      afterMap.set(obj.id, obj);
    }

    for (const obj of beforeObjects) {
      const next = afterMap.get(obj.id);
      if (obj === next) {
        continue;
      }
      if (!next) {
        objectChanges.push({
          id: obj.id,
          before: cloneBoardObject(obj),
          after: null,
        });
      } else if (!areObjectsEqualIgnoringTimestamp(obj, next)) {
        objectChanges.push({
          id: obj.id,
          before: cloneBoardObject(obj),
          after: cloneBoardObject(next),
        });
      }
    }

    for (const obj of afterObjects) {
      if (!beforeMap.has(obj.id)) {
        objectChanges.push({
          id: obj.id,
          before: null,
          after: cloneBoardObject(obj),
        });
      }
    }
  }

  const metaChange =
    before.meta.title !== after.meta.title
      ? {
          beforeTitle: before.meta.title,
          afterTitle: after.meta.title,
        }
      : undefined;

  return { objectChanges, metaChange };
}

function mergeObjectChanges(
  previous: readonly BoardObjectChange[],
  incoming: readonly BoardObjectChange[],
): BoardObjectChange[] {
  const byId = new Map<string, BoardObjectChange>();
  for (const change of previous) {
    byId.set(change.id, change);
  }

  for (const next of incoming) {
    const existing = byId.get(next.id);
    if (!existing) {
      byId.set(next.id, next);
      continue;
    }

    const before = existing.before;
    const after = next.after;

    if (before === null && after === null) {
      byId.delete(next.id);
    } else if (before !== null && after !== null && areObjectsEqualIgnoringTimestamp(before, after)) {
      byId.delete(next.id);
    } else {
      byId.set(next.id, { id: next.id, before, after });
    }
  }

  return Array.from(byId.values());
}

function objectToFullPatch(target: BoardObject, previous: BoardObject): BoardObjectPatch {
  const patch: Record<string, unknown> = { ...target };
  delete patch["id"];
  delete patch["type"];

  for (const key of Object.keys(previous)) {
    if (key !== "id" && key !== "type" && !(key in target)) {
      patch[key] = undefined;
    }
  }

  if (target.type === "connector") {
    patch["start"] = { ...target.start };
    patch["end"] = { ...target.end };
    if (target.startAnchor) {
      patch["startAnchor"] = { ...target.startAnchor };
    }
    if (target.endAnchor) {
      patch["endAnchor"] = { ...target.endAnchor };
    }
  }

  return patch as BoardObjectPatch;
}

interface ActiveTransaction {
  label: string;
  before: BoardSnapshot;
  coalesceKey?: string;
  coalesceWindowMs: number;
}

/**
 * Framework-independent diff-based undo/redo history manager for any BoardStore.
 * Exposes a `trackedStore` facade so every document mutation is captured cleanly
 * without storing transient UI state or duplicating full board snapshots per step.
 */
export class BoardHistory {
  private readonly baseStore: BoardStore;
  private readonly maxEntries: number;
  private readonly defaultCoalesceWindowMs: number;
  private readonly now: () => number;
  private readonly listeners = new Set<BoardStoreListener>();

  private undoStack: BoardHistoryEntry[] = [];
  private redoStack: BoardHistoryEntry[] = [];
  private nextEntryId = 1;
  private activeTransaction: ActiveTransaction | null = null;
  private transactionDepth = 0;
  private suspendedDepth = 0;
  private state: BoardHistoryState;

  /**
   * Drop-in BoardStore facade whose mutating methods are automatically recorded
   * in this history manager. Pass this to canvas renderers and app callbacks.
   */
  readonly trackedStore: BoardStore;

  constructor(store: BoardStore, options?: BoardHistoryOptions) {
    this.baseStore = store;
    this.maxEntries = Math.max(1, options?.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.defaultCoalesceWindowMs = Math.max(
      0,
      options?.coalesceWindowMs ?? DEFAULT_COALESCE_WINDOW_MS,
    );
    this.now = options?.now ?? (() => Date.now());
    this.state = this.buildState();

    this.trackedStore = {
      getSnapshot: () => this.baseStore.getSnapshot(),
      getBoardMeta: () => this.baseStore.getBoardMeta(),
      getObjects: () => this.baseStore.getObjects(),
      getObjectById: (id: string) => this.baseStore.getObjectById(id),
      getContentBounds: () => this.baseStore.getContentBounds(),
      subscribe: (listener: BoardStoreListener) => this.baseStore.subscribe(listener),
      dispose: () => {
        this.dispose();
        this.baseStore.dispose?.();
      },
      addObject: (object: BoardObject) =>
        this.transaction("Add object", () => this.baseStore.addObject(object)),
      addObjects: (objects: readonly BoardObject[]) =>
        this.transaction(
          objects.length === 1 ? "Add object" : "Add objects",
          () => this.baseStore.addObjects(objects),
        ),
      updateObject: (id: string, patch: BoardObjectPatch) =>
        this.transaction("Update object", () => this.baseStore.updateObject(id, patch)),
      updateObjects: (updates: readonly BoardObjectUpdateEntry[]) =>
        this.transaction(
          updates.length === 1 ? "Update object" : "Update objects",
          () => this.baseStore.updateObjects(updates),
        ),
      deleteObject: (id: string) =>
        this.transaction("Delete object", () => this.baseStore.deleteObject(id)),
      deleteObjects: (ids: readonly string[]) =>
        this.transaction(
          ids.length === 1 ? "Delete object" : "Delete objects",
          () => this.baseStore.deleteObjects(ids),
        ),
      replaceObjects: (objects: readonly BoardObject[]) =>
        this.transaction("Replace objects", () => this.baseStore.replaceObjects(objects)),
      updateBoardMeta: (patch: Partial<Pick<BoardMeta, "title" | "updatedAt">>) =>
        this.transaction("Rename board", () => this.baseStore.updateBoardMeta(patch)),
      clear: () => this.transaction("Clear board", () => this.baseStore.clear()),
    };
  }

  private buildState(): BoardHistoryState {
    const topUndo = this.undoStack[this.undoStack.length - 1];
    const topRedo = this.redoStack[this.redoStack.length - 1];
    return {
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoCount: this.undoStack.length,
      redoCount: this.redoStack.length,
      undoLabel: topUndo?.label ?? null,
      redoLabel: topRedo?.label ?? null,
    };
  }

  private emit(): void {
    this.state = this.buildState();
    for (const listener of this.listeners) {
      listener();
    }
  }

  private pushDiff(
    label: string,
    before: BoardSnapshot,
    after: BoardSnapshot,
    coalesceKey: string | undefined,
    coalesceWindowMs: number,
  ): void {
    if (before.version === after.version) {
      return;
    }

    const { objectChanges, metaChange } = diffSnapshots(before, after);
    if (objectChanges.length === 0 && metaChange === undefined) {
      return;
    }

    const timestamp = this.now();
    const top = this.undoStack[this.undoStack.length - 1];

    if (
      coalesceKey !== undefined &&
      top !== undefined &&
      top.coalesceKey === coalesceKey &&
      timestamp - top.timestamp <= coalesceWindowMs
    ) {
      const mergedObjectChanges = mergeObjectChanges(top.objectChanges, objectChanges);
      let mergedMetaChange: BoardMetaChange | undefined;
      if (top.metaChange && metaChange) {
        mergedMetaChange =
          top.metaChange.beforeTitle !== metaChange.afterTitle
            ? { beforeTitle: top.metaChange.beforeTitle, afterTitle: metaChange.afterTitle }
            : undefined;
      } else {
        mergedMetaChange = metaChange ?? top.metaChange;
      }

      if (mergedObjectChanges.length === 0 && mergedMetaChange === undefined) {
        this.undoStack.pop();
      } else {
        this.undoStack[this.undoStack.length - 1] = {
          id: top.id,
          label: top.label,
          timestamp,
          coalesceKey,
          objectChanges: mergedObjectChanges,
          ...(mergedMetaChange ? { metaChange: mergedMetaChange } : {}),
        };
      }
      this.redoStack = [];
      this.emit();
      return;
    }

    const entry: BoardHistoryEntry = {
      id: this.nextEntryId++,
      label,
      timestamp,
      ...(coalesceKey !== undefined ? { coalesceKey } : {}),
      objectChanges,
      ...(metaChange ? { metaChange } : {}),
    };

    this.undoStack.push(entry);
    if (this.undoStack.length > this.maxEntries) {
      this.undoStack.splice(0, this.undoStack.length - this.maxEntries);
    }
    this.redoStack = [];
    this.emit();
  }

  private applyEntry(entry: BoardHistoryEntry, direction: "undo" | "redo"): void {
    const toAdd: BoardObject[] = [];
    const toUpdate: BoardObjectUpdateEntry[] = [];
    const toDelete: string[] = [];

    for (const change of entry.objectChanges) {
      const from = direction === "undo" ? change.after : change.before;
      const to = direction === "undo" ? change.before : change.after;

      if (from === null && to !== null) {
        toAdd.push(cloneBoardObject(to));
      } else if (from !== null && to === null) {
        toDelete.push(change.id);
      } else if (from !== null && to !== null) {
        toUpdate.push({
          id: change.id,
          patch: objectToFullPatch(to, from),
        });
      }
    }

    this.runWithoutHistory(() => {
      const kindCount =
        (toAdd.length > 0 ? 1 : 0) + (toUpdate.length > 0 ? 1 : 0) + (toDelete.length > 0 ? 1 : 0);

      if (kindCount === 1) {
        if (toAdd.length > 0) {
          this.baseStore.addObjects(toAdd);
        } else if (toDelete.length > 0) {
          this.baseStore.deleteObjects(toDelete);
        } else if (toUpdate.length > 0) {
          this.baseStore.updateObjects(toUpdate);
        }
      } else if (kindCount > 1) {
        const deleteSet = new Set(toDelete);
        const replaceMap = new Map<string, BoardObject>();
        for (const change of entry.objectChanges) {
          const from = direction === "undo" ? change.after : change.before;
          const to = direction === "undo" ? change.before : change.after;
          if (from !== null && to !== null) {
            replaceMap.set(change.id, cloneBoardObject(to));
          }
        }

        const nextObjects: BoardObject[] = [];
        const existingIds = new Set<string>();
        for (const object of this.baseStore.getObjects()) {
          if (deleteSet.has(object.id)) {
            continue;
          }
          const replaced = replaceMap.get(object.id);
          const resolved = replaced ?? cloneBoardObject(object);
          nextObjects.push(resolved);
          existingIds.add(resolved.id);
        }
        for (const added of toAdd) {
          if (!existingIds.has(added.id)) {
            nextObjects.push(added);
            existingIds.add(added.id);
          }
        }
        this.baseStore.replaceObjects(nextObjects);
      }

      if (entry.metaChange) {
        const targetTitle =
          direction === "undo" ? entry.metaChange.beforeTitle : entry.metaChange.afterTitle;
        this.baseStore.updateBoardMeta({ title: targetTitle });
      }
    });
  }

  /**
   * Groups all synchronous mutations inside `fn` into a single history entry.
   * Nested calls fold cleanly into the outermost transaction.
   */
  transaction<T>(label: string, fn: () => T, options?: TransactionOptions): T {
    if (this.suspendedDepth > 0) {
      return fn();
    }

    const isOutermost = this.transactionDepth === 0;
    if (isOutermost) {
      this.activeTransaction = {
        label,
        before: this.baseStore.getSnapshot(),
        ...(options?.coalesceKey !== undefined ? { coalesceKey: options.coalesceKey } : {}),
        coalesceWindowMs: options?.coalesceWindowMs ?? this.defaultCoalesceWindowMs,
      };
    }

    this.transactionDepth += 1;
    try {
      return fn();
    } finally {
      this.transactionDepth -= 1;
      if (isOutermost && this.activeTransaction !== null) {
        const tx = this.activeTransaction;
        this.activeTransaction = null;
        const after = this.baseStore.getSnapshot();
        this.pushDiff(tx.label, tx.before, after, tx.coalesceKey, tx.coalesceWindowMs);
      }
    }
  }

  /**
   * Executes store mutations without recording history entries or clearing redo.
   */
  runWithoutHistory<T>(fn: () => T): T {
    this.suspendedDepth += 1;
    try {
      return fn();
    } finally {
      this.suspendedDepth -= 1;
    }
  }

  /**
   * Reverts the most recent history entry, returning its label or null if empty.
   */
  undo(): string | null {
    const entry = this.undoStack.pop();
    if (!entry) {
      return null;
    }
    this.applyEntry(entry, "undo");
    this.redoStack.push(entry);
    this.emit();
    return entry.label;
  }

  /**
   * Re-applies the most recently undone history entry, returning its label or null if empty.
   */
  redo(): string | null {
    const entry = this.redoStack.pop();
    if (!entry) {
      return null;
    }
    this.applyEntry(entry, "redo");
    this.undoStack.push(entry);
    this.emit();
    return entry.label;
  }

  /**
   * Clears both undo and redo stacks without modifying the board store.
   */
  clear(): void {
    if (this.undoStack.length === 0 && this.redoStack.length === 0) {
      return;
    }
    this.undoStack = [];
    this.redoStack = [];
    this.emit();
  }

  readonly getState = (): BoardHistoryState => {
    return this.state;
  };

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

export function createBoardHistory(
  store: BoardStore,
  options?: BoardHistoryOptions,
): BoardHistory {
  return new BoardHistory(store, options);
}
