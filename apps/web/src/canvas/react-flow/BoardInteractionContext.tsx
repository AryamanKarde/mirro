import type { BoardObjectPatch } from "@mirro/canvas-engine";
import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";

export type NodeInteractionListener = () => void;

const FLAG_SELECTED = 1;
const FLAG_DRAGGING = 2;
const FLAG_EDITING = 4;

export interface BoardNodeFlags {
  readonly isSelected: boolean;
  readonly isDragging: boolean;
  readonly isEditing: boolean;
}

/**
 * Per-node external subscription store preventing unrelated canvas nodes from
 * re-rendering when selection, drag membership, or inline edit target changes.
 */
export interface BoardInteractionStore {
  getFlagsMask(id: string): number;
  subscribeNode(id: string, listener: NodeInteractionListener): () => void;
  sync(
    selectedIds: ReadonlySet<string>,
    draggingIds: ReadonlySet<string>,
    editingObjectId: string | null,
  ): void;
  clear(): void;
}

export function createBoardInteractionStore(): BoardInteractionStore {
  let selectedIds: ReadonlySet<string> = new Set<string>();
  let draggingIds: ReadonlySet<string> = new Set<string>();
  let editingId: string | null = null;
  const listenersById = new Map<string, Set<NodeInteractionListener>>();

  const notifyId = (id: string) => {
    const set = listenersById.get(id);
    if (!set) {
      return;
    }
    for (const listener of set) {
      listener();
    }
  };

  const diffSets = (
    prev: ReadonlySet<string>,
    next: ReadonlySet<string>,
    out: Set<string>,
  ) => {
    if (prev === next) {
      return;
    }
    for (const id of prev) {
      if (!next.has(id)) {
        out.add(id);
      }
    }
    for (const id of next) {
      if (!prev.has(id)) {
        out.add(id);
      }
    }
  };

  return {
    getFlagsMask(id: string): number {
      let mask = 0;
      if (selectedIds.has(id)) mask |= FLAG_SELECTED;
      if (draggingIds.has(id)) mask |= FLAG_DRAGGING;
      if (editingId === id) mask |= FLAG_EDITING;
      return mask;
    },

    subscribeNode(id: string, listener: NodeInteractionListener): () => void {
      let set = listenersById.get(id);
      if (!set) {
        set = new Set<NodeInteractionListener>();
        listenersById.set(id, set);
      }
      set.add(listener);
      return () => {
        const current = listenersById.get(id);
        if (!current) {
          return;
        }
        current.delete(listener);
        if (current.size === 0) {
          listenersById.delete(id);
        }
      };
    },

    sync(
      nextSelectedIds: ReadonlySet<string>,
      nextDraggingIds: ReadonlySet<string>,
      nextEditingId: string | null,
    ): void {
      const dirty = new Set<string>();
      diffSets(selectedIds, nextSelectedIds, dirty);
      diffSets(draggingIds, nextDraggingIds, dirty);
      if (editingId !== nextEditingId) {
        if (editingId !== null) dirty.add(editingId);
        if (nextEditingId !== null) dirty.add(nextEditingId);
      }

      selectedIds = nextSelectedIds;
      draggingIds = nextDraggingIds;
      editingId = nextEditingId;

      if (dirty.size === 0 || listenersById.size === 0) {
        return;
      }
      for (const id of dirty) {
        notifyId(id);
      }
    },

    clear(): void {
      listenersById.clear();
    },
  };
}

export interface BoardInteractionContextValue {
  interactionStore: BoardInteractionStore;
  isSelectMode: boolean;
  isReadOnly: boolean;
  onObjectPointerDown: (id: string, event: ReactPointerEvent) => void;
  onObjectContextMenu: (id: string, event: ReactMouseEvent) => void;
  onStartEdit: (id: string) => void;
  onCommitObject: (id: string, patch: BoardObjectPatch) => void;
  onFinishEdit: () => void;
}

const DEFAULT_STORE = createBoardInteractionStore();
const noop = () => {};

const DEFAULT_CONTEXT: BoardInteractionContextValue = {
  interactionStore: DEFAULT_STORE,
  isSelectMode: true,
  isReadOnly: false,
  onObjectPointerDown: noop,
  onObjectContextMenu: noop,
  onStartEdit: noop,
  onCommitObject: noop,
  onFinishEdit: noop,
};

export const BoardInteractionContext =
  createContext<BoardInteractionContextValue>(DEFAULT_CONTEXT);

export function useBoardInteraction(): BoardInteractionContextValue {
  return useContext(BoardInteractionContext);
}

/**
 * Subscribes a single canvas node strictly to its own selected/dragging/editing flags.
 */
export function useBoardNodeFlags(id: string): BoardNodeFlags {
  const { interactionStore } = useContext(BoardInteractionContext);
  const subscribe = useCallback(
    (listener: NodeInteractionListener) => interactionStore.subscribeNode(id, listener),
    [id, interactionStore],
  );
  const getSnapshot = useCallback(
    () => interactionStore.getFlagsMask(id),
    [id, interactionStore],
  );
  const mask = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return {
    isSelected: (mask & FLAG_SELECTED) !== 0,
    isDragging: (mask & FLAG_DRAGGING) !== 0,
    isEditing: (mask & FLAG_EDITING) !== 0,
  };
}
