import type { BoardObjectPatch } from "@mirro/canvas-engine";
import { createContext, useContext } from "react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";

export interface BoardInteractionContextValue {
  selectedObjectIds: ReadonlySet<string>;
  activeDragObjectIds: ReadonlySet<string>;
  editingObjectId: string | null;
  isSelectMode: boolean;
  onObjectPointerDown: (id: string, event: ReactPointerEvent) => void;
  onObjectContextMenu: (id: string, event: ReactMouseEvent) => void;
  onStartEdit: (id: string) => void;
  onCommitObject: (id: string, patch: BoardObjectPatch) => void;
  onFinishEdit: () => void;
}

const EMPTY_SET: ReadonlySet<string> = new Set<string>();
const noop = () => {};

const DEFAULT_CONTEXT: BoardInteractionContextValue = {
  selectedObjectIds: EMPTY_SET,
  activeDragObjectIds: EMPTY_SET,
  editingObjectId: null,
  isSelectMode: true,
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
