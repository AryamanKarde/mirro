import {
  getBoardObjectBounds,
  getRectBounds,
  isAnchoredConnector,
  normalizeDragRect,
  worldRectToScreen,
  worldToScreen,
} from "@mirro/canvas-engine";
import type {
  BoardObject,
  ConnectorEndpointHandle,
  Point,
  Rect,
  ResizeHandle,
  SnapGuide,
  Viewport,
} from "@mirro/canvas-engine";
import type { PointerEvent as ReactPointerEvent } from "react";
import type {
  DragPreviewState,
  MarqueePreviewState,
  ResizePreviewState,
} from "../interaction-state.js";
import { getResizeCursor } from "../interaction-state.js";

const BOX_HANDLES: readonly { handle: ResizeHandle; xRatio: number; yRatio: number }[] = [
  { handle: "nw", xRatio: 0, yRatio: 0 },
  { handle: "n", xRatio: 0.5, yRatio: 0 },
  { handle: "ne", xRatio: 1, yRatio: 0 },
  { handle: "e", xRatio: 1, yRatio: 0.5 },
  { handle: "se", xRatio: 1, yRatio: 1 },
  { handle: "s", xRatio: 0.5, yRatio: 1 },
  { handle: "sw", xRatio: 0, yRatio: 1 },
  { handle: "w", xRatio: 0, yRatio: 0.5 },
];

export interface SelectionOverlayProps {
  objects: readonly BoardObject[];
  selectedObjectIds: readonly string[];
  editingObjectId: string | null;
  viewport: Viewport;
  isSelectMode: boolean;
  dragPreview: DragPreviewState | null;
  resizePreview: ResizePreviewState | null;
  marqueePreview: MarqueePreviewState | null;
  snapGuides?: readonly SnapGuide[];
  onStartBoxResize: (objectId: string, handle: ResizeHandle, event: ReactPointerEvent) => void;
  onStartConnectorResize: (
    objectId: string,
    handle: ConnectorEndpointHandle,
    event: ReactPointerEvent,
  ) => void;
}

function getPreviewWorldBounds(
  object: BoardObject,
  dragPreview: DragPreviewState | null,
  resizePreview: ResizePreviewState | null,
): Rect {
  if (resizePreview?.kind === "box" && resizePreview.objectId === object.id) {
    return resizePreview.currentRect;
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
      x: minX,
      y: minY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    };
  }
  const base = getBoardObjectBounds(object);
  if (
    dragPreview?.hasMoved &&
    !object.locked &&
    dragPreview.objectIds.includes(object.id)
  ) {
    return {
      x: base.x + dragPreview.delta.x,
      y: base.y + dragPreview.delta.y,
      width: base.width,
      height: base.height,
    };
  }
  return base;
}

/**
 * Zoom-independent screen-space overlay rendering selection borders, multi-selection
 * group bounding boxes, 8-direction resize handles, free-floating connector endpoint
 * handles, lock badges, and active marquee selection rectangles.
 */
export function SelectionOverlay({
  objects,
  selectedObjectIds,
  editingObjectId,
  viewport,
  isSelectMode,
  dragPreview,
  resizePreview,
  marqueePreview,
  snapGuides = [],
  onStartBoxResize,
  onStartConnectorResize,
}: SelectionOverlayProps) {
  const selectedSet = new Set(selectedObjectIds);
  const selectedObjects = objects.filter((object) => selectedSet.has(object.id));
  const isSingle = selectedObjects.length === 1;
  const singleObject = isSingle ? (selectedObjects[0] ?? null) : null;
  const isDragging = Boolean(dragPreview?.hasMoved);

  const selectedWorldRects = selectedObjects.map((object) => ({
    object,
    worldRect: getPreviewWorldBounds(object, dragPreview, resizePreview),
  }));

  const groupWorldBounds =
    selectedWorldRects.length > 1
      ? getRectBounds(selectedWorldRects.map((item) => item.worldRect))
      : null;

  const singleConnector = singleObject?.type === "connector" ? singleObject : null;
  const singleIsAnchoredConnector: boolean = singleConnector
    ? isAnchoredConnector(singleConnector, objects)
    : false;

  const showBoxHandles =
    isSelectMode &&
    singleObject !== null &&
    singleObject.type !== "connector" &&
    !singleObject.locked &&
    editingObjectId !== singleObject.id &&
    !isDragging;

  const showConnectorHandles =
    isSelectMode &&
    singleConnector !== null &&
    !singleIsAnchoredConnector &&
    !singleConnector.locked &&
    !isDragging;

  const singleScreenRect =
    selectedWorldRects.length === 1 && selectedWorldRects[0]
      ? worldRectToScreen(selectedWorldRects[0].worldRect, viewport)
      : null;

  const connectorEndpointsScreen: { start: Point; end: Point } | null = (() => {
    if (!singleObject || singleObject.type !== "connector") {
      return null;
    }
    let start = singleObject.start;
    let end = singleObject.end;
    if (resizePreview?.kind === "connector" && resizePreview.objectId === singleObject.id) {
      start = resizePreview.currentStart;
      end = resizePreview.currentEnd;
    } else if (
      dragPreview?.hasMoved &&
      !singleObject.locked &&
      dragPreview.objectIds.includes(singleObject.id)
    ) {
      start = {
        x: start.x + dragPreview.delta.x,
        y: start.y + dragPreview.delta.y,
      };
      end = {
        x: end.x + dragPreview.delta.x,
        y: end.y + dragPreview.delta.y,
      };
    }
    return {
      start: worldToScreen(start, viewport),
      end: worldToScreen(end, viewport),
    };
  })();

  const marqueeScreenRect =
    marqueePreview?.hasMoved
      ? worldRectToScreen(
          normalizeDragRect(marqueePreview.startWorld, marqueePreview.currentWorld),
          viewport,
        )
      : null;

  if (selectedObjects.length === 0 && !marqueeScreenRect && snapGuides.length === 0) {
    return null;
  }

  return (
    <div className="selection-overlay" aria-hidden="true">
      {/* Alignment snap guide lines */}
      {snapGuides.map((guide, index) => {
        if (guide.axis === "vertical") {
          const p1 = worldToScreen({ x: guide.position, y: guide.start }, viewport);
          const p2 = worldToScreen({ x: guide.position, y: guide.end }, viewport);
          const top = Math.min(p1.y, p2.y);
          const height = Math.max(1, Math.abs(p2.y - p1.y));
          return (
            <div
              key={`v-${guide.position}-${index}`}
              className="snap-guide snap-guide-vertical"
              style={{ left: p1.x, top, height }}
            >
              <span className="snap-guide-tick is-start" />
              <span className="snap-guide-tick is-end" />
            </div>
          );
        }
        const p1 = worldToScreen({ x: guide.start, y: guide.position }, viewport);
        const p2 = worldToScreen({ x: guide.end, y: guide.position }, viewport);
        const left = Math.min(p1.x, p2.x);
        const width = Math.max(1, Math.abs(p2.x - p1.x));
        return (
          <div
            key={`h-${guide.position}-${index}`}
            className="snap-guide snap-guide-horizontal"
            style={{ top: p1.y, left, width }}
          >
            <span className="snap-guide-tick is-start" />
            <span className="snap-guide-tick is-end" />
          </div>
        );
      })}

      {/* Individual selected object outlines */}
      {selectedWorldRects.map(({ object, worldRect }) => {
        if (object.type === "connector" && isSingle) {
          return null;
        }
        const screenRect = worldRectToScreen(worldRect, viewport);
        const pad = isSingle ? 0 : 2;
        return (
          <div
            key={object.id}
            className={`selection-box ${object.locked ? "is-locked" : ""} ${!isSingle ? "is-member" : ""}`}
            style={{
              left: screenRect.x - pad,
              top: screenRect.y - pad,
              width: Math.max(1, screenRect.width + pad * 2),
              height: Math.max(1, screenRect.height + pad * 2),
            }}
          >
            {isSingle && object.locked && (
              <span className="selection-lock-badge">Locked</span>
            )}
          </div>
        );
      })}

      {/* Multi-selection group bounding box */}
      {groupWorldBounds && (() => {
        const screenBounds = worldRectToScreen(groupWorldBounds, viewport);
        const pad = 6;
        return (
          <div
            className="selection-box is-group"
            style={{
              left: screenBounds.x - pad,
              top: screenBounds.y - pad,
              width: Math.max(1, screenBounds.width + pad * 2),
              height: Math.max(1, screenBounds.height + pad * 2),
            }}
          />
        );
      })()}

      {/* 8-direction resize handles for single unlocked non-connector object */}
      {showBoxHandles && singleObject && singleScreenRect && (
        <div
          className="resize-handles-frame"
          style={{
            left: singleScreenRect.x,
            top: singleScreenRect.y,
            width: Math.max(1, singleScreenRect.width),
            height: Math.max(1, singleScreenRect.height),
          }}
        >
          {BOX_HANDLES.map(({ handle, xRatio, yRatio }) => (
            <div
              key={handle}
              className={`resize-handle resize-handle-${handle}`}
              style={{
                left: `${xRatio * 100}%`,
                top: `${yRatio * 100}%`,
                cursor: getResizeCursor(handle),
              }}
              onPointerDown={(event) => {
                event.stopPropagation();
                onStartBoxResize(singleObject.id, handle, event);
              }}
              onMouseDown={(event) => event.stopPropagation()}
            >
              <span className="resize-handle-dot" />
            </div>
          ))}
        </div>
      )}

      {/* Endpoint handles for single unlocked free-floating connector */}
      {showConnectorHandles && singleConnector && connectorEndpointsScreen && (
        <>
          {(["start", "end"] as const).map((endpoint) => {
            const point = connectorEndpointsScreen[endpoint];
            return (
              <div
                key={endpoint}
                className="connector-handle"
                style={{ left: point.x, top: point.y }}
                onPointerDown={(event) => {
                  event.stopPropagation();
                  onStartConnectorResize(singleConnector.id, endpoint, event);
                }}
                onMouseDown={(event) => event.stopPropagation()}
              />
            );
          })}
        </>
      )}

      {/* Single locked connector badge */}
      {isSingle && singleObject?.type === "connector" && singleObject.locked && singleScreenRect && (
        <div
          className="selection-box is-locked"
          style={{
            left: singleScreenRect.x - 4,
            top: singleScreenRect.y - 4,
            width: Math.max(8, singleScreenRect.width + 8),
            height: Math.max(8, singleScreenRect.height + 8),
          }}
        >
          <span className="selection-lock-badge">Locked</span>
        </div>
      )}

      {/* Live dimension readout during box resize */}
      {resizePreview?.kind === "box" && singleScreenRect && (
        <div
          className="resize-dimension-badge"
          style={{
            left: singleScreenRect.x + singleScreenRect.width / 2,
            top: singleScreenRect.y + singleScreenRect.height + 10,
          }}
        >
          {Math.round(resizePreview.currentRect.width)} × {Math.round(resizePreview.currentRect.height)}
        </div>
      )}

      {/* Drag-selection marquee rectangle */}
      {marqueeScreenRect && (
        <div
          className="marquee-rect"
          style={{
            left: marqueeScreenRect.x,
            top: marqueeScreenRect.y,
            width: Math.max(1, marqueeScreenRect.width),
            height: Math.max(1, marqueeScreenRect.height),
          }}
        />
      )}
    </div>
  );
}
