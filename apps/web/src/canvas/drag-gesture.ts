import {
  buildObjectsByIdMap,
  getObjectRectOrUndefined,
  resolveConnectorEndpoints,
  routeConnector,
  toggleSelectionId,
} from "@mirro/canvas-engine";
import type { BoardObject, ConnectorObject, Point } from "@mirro/canvas-engine";
import type { DragPreviewState, ResizePreviewState, RotatePreviewState } from "./interaction-state.js";

export type DragPointerUpOutcome =
  | { kind: "move"; objectIds: readonly string[]; delta: Point }
  | { kind: "toggle_select"; nextSelectedIds: string[] }
  | { kind: "select_single"; nextSelectedIds: string[] }
  | { kind: "noop" };

/**
 * Applies transient drag and resize previews onto a snapshot of board objects
 * without mutating BoardStore, keeping connectors dynamically attached to
 * moving/resizing shapes at full frame rate.
 */
export function applyTransientPreviews(
  objects: readonly BoardObject[],
  dragPreview: DragPreviewState | null,
  resizePreview: ResizePreviewState | null,
  rotatePreview: RotatePreviewState | null = null,
): readonly BoardObject[] {
  if ((!dragPreview || !dragPreview.hasMoved) && !resizePreview && !rotatePreview) {
    return objects;
  }

  const draggedSet = dragPreview?.hasMoved ? new Set(dragPreview.objectIds) : null;
  const affectedNonConnectorIds = new Set<string>();
  const originalById =
    draggedSet && draggedSet.size > 0 ? buildObjectsByIdMap(objects) : null;

  let anyChanged = false;
  // Pass 1: apply box drag/resize, rotation, and connector endpoint resize previews.
  const staged = objects.map((object) => {
    if (rotatePreview && rotatePreview.objectId === object.id && object.type !== "connector" && object.type !== "frame") {
      affectedNonConnectorIds.add(object.id);
      anyChanged = true;
      return {
        ...object,
        rotation: rotatePreview.currentRotation,
      };
    }

    if (resizePreview?.kind === "box" && resizePreview.objectId === object.id) {
      if (object.type !== "connector") {
        affectedNonConnectorIds.add(object.id);
      }
      anyChanged = true;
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
      anyChanged = true;
      const nextConnector: ConnectorObject = {
        ...object,
        start: resizePreview.currentStart,
        end: resizePreview.currentEnd,
      };
      if (resizePreview.currentSourceId !== undefined) {
        nextConnector.sourceId = resizePreview.currentSourceId;
      } else {
        delete nextConnector.sourceId;
      }
      if (resizePreview.currentTargetId !== undefined) {
        nextConnector.targetId = resizePreview.currentTargetId;
      } else {
        delete nextConnector.targetId;
      }
      if (resizePreview.currentStartAnchor !== undefined) {
        nextConnector.startAnchor = resizePreview.currentStartAnchor;
      } else {
        delete nextConnector.startAnchor;
      }
      if (resizePreview.currentEndAnchor !== undefined) {
        nextConnector.endAnchor = resizePreview.currentEndAnchor;
      } else {
        delete nextConnector.endAnchor;
      }
      const minX = Math.min(nextConnector.start.x, nextConnector.end.x);
      const minY = Math.min(nextConnector.start.y, nextConnector.end.y);
      const maxX = Math.max(nextConnector.start.x, nextConnector.end.x);
      const maxY = Math.max(nextConnector.start.y, nextConnector.end.y);
      return {
        ...nextConnector,
        x: minX,
        y: minY,
        width: Math.max(1, maxX - minX),
        height: Math.max(1, maxY - minY),
      };
    }

    if (draggedSet?.has(object.id) && !object.locked && dragPreview) {
      if (object.type === "connector") {
        const sourceObj = object.sourceId ? originalById?.get(object.sourceId) : undefined;
        const targetObj = object.targetId ? originalById?.get(object.targetId) : undefined;
        const sourceExists = Boolean(sourceObj && sourceObj.type !== "connector");
        const targetExists = Boolean(targetObj && targetObj.type !== "connector");
        if (sourceExists || targetExists) {
          // Single-ended connectors move their free endpoint when directly dragged.
          if (sourceExists !== targetExists) {
            anyChanged = true;
            const nextStart = sourceExists
              ? object.start
              : { x: object.start.x + dragPreview.delta.x, y: object.start.y + dragPreview.delta.y };
            const nextEnd = targetExists
              ? object.end
              : { x: object.end.x + dragPreview.delta.x, y: object.end.y + dragPreview.delta.y };
            affectedNonConnectorIds.add(sourceExists ? object.sourceId! : object.targetId!);
            return { ...object, start: nextStart, end: nextEnd };
          }
          return object;
        }
        anyChanged = true;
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

      anyChanged = true;
      affectedNonConnectorIds.add(object.id);
      return {
        ...object,
        x: object.x + dragPreview.delta.x,
        y: object.y + dragPreview.delta.y,
      };
    }

    return object;
  });

  if (!anyChanged) {
    return objects;
  }

  const hasEndpointPreview = resizePreview?.kind === "connector";
  if (affectedNonConnectorIds.size === 0 && !hasEndpointPreview) {
    return staged;
  }

  // Pass 2: dynamically resolve attached connectors affected by drag/resize previews.
  const objectsById = buildObjectsByIdMap(staged);
  return staged.map((object) => {
    if (object.type !== "connector") {
      return object;
    }
    const isAffected =
      (object.sourceId !== undefined && affectedNonConnectorIds.has(object.sourceId)) ||
      (object.targetId !== undefined && affectedNonConnectorIds.has(object.targetId)) ||
      (resizePreview?.kind === "connector" && resizePreview.objectId === object.id);

    if (!isAffected) {
      return object;
    }

    const resolved = resolveConnectorEndpoints(object, objectsById);
    const routed = routeConnector(resolved, {
      routeType: object.routeType ?? "straight",
      sourceBounds: getObjectRectOrUndefined(resolved.sourceObject),
      targetBounds: getObjectRectOrUndefined(resolved.targetObject),
    });

    return {
      ...object,
      start: resolved.start,
      end: resolved.end,
      x: routed.bounds.x,
      y: routed.bounds.y,
      width: routed.bounds.width,
      height: routed.bounds.height,
    };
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
