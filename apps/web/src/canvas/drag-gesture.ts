import {
  isAnchoredConnector,
  toggleSelectionId,
} from "@mirro/canvas-engine";
import type { BoardObject, Point } from "@mirro/canvas-engine";
import type { DragPreviewState, ResizePreviewState } from "./interaction-state.js";

export type DragPointerUpOutcome =
  | { kind: "move"; objectIds: readonly string[]; delta: Point }
  | { kind: "toggle_select"; nextSelectedIds: string[] }
  | { kind: "select_single"; nextSelectedIds: string[] }
  | { kind: "noop" };

/**
 * Applies transient drag and resize previews onto a snapshot of board objects
 * without mutating BoardStore, keeping both React Flow nodes and SelectionOverlay
 * synchronized during active pointer gestures.
 */
export function applyTransientPreviews(
  objects: readonly BoardObject[],
  dragPreview: DragPreviewState | null,
  resizePreview: ResizePreviewState | null,
): readonly BoardObject[] {
  if ((!dragPreview || !dragPreview.hasMoved) && !resizePreview) {
    return objects;
  }

  const draggedSet = dragPreview?.hasMoved ? new Set(dragPreview.objectIds) : null;

  return objects.map((object) => {
    if (resizePreview?.kind === "box" && resizePreview.objectId === object.id) {
      return {
        ...object,
        x: resizePreview.currentRect.x,
        y: resizePreview.currentRect.y,
        width: resizePreview.currentRect.width,
        height: resizePreview.currentRect.height,
      };
    }

    if (
      resizePreview?.kind === "connector" &&
      resizePreview.objectId === object.id &&
      object.type === "connector"
    ) {
      const minX = Math.min(resizePreview.currentStart.x, resizePreview.currentEnd.x);
      const minY = Math.min(resizePreview.currentStart.y, resizePreview.currentEnd.y);
      const maxX = Math.max(resizePreview.currentStart.x, resizePreview.currentEnd.x);
      const maxY = Math.max(resizePreview.currentStart.y, resizePreview.currentEnd.y);
      return {
        ...object,
        start: resizePreview.currentStart,
        end: resizePreview.currentEnd,
        x: minX,
        y: minY,
        width: Math.max(1, maxX - minX),
        height: Math.max(1, maxY - minY),
      };
    }

    if (draggedSet?.has(object.id) && !object.locked && dragPreview) {
      if (object.type === "connector") {
        const isAnchored: boolean = isAnchoredConnector(object, objects);
        if (isAnchored) {
          return object;
        }
        const nextStart = {
          x: object.start.x + dragPreview.delta.x,
          y: object.start.y + dragPreview.delta.y,
        };
        const nextEnd = {
          x: object.end.x + dragPreview.delta.x,
          y: object.end.y + dragPreview.delta.y,
        };
        return {
          ...object,
          start: nextStart,
          end: nextEnd,
          x: Math.min(nextStart.x, nextEnd.x),
          y: Math.min(nextStart.y, nextEnd.y),
          width: Math.max(1, Math.abs(nextEnd.x - nextStart.x)),
          height: Math.max(1, Math.abs(nextEnd.y - nextStart.y)),
        };
      }

      return {
        ...object,
        x: object.x + dragPreview.delta.x,
        y: object.y + dragPreview.delta.y,
      };
    }

    return object;
  });
}

/**
 * Advances an active drag gesture from a pointer move sample.
 * Returns null when movement has not yet crossed the drag threshold or the target is locked.
 */
export function resolveDragPointerMove(
  activeDrag: DragPreviewState,
  localPoint: Point,
  worldPoint: Point,
  thresholdPx: number,
): DragPreviewState | null {
  const screenDist = Math.hypot(
    localPoint.x - activeDrag.startScreen.x,
    localPoint.y - activeDrag.startScreen.y,
  );
  if (!activeDrag.hasMoved && screenDist < thresholdPx) {
    return null;
  }
  if (activeDrag.clickedLocked || activeDrag.objectIds.length === 0) {
    return null;
  }
  const delta: Point = {
    x: worldPoint.x - activeDrag.startWorld.x,
    y: worldPoint.y - activeDrag.startWorld.y,
  };
  return {
    ...activeDrag,
    delta,
    hasMoved: true,
  };
}

/**
 * Resolves the final action when a pointer drag gesture ends.
 */
export function resolveDragPointerUp(
  activeDrag: DragPreviewState,
  currentSelectedIds: readonly string[],
): DragPointerUpOutcome {
  if (activeDrag.hasMoved) {
    if (
      activeDrag.objectIds.length > 0 &&
      (activeDrag.delta.x !== 0 || activeDrag.delta.y !== 0)
    ) {
      return {
        kind: "move",
        objectIds: activeDrag.objectIds,
        delta: activeDrag.delta,
      };
    }
    return { kind: "noop" };
  }

  if (activeDrag.isShiftClick) {
    return {
      kind: "toggle_select",
      nextSelectedIds: toggleSelectionId(currentSelectedIds, activeDrag.clickedId),
    };
  }

  return {
    kind: "select_single",
    nextSelectedIds: [activeDrag.clickedId],
  };
}
