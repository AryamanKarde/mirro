import type {
  BoardObject,
  BoardObjectPatch,
  BoardStore,
  ConnectorAnchor,
  GridMode,
  Point,
  Rect,
  Viewport,
} from "@mirro/canvas-engine";
import type { CollaboratorState } from "@mirro/shared";
import type { RefObject } from "react";
import type { BoardTransientStore } from "./transient-store.js";

export type ToolMode =
  | "select"
  | "hand"
  | "sticky_note"
  | "rectangle"
  | "ellipse"
  | "text"
  | "connector"
  | "frame"
  | "comment";

export interface ContextMenuRequest {
  readonly screenPoint: Point;
  readonly worldPoint: Point;
  readonly targetObjectId: string | null;
}

export interface BoardViewportHandle {
  zoomIn(): void;
  zoomOut(): void;
  setZoom(zoom: number): void;
  fitToContent(): void;
  resetViewport(): void;
  panToWorld(point: Point, animate?: boolean): void;
  getViewportCenterWorld(): Point;
  getViewport(): Viewport;
  cancelInteraction?(): void;
}

export interface ConnectorConnectionPatch {
  sourceId: string | undefined;
  targetId: string | undefined;
  startAnchor: ConnectorAnchor | undefined;
  endAnchor: ConnectorAnchor | undefined;
}

/**
 * Replaceable canvas renderer contract isolating React Flow (or any future
 * Canvas 2D / WebGL backend) from the application shell and BoardStore.
 */
export interface BoardCanvasProps {
  store: BoardStore;
  toolMode: ToolMode;
  gridMode: GridMode;
  snapEnabled?: boolean;
  isSpacePressed?: boolean;
  selectedObjectIds?: readonly string[];
  editingObjectId?: string | null;
  isReadOnly?: boolean;
  canComment?: boolean;
  collaborators?: readonly CollaboratorState[];
  transientStore?: BoardTransientStore;
  viewportRef?: RefObject<BoardViewportHandle | null>;
  onZoomChange?: (zoom: number) => void;
  onCursorWorldChange?: (point: Point | null) => void;
  onSelectedObjectIdsChange?: (ids: readonly string[]) => void;
  onEditingObjectIdChange?: (id: string | null) => void;
  onObjectCreated?: (object: BoardObject) => void;
  onUpdateObject?: (id: string, patch: BoardObjectPatch) => void;
  onMoveObjects?: (targetIds: readonly string[], delta: Point) => void;
  onResizeObject?: (id: string, rect: Rect) => void;
  onResizeConnector?: (
    id: string,
    start: Point,
    end: Point,
    connectionPatch?: ConnectorConnectionPatch,
  ) => void;
  onRequestContextMenu?: (request: ContextMenuRequest) => void;
  onPlaceCommentPin?: (worldPoint: Point) => void;
}
