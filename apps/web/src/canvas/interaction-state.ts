import { DUPLICATE_OFFSET } from "@mirro/canvas-engine";
import type {
  AttachmentTarget,
  BoardObject,
  ConnectorAnchor,
  ConnectorEndpointHandle,
  MarqueeMode,
  Point,
  Rect,
  ResizeHandle,
  Size,
} from "@mirro/canvas-engine";

/**
 * Transient interaction state types.
 * None of these structures are stored inside persistent BoardObject records or BoardStore.
 */

export interface BoardClipboardState {
  readonly objects: readonly BoardObject[];
  readonly pasteCount: number;
}

export interface DragPreviewState {
  readonly pointerId: number;
  readonly startWorld: Point;
  readonly startScreen: Point;
  readonly delta: Point;
  readonly objectIds: readonly string[];
  readonly hasMoved: boolean;
  readonly isShiftClick: boolean;
  readonly clickedId: string;
  readonly clickedLocked: boolean;
}

export interface BoxResizePreviewState {
  readonly kind: "box";
  readonly pointerId: number;
  readonly objectId: string;
  readonly handle: ResizeHandle;
  readonly startWorld: Point;
  readonly initialRect: Rect;
  readonly currentRect: Rect;
  readonly minSize: Size;
}

export interface ConnectorResizePreviewState {
  readonly kind: "connector";
  readonly pointerId: number;
  readonly objectId: string;
  readonly handle: ConnectorEndpointHandle;
  readonly startWorld: Point;
  readonly initialStart: Point;
  readonly initialEnd: Point;
  readonly currentStart: Point;
  readonly currentEnd: Point;
  readonly initialSourceId?: string;
  readonly initialTargetId?: string;
  readonly initialStartAnchor?: ConnectorAnchor;
  readonly initialEndAnchor?: ConnectorAnchor;
  readonly currentSourceId?: string;
  readonly currentTargetId?: string;
  readonly currentStartAnchor?: ConnectorAnchor;
  readonly currentEndAnchor?: ConnectorAnchor;
  readonly snapTarget?: AttachmentTarget | null;
}

export type ResizePreviewState = BoxResizePreviewState | ConnectorResizePreviewState;

export interface MarqueePreviewState {
  readonly pointerId: number;
  readonly startScreen: Point;
  readonly startWorld: Point;
  readonly currentWorld: Point;
  readonly mode: MarqueeMode;
  readonly baseSelectedIds: readonly string[];
  readonly hasMoved: boolean;
}

export function getResizeCursor(handle: ResizeHandle): string {
  switch (handle) {
    case "nw":
    case "se":
      return "nwse-resize";
    case "ne":
    case "sw":
      return "nesw-resize";
    case "n":
    case "s":
      return "ns-resize";
    case "e":
    case "w":
      return "ew-resize";
  }
}

function deepCloneObject(object: BoardObject): BoardObject {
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

/**
 * Snapshots selected objects into a transient in-memory clipboard structure
 * isolated from subsequent board mutations.
 */
export function cloneForClipboard(
  objects: readonly BoardObject[],
  selectedIds: readonly string[],
): BoardClipboardState | null {
  if (selectedIds.length === 0) {
    return null;
  }
  const selectedSet = new Set(selectedIds);
  const copied: BoardObject[] = [];
  for (const object of objects) {
    if (selectedSet.has(object.id)) {
      copied.push(deepCloneObject(object));
    }
  }
  if (copied.length === 0) {
    return null;
  }
  return {
    objects: copied,
    pasteCount: 0,
  };
}

/**
 * Computes progressive cascading offset for repeated pastes from the same clipboard snapshot.
 */
export function getPasteOffset(pasteCount: number): Point {
  const step = Math.max(0, pasteCount) + 1;
  return {
    x: DUPLICATE_OFFSET.x * step,
    y: DUPLICATE_OFFSET.y * step,
  };
}
