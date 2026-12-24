import type { BoardStore, GridMode, Point } from "@mirro/canvas-engine";
import type { RefObject } from "react";

export type ToolMode = "select" | "hand";

export interface BoardViewportHandle {
  zoomIn(): void;
  zoomOut(): void;
  setZoom(zoom: number): void;
  fitToContent(): void;
  resetViewport(): void;
}

/**
 * Replaceable canvas renderer contract isolating React Flow (or any future
 * Canvas 2D / WebGL backend) from the application shell and BoardStore.
 */
export interface BoardCanvasProps {
  store: BoardStore;
  toolMode: ToolMode;
  gridMode: GridMode;
  viewportRef?: RefObject<BoardViewportHandle | null>;
  onZoomChange?: (zoom: number) => void;
  onCursorWorldChange?: (point: Point | null) => void;
}
