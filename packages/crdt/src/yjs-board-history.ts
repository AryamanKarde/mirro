import type {
  BoardHistoryState,
  BoardMeta,
  BoardObject,
  BoardObjectPatch,
  BoardObjectUpdateEntry,
  BoardStore,
  BoardStoreListener,
  TransactionOptions,
} from "@mirro/canvas-engine";
import * as Y from "yjs";
import { BOARD_DOC_KEYS } from "./object-encoding.js";
import { TRANSACTION_ORIGINS } from "./origins.js";
import type { YjsBoardStore } from "./yjs-board-store.js";

export interface YjsBoardHistoryOptions {
  maxEntries?: number;
  coalesceWindowMs?: number;
}

const DEFAULT_MAX_ENTRIES = 100;
const DEFAULT_COALESCE_WINDOW_MS = 500;

/**
 * Collaboration-compatible undo/redo manager backed by `Y.UndoManager`.
 *
 * Preserves Mirro's existing `BoardHistory` contract (`trackedStore`,
 * `transaction`, `runWithoutHistory`, `undo`, `redo`, `clear`, `getState`,
 * `subscribe`, `dispose`) while strictly tracking ONLY local user origins so
 * undo/redo never reverts another collaborator's edits.
 */
export class YjsBoardHistory {
  private readonly baseStore: YjsBoardStore;
  private readonly undoManager: Y.UndoManager;
  private readonly maxEntries: number;
  private readonly coalesceWindowMs: number;
  private readonly listeners = new Set<BoardStoreListener>();

  private undoLabels: string[] = [];
  private redoLabels: string[] = [];
  private pendingLabel: string | null = null;
  private lastCoalesceKey: string | undefined;
  private lastTxTimestamp = 0;
  private transactionDepth = 0;
  private suspendedDepth = 0;
  private state: BoardHistoryState;
  private disposed = false;

  readonly trackedStore: BoardStore;

  private readonly handleStackItemAdded = (event: {
    type: "undo" | "redo";
  }) => {
    const label = this.pendingLabel ?? "Edit board";
    if (event.type === "undo") {
      // Y.UndoManager clears redoStack on new local edits unless we're mid-undo.
      if (this.undoManager.undoStack.length > this.undoLabels.length) {
        this.undoLabels.push(label);
        if (this.undoLabels.length > this.maxEntries) {
          this.undoManager.undoStack.splice(0, this.undoManager.undoStack.length - this.maxEntries);
          this.undoLabels.splice(0, this.undoLabels.length - this.maxEntries);
        }
        this.redoLabels = [];
      } else if (this.undoLabels.length > 0) {
        this.undoLabels[this.undoLabels.length - 1] = label;
      }
    } else if (event.type === "redo") {
      if (this.undoManager.redoStack.length > this.redoLabels.length) {
        this.redoLabels.push(label);
      }
    }
    this.emit();
  };

  private readonly handleStackItemPopped = () => {
    this.emit();
  };

  private readonly handleStackCleared = (event: {
    undoStackCleared: boolean;
    redoStackCleared: boolean;
  }) => {
    if (event.undoStackCleared) {
      this.undoLabels = [];
    }
    if (event.redoStackCleared) {
      this.redoLabels = [];
    }
    this.emit();
  };

  constructor(store: YjsBoardStore, options?: YjsBoardHistoryOptions) {
    this.baseStore = store;
    this.maxEntries = Math.max(1, options?.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.coalesceWindowMs = Math.max(0, options?.coalesceWindowMs ?? DEFAULT_COALESCE_WINDOW_MS);

    const doc = store.getDoc();
    this.undoManager = new Y.UndoManager(
      [doc.getMap(BOARD_DOC_KEYS.objects), doc.getMap(BOARD_DOC_KEYS.meta)],
      {
        trackedOrigins: new Set([TRANSACTION_ORIGINS.LOCAL_USER]),
        captureTimeout: this.coalesceWindowMs,
      },
    );

    this.undoManager.on("stack-item-added", this.handleStackItemAdded);
    this.undoManager.on("stack-item-popped", this.handleStackItemPopped);
    this.undoManager.on("stack-cleared", this.handleStackCleared);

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
        this.baseStore.dispose();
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
    const undoCount = this.undoManager.undoStack.length;
    const redoCount = this.undoManager.redoStack.length;
    return {
      canUndo: undoCount > 0,
      canRedo: redoCount > 0,
      undoCount,
      redoCount,
      undoLabel: undoCount > 0 ? (this.undoLabels[undoCount - 1] ?? "Edit board") : null,
      redoLabel: redoCount > 0 ? (this.redoLabels[redoCount - 1] ?? "Edit board") : null,
    };
  }

  private emit(): void {
    this.state = this.buildState();
    for (const listener of this.listeners) {
      listener();
    }
  }

  /**
   * Groups all synchronous mutations inside `fn` into a single collaborative
   * Y.UndoManager entry tracked under `LOCAL_USER` origin.
   */
  transaction<T>(label: string, fn: () => T, options?: TransactionOptions): T {
    if (this.suspendedDepth > 0) {
      return this.baseStore.runWithOrigin(TRANSACTION_ORIGINS.SYSTEM, fn);
    }

    const isOutermost = this.transactionDepth === 0;
    const now = Date.now();
    const coalesceKey = options?.coalesceKey;
    const windowMs = options?.coalesceWindowMs ?? this.coalesceWindowMs;

    if (isOutermost) {
      const shouldCoalesce =
        coalesceKey !== undefined &&
        coalesceKey === this.lastCoalesceKey &&
        now - this.lastTxTimestamp <= windowMs;

      if (!shouldCoalesce) {
        this.undoManager.stopCapturing();
      }

      this.pendingLabel = label;
      this.lastCoalesceKey = coalesceKey;
      this.lastTxTimestamp = now;
    }

    this.transactionDepth += 1;
    try {
      if (isOutermost) {
        let result!: T;
        this.baseStore.getDoc().transact(() => {
          result = this.baseStore.runWithOrigin(TRANSACTION_ORIGINS.LOCAL_USER, fn);
        }, TRANSACTION_ORIGINS.LOCAL_USER);
        return result;
      }
      return fn();
    } finally {
      this.transactionDepth -= 1;
      if (isOutermost) {
        this.pendingLabel = null;
        if (coalesceKey === undefined) {
          this.undoManager.stopCapturing();
        }
        this.emit();
      }
    }
  }

  /**
   * Executes mutations under `HYDRATE` origin so they bypass local undo history.
   */
  runWithoutHistory<T>(fn: () => T): T {
    this.suspendedDepth += 1;
    try {
      return this.baseStore.runWithOrigin(TRANSACTION_ORIGINS.HYDRATE, fn);
    } finally {
      this.suspendedDepth -= 1;
    }
  }

  undo(): string | null {
    if (this.undoManager.undoStack.length === 0) {
      return null;
    }
    const label = this.undoLabels.pop() ?? "Edit board";
    this.redoLabels.push(label);
    this.undoManager.undo();
    this.lastCoalesceKey = undefined;
    this.emit();
    return label;
  }

  redo(): string | null {
    if (this.undoManager.redoStack.length === 0) {
      return null;
    }
    const label = this.redoLabels.pop() ?? "Edit board";
    this.undoLabels.push(label);
    this.undoManager.redo();
    this.lastCoalesceKey = undefined;
    this.emit();
    return label;
  }

  clear(): void {
    this.undoLabels = [];
    this.redoLabels = [];
    this.lastCoalesceKey = undefined;
    this.undoManager.clear();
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
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.undoManager.off("stack-item-added", this.handleStackItemAdded);
    this.undoManager.off("stack-item-popped", this.handleStackItemPopped);
    this.undoManager.off("stack-cleared", this.handleStackCleared);
    this.undoManager.destroy();
    this.listeners.clear();
  }
}

export function createYjsBoardHistory(
  store: YjsBoardStore,
  options?: YjsBoardHistoryOptions,
): YjsBoardHistory {
  return new YjsBoardHistory(store, options);
}
