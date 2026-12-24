import type {
  BoardObject,
  BoardObjectPatch,
  BoardStore,
  GridMode,
  Point,
  Rect,
} from "@mirro/canvas-engine";
import type { RefObject } from "react";

export type ToolMode =
  | "select"
  | "hand"
  | "sticky_note"
  | "rectangle"
  | "ellipse"
  | "text"
  | "connector"
  | "frame";

export interface BoardViewportHandle {
  zoomIn(): void;
  zoomOut(): void;
  setZoom(zoom: number): void;
  fitToContent(): void;
  resetViewport(): void;
  cancelInteraction?(): void;
}

/**
 * Replaceable canvas renderer contract isolating React Flow (or any future
 * Canvas 2D / WebGL backend) from the application shell and BoardStore.
 */
export interface BoardCanvasProps {
  store: BoardStore;
  toolMode: ToolMode;
  gridMode: GridMode;
  isSpacePressed?: boolean;
  selectedObjectIds?: readonly string[];
  editingObjectId?: string | null;
  viewportRef?: RefObject<BoardViewportHandle | null>;
  onZoomChange?: (zoom: number) => void;
  onCursorWorldChange?: (point: Point | null) => void;
  onSelectedObjectIdsChange?: (ids: readonly string[]) => void;
  onEditingObjectIdChange?: (id: string | null) => void;
  onObjectCreated?: (object: BoardObject) => void;
  onUpdateObject?: (id: string, patch: BoardObjectPatch) => void;
  onMoveObjects?: (targetIds: readonly string[], delta: Point) => void;
  onResizeObject?: (id: string, rect: Rect) => void;
  onResizeConnector?: (id: string, start: Point, end: Point) => void;
}
