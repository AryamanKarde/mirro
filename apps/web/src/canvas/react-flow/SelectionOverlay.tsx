import {
  DEFAULT_VIEWPORT,
  buildObjectsByIdMap,
  getBoardObjectBounds,
  getCardinalAttachmentPoints,
  getObjectRotationDegrees,
  getObjectRotationRadians,
  getRectBounds,
  isRotatableObject,
  normalizeDragRect,
  resolveConnectorEndpoints,
  worldRectToScreen,
  worldToScreen,
} from "@mirro/canvas-engine";
import type {
  AttachmentTarget,
  BoardObject,
  CardinalAttachmentPoint,
  ConnectorEndpointHandle,
  Point,
  ResizeHandle,
  SnapGuide,
  Viewport,
} from "@mirro/canvas-engine";
import { memo, useCallback, useMemo, useSyncExternalStore } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import type {
  DragPreviewState,
  MarqueePreviewState,
  ResizePreviewState,
  RotatePreviewState,
} from "../interaction-state.js";
import { getResizeCursor } from "../interaction-state.js";
import type { BoardTransientStore } from "../transient-store.js";

/**
 * Cap per-object screen-space `.selection-box` DOM overlays so selecting thousands
 * of objects (e.g. Ctrl+A on a 2,000-object board) keeps pan/zoom/drag responsive
 * using the group bounding box instead of mounting 2,000 extra DOM nodes.
 */
export const MAX_INDIVIDUAL_SELECTION_BOXES = 200;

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

export interface HoveredAttachmentFeedback {
  readonly target: AttachmentTarget;
  readonly allPorts: readonly CardinalAttachmentPoint[];
}

export interface SelectionOverlayProps {
  objects: readonly BoardObject[];
  selectedObjectIds: readonly string[];
  editingObjectId: string | null;
  transientStore?: BoardTransientStore | undefined;
  viewport?: Viewport | undefined;
  isSelectMode: boolean;
  isReadOnly?: boolean;
  dragPreview: DragPreviewState | null;
  resizePreview: ResizePreviewState | null;
  rotatePreview?: RotatePreviewState | null;
  marqueePreview: MarqueePreviewState | null;
  snapGuides?: readonly SnapGuide[];
  hoveredAttachment?: HoveredAttachmentFeedback | null;
  attachPulse?: { readonly id: number; readonly point: Point } | null;
  onStartBoxResize: (objectId: string, handle: ResizeHandle, event: ReactPointerEvent) => void;
  onStartRotate?: (objectId: string, event: ReactPointerEvent) => void;
  onStartConnectorResize: (
    objectId: string,
    handle: ConnectorEndpointHandle,
    event: ReactPointerEvent,
  ) => void;
}

const NOOP_SUBSCRIBE = () => () => {};
const DEFAULT_VP_SNAPSHOT = { viewport: DEFAULT_VIEWPORT, containerSize: { width: 0, height: 0 } };
const GET_DEFAULT_VP = () => DEFAULT_VP_SNAPSHOT;

function TargetOutline({ target, viewport }: { target: AttachmentTarget; viewport: Viewport }) {
  const object = target.object;
  const screenRect = worldRectToScreen(
    { x: object.x, y: object.y, width: object.width, height: object.height },
    viewport,
  );
  const pad = 2;
  const left = screenRect.x - pad;
  const top = screenRect.y - pad;
  const width = Math.max(2, screenRect.width + pad * 2);
  const height = Math.max(2, screenRect.height + pad * 2);

  if (object.type === "shape" && object.shapeKind === "ellipse") {
    return (
      <svg
        className="connector-snap-target-svg"
        style={{ left, top, width, height }}
        viewBox={`0 0 ${width} ${height}`}
        aria-hidden="true"
      >
        <ellipse
          cx={width / 2}
          cy={height / 2}
          rx={Math.max(1, width / 2 - 1)}
          ry={Math.max(1, height / 2 - 1)}
          fill="none"
          stroke="#3b5bfd"
          strokeWidth={2}
          strokeDasharray={target.isInside ? undefined : "4 3"}
        />
      </svg>
    );
  }

  if (object.type === "shape" && object.shapeKind === "diamond") {
    return (
      <svg
        className="connector-snap-target-svg"
        style={{ left, top, width, height }}
        viewBox={`0 0 ${width} ${height}`}
        aria-hidden="true"
      >
        <polygon
          points={`${width / 2},1 ${width - 1},${height / 2} ${width / 2},${height - 1} 1,${height / 2}`}
          fill="none"
          stroke="#3b5bfd"
          strokeWidth={2}
          strokeLinejoin="round"
          strokeDasharray={target.isInside ? undefined : "4 3"}
        />
      </svg>
    );
  }

  const rotationDeg = (getObjectRotationRadians(object) * 180) / Math.PI;
  const borderRadius =
    object.type === "shape" && object.shapeKind === "rounded_rectangle"
      ? Math.min(12, object.width / 2, object.height / 2) * viewport.zoom + pad
      : 3;

  return (
    <div
      className={`connector-snap-target ${target.isInside ? "is-inside" : "is-edge"}`}
      style={{
        left,
        top,
        width,
        height,
        borderRadius,
        transform: Math.abs(rotationDeg) > 0.01 ? `rotate(${rotationDeg}deg)` : undefined,
      }}
    />
  );
}

/**
 * Zoom-independent screen-space overlay rendering selection borders, multi-selection
 * group bounding boxes, 8-direction resize handles, draggable connector endpoint
 * handles, attachment port/snap indicators, lock badges, and marquee rectangles.
 *
 * Subscribes directly to `transientStore` so panning/zooming never re-renders the
 * parent ReactFlowBoard tree.
 */
function SelectionOverlayComponent({
  objects,
  selectedObjectIds,
  editingObjectId,
  transientStore,
  viewport: viewportProp,
  isSelectMode,
  isReadOnly = false,
  dragPreview,
  resizePreview,
  rotatePreview = null,
  marqueePreview,
  snapGuides = [],
  hoveredAttachment = null,
  attachPulse = null,
  onStartBoxResize,
  onStartRotate,
  onStartConnectorResize,
}: SelectionOverlayProps) {
  const subscribeViewport = useCallback(
    (listener: () => void) =>
      transientStore ? transientStore.subscribeViewport(listener) : NOOP_SUBSCRIBE(),
    [transientStore],
  );
  const getViewportSnapshot = useCallback(
    () => (transientStore ? transientStore.getViewportSnapshot() : GET_DEFAULT_VP()),
    [transientStore],
  );
  const subscribedSnapshot = useSyncExternalStore(
    subscribeViewport,
    getViewportSnapshot,
    getViewportSnapshot,
  );
  const viewport = viewportProp ?? subscribedSnapshot.viewport;

  const { selectedObjects, selectedWorldRects, groupWorldBounds } = useMemo(() => {
    if (selectedObjectIds.length === 0) {
      return {
        selectedObjects: [] as readonly BoardObject[],
        selectedWorldRects: [] as readonly { object: BoardObject; worldRect: ReturnType<typeof getBoardObjectBounds> }[],
        groupWorldBounds: null,
      };
    }
    const selectedSet = new Set(selectedObjectIds);
    const matched: BoardObject[] = [];
    const rects: { object: BoardObject; worldRect: ReturnType<typeof getBoardObjectBounds> }[] = [];
    for (const object of objects) {
      if (selectedSet.has(object.id)) {
        matched.push(object);
        rects.push({ object, worldRect: getBoardObjectBounds(object) });
      }
    }
    const groupBounds =
      rects.length > 1 ? getRectBounds(rects.map((item) => item.worldRect)) : null;
    return {
      selectedObjects: matched,
      selectedWorldRects: rects,
      groupWorldBounds: groupBounds,
    };
  }, [objects, selectedObjectIds]);

  const isSingle = selectedObjects.length === 1;
  const singleObject = isSingle ? (selectedObjects[0] ?? null) : null;
  const isDragging = Boolean(dragPreview?.hasMoved);
  const singleConnector = singleObject?.type === "connector" ? singleObject : null;

  const resolvedSingleConnector = useMemo(() => {
    if (!singleConnector) {
      return null;
    }
    const objectsById = buildObjectsByIdMap(objects);
    return resolveConnectorEndpoints(singleConnector, objectsById);
  }, [objects, singleConnector]);

  const marqueeScreenRect =
    marqueePreview?.hasMoved
      ? worldRectToScreen(
          normalizeDragRect(marqueePreview.startWorld, marqueePreview.currentWorld),
          viewport,
        )
      : null;

  const activeSnapFeedback: HoveredAttachmentFeedback | null = useMemo(() => {
    if (resizePreview?.kind === "connector" && resizePreview.snapTarget) {
      return {
        target: resizePreview.snapTarget,
        allPorts: getCardinalAttachmentPoints(resizePreview.snapTarget.object),
      };
    }
    return hoveredAttachment;
  }, [hoveredAttachment, resizePreview]);

  if (
    selectedObjects.length === 0 &&
    !marqueeScreenRect &&
    snapGuides.length === 0 &&
    !activeSnapFeedback &&
    !attachPulse
  ) {
    return null;
  }

  const showBoxHandles =
    isSelectMode &&
    !isReadOnly &&
    singleObject !== null &&
    singleObject.type !== "connector" &&
    !singleObject.locked &&
    editingObjectId !== singleObject.id &&
    !isDragging;

  const showConnectorHandles =
    isSelectMode &&
    !isReadOnly &&
    singleConnector !== null &&
    !singleConnector.locked &&
    !isDragging;

  const singleScreenRect =
    selectedWorldRects.length === 1 && selectedWorldRects[0]
      ? worldRectToScreen(selectedWorldRects[0].worldRect, viewport)
      : null;

  const connectorEndpointsScreen =
    singleConnector && resolvedSingleConnector
      ? {
          start: worldToScreen(resolvedSingleConnector.start, viewport),
          end: worldToScreen(resolvedSingleConnector.end, viewport),
          sourceAttached: resolvedSingleConnector.sourceResolved,
          targetAttached: resolvedSingleConnector.targetResolved,
        }
      : null;

  const singleRotationDeg = singleObject ? getObjectRotationDegrees(singleObject) : 0;
  const singleRotationTransform =
    Math.abs(singleRotationDeg) > 0.01 ? `rotate(${singleRotationDeg}deg)` : undefined;
  const showRotateHandle =
    showBoxHandles && singleObject !== null && isRotatableObject(singleObject) && Boolean(onStartRotate);

  const showIndividualBoxes = selectedWorldRects.length <= MAX_INDIVIDUAL_SELECTION_BOXES;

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

      {/* Attachment target highlight, cardinal port dots, and snapped boundary point */}
      {activeSnapFeedback && (() => {
        const snapScreen = worldToScreen(activeSnapFeedback.target.point, viewport);
        return (
          <>
            <TargetOutline target={activeSnapFeedback.target} viewport={viewport} />
            {activeSnapFeedback.allPorts.map((port) => {
              const portScreen = worldToScreen(port.point, viewport);
              const isActivePort =
                activeSnapFeedback.target.isCardinalSnap &&
                port.side === activeSnapFeedback.target.side;
              return (
                <div
                  key={`${activeSnapFeedback.target.objectId}-${port.side}`}
                  className={`connector-port-dot ${isActivePort ? "is-active" : ""}`}
                  style={{ left: portScreen.x, top: portScreen.y }}
                />
              );
            })}
            <div
              className={`connector-snap-indicator ${activeSnapFeedback.target.isCardinalSnap ? "is-cardinal" : ""}`}
              style={{ left: snapScreen.x, top: snapScreen.y }}
            />
          </>
        );
      })()}

      {/* Brief visual confirmation pulse upon attaching a connector endpoint */}
      {attachPulse && (() => {
        const pulseScreen = worldToScreen(attachPulse.point, viewport);
        return (
          <div
            key={attachPulse.id}
            className="connector-attach-pulse"
            style={{ left: pulseScreen.x, top: pulseScreen.y }}
          />
        );
      })()}

      {/* Individual selected object outlines (capped for huge multi-selections) */}
      {showIndividualBoxes &&
        selectedWorldRects.map(({ object, worldRect }) => {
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
                transform: isSingle ? singleRotationTransform : undefined,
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

      {/* 8-direction resize handles and top rotation handle for single unlocked non-connector object */}
      {showBoxHandles && singleObject && singleScreenRect && (
        <div
          className="resize-handles-frame"
          style={{
            left: singleScreenRect.x,
            top: singleScreenRect.y,
            width: Math.max(1, singleScreenRect.width),
            height: Math.max(1, singleScreenRect.height),
            transform: singleRotationTransform,
          }}
        >
          {showRotateHandle && onStartRotate && (
            <>
              <div className="rotate-handle-stem" aria-hidden="true" />
              <div
                className={`rotate-handle ${rotatePreview?.objectId === singleObject.id ? "is-active" : ""}`}
                title="Drag to rotate (hold Shift for 15° steps)"
                onPointerDown={(event) => {
                  event.stopPropagation();
                  onStartRotate(singleObject.id, event);
                }}
                onMouseDown={(event) => event.stopPropagation()}
              >
                <span className="rotate-handle-dot" />
              </div>
            </>
          )}
          {BOX_HANDLES.map(({ handle, xRatio, yRatio }) => (
            <div
              key={handle}
              className={`resize-handle resize-handle-${handle}`}
              style={{
                left: `${xRatio * 100}%`,
                top: `${yRatio * 100}%`,
                cursor: getResizeCursor(handle, singleRotationDeg),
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

      {/* Draggable endpoint handles for any single unlocked connector */}
      {showConnectorHandles && singleConnector && connectorEndpointsScreen && (
        <>
          {(["start", "end"] as const).map((endpoint) => {
            const point = connectorEndpointsScreen[endpoint];
            const isAttached =
              endpoint === "start"
                ? connectorEndpointsScreen.sourceAttached
                : connectorEndpointsScreen.targetAttached;
            return (
              <div
                key={endpoint}
                className={`connector-handle ${isAttached ? "is-attached" : "is-detached"}`}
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

      {/* Live angle readout during rotation drag */}
      {rotatePreview && singleObject?.id === rotatePreview.objectId && singleScreenRect && (
        <div
          className="resize-dimension-badge rotate-angle-badge"
          style={{
            left: singleScreenRect.x + singleScreenRect.width / 2,
            top: singleScreenRect.y + singleScreenRect.height + 10,
          }}
        >
          {`${Object.is(rotatePreview.currentRotation, -0) ? 0 : Math.round(rotatePreview.currentRotation * 10) / 10}°`}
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

export const SelectionOverlay = memo(SelectionOverlayComponent);
