import {
  DEFAULT_FIT_MAX_ZOOM,
  DEFAULT_VIEWPORT,
  DRAG_THRESHOLD_PX,
  FIT_PADDING,
  MAX_ZOOM,
  MIN_CONNECTOR_LENGTH,
  MIN_ZOOM,
  buildObjectsByIdMap,
  collectSnapCandidates,
  computeGridMetrics,
  computeResizedConnectorEndpoints,
  computeResizedRect,
  computeRotationAngleDegrees,
  computeSnapForMove,
  computeSnapForResize,
  createBoardObjectForTool,
  findBestAttachmentTarget,
  fitBoundsInViewport,
  getBoardObjectBounds,
  getCardinalAttachmentPoints,
  getConnectorSnapThresholds,
  getMinObjectSize,
  getObjectRotationDegrees,
  getObjectRotationRadians,
  getObjectsInRect,
  getRectBounds,
  getSnapThresholdWorld,
  getVisibleWorldBounds,
  isRotatableObject,
  normalizeDragRect,
  offsetPointByOrigin,
  resetViewport as resetEngineViewport,
  resolveAnchorFromTarget,
  resolveConnectorEndpoints,
  resolveMarqueeSelection,
  rotatePoint,
  screenToWorld,
  snapRotationDegrees,
  toggleSelectionId,
  worldRectToScreen,
  worldToScreen,
  zoomAtPoint,
  zoomStepAtPoint,
} from "@mirro/canvas-engine";
import type {
  BoardObjectPatch,
  ConnectorAnchor,
  ConnectorEndpointHandle,
  Point,
  ResizeHandle,
  Size,
  SnapGuide,
  Viewport,
} from "@mirro/canvas-engine";
import {
  Background,
  BackgroundVariant,
  ReactFlow,
  ReactFlowProvider,
  ViewportPortal,
  useReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import type { BoardCanvasProps, ToolMode } from "../canvas-adapter.js";
import {
  applyTransientPreviews,
  resolveDragPointerMove,
  resolveDragPointerUp,
} from "../drag-gesture.js";
import type {
  DragPreviewState,
  MarqueePreviewState,
  ResizePreviewState,
  RotatePreviewState,
} from "../interaction-state.js";
import { getResizeCursor } from "../interaction-state.js";
import { isCreationTool } from "../interactions.js";
import {
  BoardInteractionContext,
  createBoardInteractionStore,
} from "./BoardInteractionContext.js";
import { createFlowSceneMapper } from "./mappers.js";
import { MIRRO_NODE_TYPES } from "./nodes/node-types.js";
import { RemotePresenceOverlay } from "./RemotePresenceOverlay.js";
import { SelectionOverlay } from "./SelectionOverlay.js";
import type { HoveredAttachmentFeedback } from "./SelectionOverlay.js";

const ANIMATION_DURATION_MS = 220;
const ATTACH_PULSE_DURATION_MS = 480;
const EMPTY_SELECTION: readonly string[] = [];
const EMPTY_COLLABORATORS: readonly [] = [];
const EMPTY_ID_SET: ReadonlySet<string> = new Set<string>();

interface PendingPointerMove {
  readonly pointerId: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly pointerType: string;
  readonly buttons: number;
}

function areIdArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function areHoverFeedbackEqual(
  a: HoveredAttachmentFeedback | null,
  b: HoveredAttachmentFeedback | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.target.objectId === b.target.objectId &&
    a.target.side === b.target.side &&
    a.target.isCardinalSnap === b.target.isCardinalSnap &&
    Math.abs(a.target.point.x - b.target.point.x) < 0.5 &&
    Math.abs(a.target.point.y - b.target.point.y) < 0.5
  );
}

interface DragCreationState {
  toolMode: ToolMode;
  startWorld: Point;
  currentWorld: Point;
  viewport: Viewport;
  sourceId?: string;
  targetId?: string;
  startAnchor?: ConnectorAnchor;
  endAnchor?: ConnectorAnchor;
}

function anchorsEqual(a: ConnectorAnchor | undefined, b: ConnectorAnchor | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.mode === b.mode && a.rx === b.rx && a.ry === b.ry && a.side === b.side;
}

function getAnimationDuration(): number {
  if (typeof window === "undefined" || !window.matchMedia) {
    return 0;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : ANIMATION_DURATION_MS;
}

function ReactFlowBoardInner({
  store,
  toolMode,
  gridMode,
  snapEnabled = true,
  isSpacePressed = false,
  selectedObjectIds = EMPTY_SELECTION,
  editingObjectId = null,
  isReadOnly = false,
  canComment = true,
  collaborators = EMPTY_COLLABORATORS,
  transientStore,
  viewportRef,
  onZoomChange,
  onCursorWorldChange,
  onSelectedObjectIdsChange,
  onEditingObjectIdChange,
  onObjectCreated,
  onUpdateObject,
  onMoveObjects,
  onResizeObject,
  onResizeConnector,
  onRequestContextMenu,
  onPlaceCommentPin,
}: BoardCanvasProps) {
  const reactFlow = useReactFlow();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const currentViewportRef = useRef<Viewport>({ ...DEFAULT_VIEWPORT });
  const containerSizeRef = useRef<Size>({ width: 0, height: 0 });
  const hasInitializedRef = useRef(false);
  const rfInitializedRef = useRef(false);
  const cursorRafRef = useRef<number | null>(null);
  const pendingCursorRef = useRef<Point | null>(null);
  const zoomRafRef = useRef<number | null>(null);
  const pendingZoomRef = useRef<number>(DEFAULT_VIEWPORT.zoom);
  const initRafRef = useRef<number | null>(null);
  const gestureRafRef = useRef<number | null>(null);
  const pendingGestureMoveRef = useRef<PendingPointerMove | null>(null);
  const createHoverRafRef = useRef<number | null>(null);
  const pendingCreateMoveRef = useRef<PendingPointerMove | null>(null);
  const snapCandidatesRef = useRef<{ excludedKey: string; rects: readonly ReturnType<typeof collectSnapCandidates>[number][] } | null>(null);
  const flowMapper = useMemo(() => createFlowSceneMapper(), []);
  const interactionStore = useMemo(() => createBoardInteractionStore(), []);

  const [isPanning, setIsPanning] = useState(false);
  // Quantized zoom state solely for adaptive background grid spacing/size.
  // Panning never changes gridZoom, keeping ReactFlowBoardInner completely idle during pan.
  const [gridZoom, setGridZoom] = useState<number>(DEFAULT_VIEWPORT.zoom);
  const [dragCreation, setDragCreation] = useState<DragCreationState | null>(null);
  const [dragPreview, setDragPreview] = useState<DragPreviewState | null>(null);
  const [resizePreview, setResizePreview] = useState<ResizePreviewState | null>(null);
  const [rotatePreview, setRotatePreview] = useState<RotatePreviewState | null>(null);
  const [marqueePreview, setMarqueePreview] = useState<MarqueePreviewState | null>(null);
  const [snapGuides, setSnapGuides] = useState<readonly SnapGuide[]>([]);
  const [hoveredAttachment, setHoveredAttachment] = useState<HoveredAttachmentFeedback | null>(
    null,
  );
  const [attachPulse, setAttachPulse] = useState<{ id: number; point: Point } | null>(null);
  const attachPulseIdRef = useRef(0);
  const attachPulseTimerRef = useRef<number | null>(null);

  const updateHoveredAttachment = useCallback((next: HoveredAttachmentFeedback | null) => {
    setHoveredAttachment((prev) => (areHoverFeedbackEqual(prev, next) ? prev : next));
  }, []);

  const triggerAttachPulse = useCallback((point: Point) => {
    attachPulseIdRef.current += 1;
    const id = attachPulseIdRef.current;
    setAttachPulse({ id, point: { x: point.x, y: point.y } });
    if (attachPulseTimerRef.current !== null) {
      window.clearTimeout(attachPulseTimerRef.current);
    }
    attachPulseTimerRef.current = window.setTimeout(() => {
      attachPulseTimerRef.current = null;
      setAttachPulse((current) => (current?.id === id ? null : current));
    }, ATTACH_PULSE_DURATION_MS);
  }, []);

  // Refs mirror active gesture state so window pointer listeners never read stale closures.
  const dragPreviewRef = useRef<DragPreviewState | null>(null);
  const resizePreviewRef = useRef<ResizePreviewState | null>(null);
  const rotatePreviewRef = useRef<RotatePreviewState | null>(null);
  const marqueePreviewRef = useRef<MarqueePreviewState | null>(null);
  const selectedIdsRef = useRef<readonly string[]>(selectedObjectIds);
  const snapEnabledRef = useRef(snapEnabled);

  useEffect(() => {
    selectedIdsRef.current = selectedObjectIds;
  }, [selectedObjectIds]);

  useEffect(() => {
    snapEnabledRef.current = snapEnabled;
  }, [snapEnabled]);

  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const getSnapshot = useCallback(() => store.getSnapshot(), [store]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const clearTransientInteractions = useCallback(() => {
    if (gestureRafRef.current !== null) {
      window.cancelAnimationFrame(gestureRafRef.current);
      gestureRafRef.current = null;
    }
    pendingGestureMoveRef.current = null;
    if (createHoverRafRef.current !== null) {
      window.cancelAnimationFrame(createHoverRafRef.current);
      createHoverRafRef.current = null;
    }
    pendingCreateMoveRef.current = null;
    snapCandidatesRef.current = null;
    dragPreviewRef.current = null;
    resizePreviewRef.current = null;
    rotatePreviewRef.current = null;
    marqueePreviewRef.current = null;
    setDragPreview(null);
    setResizePreview(null);
    setRotatePreview(null);
    setMarqueePreview(null);
    setDragCreation(null);
    setSnapGuides([]);
    updateHoveredAttachment(null);
    transientStore?.setIsInteracting(false);
  }, [transientStore, updateHoveredAttachment]);

  // Reset transient gestures if the window loses focus (e.g., Alt+Tab mid-drag).
  useEffect(() => {
    const handleBlur = () => {
      setIsPanning(false);
      clearTransientInteractions();
    };
    window.addEventListener("blur", handleBlur);
    return () => window.removeEventListener("blur", handleBlur);
  }, [clearTransientInteractions]);

  const selectedIdSet = useMemo(
    () => (selectedObjectIds.length === 0 ? EMPTY_ID_SET : new Set(selectedObjectIds)),
    [selectedObjectIds],
  );
  const isDraggingMoved = Boolean(dragPreview?.hasMoved);
  const dragObjectIds = dragPreview?.objectIds ?? EMPTY_SELECTION;
  // `dragPreview.objectIds` keeps the exact same array reference throughout a drag gesture,
  // so `activeDragObjectIds` stays reference-stable on every pointermove frame.
  const activeDragObjectIds = useMemo(
    () => (isDraggingMoved && dragObjectIds.length > 0 ? new Set(dragObjectIds) : EMPTY_ID_SET),
    [isDraggingMoved, dragObjectIds],
  );

  // Keep per-node interaction subscriptions synchronized so unrelated nodes never re-render.
  useEffect(() => {
    interactionStore.sync(selectedIdSet, activeDragObjectIds, editingObjectId);
  }, [activeDragObjectIds, editingObjectId, interactionStore, selectedIdSet]);

  useEffect(() => {
    return () => {
      interactionStore.clear();
    };
  }, [interactionStore]);

  const previewObjects = useMemo(
    () => applyTransientPreviews(snapshot.objects, dragPreview, resizePreview, rotatePreview),
    [dragPreview, resizePreview, rotatePreview, snapshot.objects],
  );

  // Incremental mapping decoupled from selection state: only changed objects and attached
  // connectors produce new React Flow node objects.
  const flowScene = useMemo(
    () => flowMapper.map(previewObjects),
    [flowMapper, previewObjects],
  );

  const toLocalPoint = useCallback((clientX: number, clientY: number): Point | null => {
    const element = containerRef.current;
    if (!element) {
      return null;
    }
    const rect = element.getBoundingClientRect();
    return offsetPointByOrigin({ x: clientX, y: clientY }, { x: rect.left, y: rect.top });
  }, []);

  const flushViewport = useCallback(
    (nextViewport: Viewport) => {
      currentViewportRef.current = nextViewport;
      pendingZoomRef.current = nextViewport.zoom;
      if (zoomRafRef.current !== null) {
        return;
      }
      zoomRafRef.current = window.requestAnimationFrame(() => {
        zoomRafRef.current = null;
        transientStore?.setViewport(currentViewportRef.current);
        onZoomChange?.(pendingZoomRef.current);
        const nextZoom = currentViewportRef.current.zoom;
        setGridZoom((prev) => (Math.abs(prev - nextZoom) > 0.015 ? nextZoom : prev));
      });
    },
    [onZoomChange, transientStore],
  );

  const applyViewport = useCallback(
    (next: Viewport, animate: boolean) => {
      const duration = animate ? getAnimationDuration() : 0;
      currentViewportRef.current = next;
      pendingZoomRef.current = next.zoom;
      transientStore?.setViewport(next);
      onZoomChange?.(next.zoom);
      setGridZoom((prev) => (Math.abs(prev - next.zoom) > 0.015 ? next.zoom : prev));
      void reactFlow.setViewport(next, { duration });
    },
    [onZoomChange, reactFlow, transientStore],
  );

  const getAnchorCenter = useCallback((): Point => {
    return {
      x: containerSizeRef.current.width / 2,
      y: containerSizeRef.current.height / 2,
    };
  }, []);

  const fitToContent = useCallback(
    (animate = true) => {
      const bounds = store.getContentBounds();
      const size = containerSizeRef.current;
      const target = bounds
        ? fitBoundsInViewport(bounds, size, {
            padding: FIT_PADDING,
            maxZoom: DEFAULT_FIT_MAX_ZOOM,
          })
        : resetEngineViewport(size);
      applyViewport(target, animate);
    },
    [applyViewport, store],
  );

  const resetView = useCallback(
    (animate = true) => {
      const target = resetEngineViewport(containerSizeRef.current);
      applyViewport(target, animate);
    },
    [applyViewport],
  );

  useImperativeHandle(
    viewportRef,
    () => ({
      zoomIn: () => {
        const next = zoomStepAtPoint(currentViewportRef.current, getAnchorCenter(), "in");
        applyViewport(next, true);
      },
      zoomOut: () => {
        const next = zoomStepAtPoint(currentViewportRef.current, getAnchorCenter(), "out");
        applyViewport(next, true);
      },
      setZoom: (targetZoom: number) => {
        const next = zoomAtPoint(currentViewportRef.current, getAnchorCenter(), targetZoom);
        applyViewport(next, true);
      },
      fitToContent: () => fitToContent(true),
      resetViewport: () => resetView(true),
      panToWorld: (point: Point, animate = false) => {
        const size = containerSizeRef.current;
        const zoom = currentViewportRef.current.zoom;
        const next: Viewport = {
          x: size.width / 2 - point.x * zoom,
          y: size.height / 2 - point.y * zoom,
          zoom,
        };
        applyViewport(next, animate);
      },
      getViewportCenterWorld: () => {
        const visible = getVisibleWorldBounds(currentViewportRef.current, containerSizeRef.current);
        return {
          x: visible.x + visible.width / 2,
          y: visible.y + visible.height / 2,
        };
      },
      getViewport: () => ({ ...currentViewportRef.current }),
      cancelInteraction: () => clearTransientInteractions(),
    }),
    [applyViewport, clearTransientInteractions, fitToContent, getAnchorCenter, resetView],
  );

  useEffect(() => {
    const element = containerRef.current;
    if (!element) {
      return;
    }

    const updateSize = (width: number, height: number) => {
      containerSizeRef.current = { width, height };
      transientStore?.setContainerSize({ width, height });
      if (rfInitializedRef.current && !hasInitializedRef.current && width > 0 && height > 0) {
        hasInitializedRef.current = true;
        fitToContent(false);
      }
    };

    const rect = element.getBoundingClientRect();
    updateSize(rect.width, rect.height);

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) {
        return;
      }
      updateSize(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(element);

    return () => {
      observer.disconnect();
    };
  }, [fitToContent, transientStore]);

  useEffect(() => {
    return () => {
      if (cursorRafRef.current !== null) {
        window.cancelAnimationFrame(cursorRafRef.current);
      }
      if (zoomRafRef.current !== null) {
        window.cancelAnimationFrame(zoomRafRef.current);
      }
      if (initRafRef.current !== null) {
        window.cancelAnimationFrame(initRafRef.current);
      }
      if (gestureRafRef.current !== null) {
        window.cancelAnimationFrame(gestureRafRef.current);
      }
      if (createHoverRafRef.current !== null) {
        window.cancelAnimationFrame(createHoverRafRef.current);
      }
      if (attachPulseTimerRef.current !== null) {
        window.clearTimeout(attachPulseTimerRef.current);
      }
    };
  }, []);

  const getCachedSnapCandidates = useCallback(
    (excludedIds: readonly string[], excludedSet: ReadonlySet<string>) => {
      const excludedKey = excludedIds.length === 1 ? excludedIds[0]! : [...excludedIds].sort().join("\0");
      if (snapCandidatesRef.current && snapCandidatesRef.current.excludedKey === excludedKey) {
        return snapCandidatesRef.current.rects;
      }
      const rects = collectSnapCandidates(store.getObjects(), excludedSet);
      snapCandidatesRef.current = { excludedKey, rects };
      return rects;
    },
    [store],
  );

  const processGesturePointerMove = useCallback(
    (event: PendingPointerMove) => {
      const localPoint = toLocalPoint(event.clientX, event.clientY);
      if (!localPoint) {
        return;
      }
      const worldPoint = screenToWorld(localPoint, currentViewportRef.current);

      const activeRotate = rotatePreviewRef.current;
      if (activeRotate && activeRotate.pointerId === event.pointerId) {
        const pointerAngle = computeRotationAngleDegrees(activeRotate.centerWorld, worldPoint);
        const rawNextAngle =
          activeRotate.initialRotation + (pointerAngle - activeRotate.startPointerAngleDeg);
        const nextRotation = snapRotationDegrees(rawNextAngle, {
          step: event.shiftKey ? 15 : undefined,
          magneticThreshold: !event.shiftKey && !event.altKey ? 1.5 : 0,
        });
        const updated: RotatePreviewState = {
          ...activeRotate,
          currentRotation: nextRotation,
        };
        rotatePreviewRef.current = updated;
        setRotatePreview(updated);
        transientStore?.setIsInteracting(true);
        return;
      }

      const activeResize = resizePreviewRef.current;
      if (activeResize && activeResize.pointerId === event.pointerId) {
        const rawDelta: Point = {
          x: worldPoint.x - activeResize.startWorld.x,
          y: worldPoint.y - activeResize.startWorld.y,
        };
        if (activeResize.kind === "box") {
          const targetObj = store.getObjectById(activeResize.objectId);
          const rotationRad = targetObj ? getObjectRotationRadians(targetObj) : 0;
          const isRotated = Math.abs(rotationRad) > 1e-4;
          const delta = isRotated ? rotatePoint(rawDelta, -rotationRad) : rawDelta;
          let currentRect = computeResizedRect(
            activeResize.initialRect,
            activeResize.handle,
            delta,
            activeResize.minSize,
          );
          if (!isRotated && snapEnabledRef.current && !event.altKey) {
            const excludedIds = [activeResize.objectId];
            const excluded = new Set(excludedIds);
            const candidates = getCachedSnapCandidates(excludedIds, excluded);
            const threshold = getSnapThresholdWorld(currentViewportRef.current.zoom);
            const snapped = computeSnapForResize(
              currentRect,
              activeResize.handle,
              candidates,
              threshold,
              activeResize.minSize,
            );
            currentRect = snapped.rect;
            setSnapGuides(snapped.guides);
          } else {
            setSnapGuides([]);
          }
          const updated: ResizePreviewState = { ...activeResize, currentRect };
          resizePreviewRef.current = updated;
          setResizePreview(updated);
          transientStore?.setIsInteracting(true);
        } else {
          setSnapGuides([]);
          const allObjects = store.getObjects();
          const currentConnector = allObjects.find(
            (obj) => obj.id === activeResize.objectId && obj.type === "connector",
          );
          const oppositeObjectId =
            activeResize.handle === "start"
              ? activeResize.currentTargetId
              : activeResize.currentSourceId;
          const { thresholdWorld, cardinalSnapWorld } = getConnectorSnapThresholds(
            currentViewportRef.current.zoom,
          );
          const snapTarget = findBestAttachmentTarget(worldPoint, allObjects, {
            thresholdWorld,
            cardinalSnapWorld,
            excludeIds: oppositeObjectId ? [oppositeObjectId] : undefined,
          });

          let nextStart = activeResize.currentStart;
          let nextEnd = activeResize.currentEnd;
          let nextSourceId = activeResize.currentSourceId;
          let nextTargetId = activeResize.currentTargetId;
          let nextStartAnchor = activeResize.currentStartAnchor;
          let nextEndAnchor = activeResize.currentEndAnchor;

          if (snapTarget) {
            const nextAnchor = resolveAnchorFromTarget(snapTarget, cardinalSnapWorld);
            if (activeResize.handle === "start") {
              nextStart = snapTarget.point;
              nextSourceId = snapTarget.objectId;
              nextStartAnchor = nextAnchor;
            } else {
              nextEnd = snapTarget.point;
              nextTargetId = snapTarget.objectId;
              nextEndAnchor = nextAnchor;
            }
          } else {
            if (activeResize.handle === "start") {
              nextSourceId = undefined;
              nextStartAnchor = undefined;
              const clamped = computeResizedConnectorEndpoints(
                activeResize.initialStart,
                activeResize.currentEnd,
                "start",
                rawDelta,
                MIN_CONNECTOR_LENGTH,
              );
              nextStart = clamped.start;
            } else {
              nextTargetId = undefined;
              nextEndAnchor = undefined;
              const clamped = computeResizedConnectorEndpoints(
                activeResize.currentStart,
                activeResize.initialEnd,
                "end",
                rawDelta,
                MIN_CONNECTOR_LENGTH,
              );
              nextEnd = clamped.end;
            }
          }

          // Dynamically re-resolve the opposite endpoint if it is auto-anchored.
          if (currentConnector && currentConnector.type === "connector") {
            const objectsById = buildObjectsByIdMap(allObjects);
            const draft = {
              ...currentConnector,
              start: nextStart,
              end: nextEnd,
              ...(nextSourceId !== undefined ? { sourceId: nextSourceId } : {}),
              ...(nextTargetId !== undefined ? { targetId: nextTargetId } : {}),
              ...(nextStartAnchor !== undefined ? { startAnchor: nextStartAnchor } : {}),
              ...(nextEndAnchor !== undefined ? { endAnchor: nextEndAnchor } : {}),
            };
            if (nextSourceId === undefined) delete draft.sourceId;
            if (nextTargetId === undefined) delete draft.targetId;
            if (nextStartAnchor === undefined) delete draft.startAnchor;
            if (nextEndAnchor === undefined) delete draft.endAnchor;
            const resolved = resolveConnectorEndpoints(draft, objectsById);
            nextStart = resolved.start;
            nextEnd = resolved.end;
          }

          const updated: ResizePreviewState = {
            ...activeResize,
            currentStart: nextStart,
            currentEnd: nextEnd,
            ...(nextSourceId !== undefined ? { currentSourceId: nextSourceId } : { currentSourceId: undefined }),
            ...(nextTargetId !== undefined ? { currentTargetId: nextTargetId } : { currentTargetId: undefined }),
            ...(nextStartAnchor !== undefined
              ? { currentStartAnchor: nextStartAnchor }
              : { currentStartAnchor: undefined }),
            ...(nextEndAnchor !== undefined
              ? { currentEndAnchor: nextEndAnchor }
              : { currentEndAnchor: undefined }),
            snapTarget,
          };
          resizePreviewRef.current = updated;
          setResizePreview(updated);
          transientStore?.setIsInteracting(true);
        }
        return;
      }

      const activeDrag = dragPreviewRef.current;
      if (activeDrag && activeDrag.pointerId === event.pointerId) {
        const updated = resolveDragPointerMove(
          activeDrag,
          localPoint,
          worldPoint,
          DRAG_THRESHOLD_PX,
        );
        if (updated) {
          let nextDrag = updated;
          if (snapEnabledRef.current && !event.altKey && updated.objectIds.length > 0) {
            const allObjects = store.getObjects();
            const movingSet = new Set(updated.objectIds);
            const movingRects = allObjects
              .filter((obj) => movingSet.has(obj.id) && obj.type !== "connector" && !obj.locked)
              .map((obj) => {
                const base = getBoardObjectBounds(obj);
                return {
                  x: base.x + updated.delta.x,
                  y: base.y + updated.delta.y,
                  width: base.width,
                  height: base.height,
                };
              });
            const groupBounds = getRectBounds(movingRects);
            if (groupBounds) {
              const candidates = getCachedSnapCandidates(updated.objectIds, movingSet);
              const threshold = getSnapThresholdWorld(currentViewportRef.current.zoom);
              const snapped = computeSnapForMove(groupBounds, candidates, threshold);
              if (snapped.guides.length > 0) {
                nextDrag = {
                  ...updated,
                  delta: {
                    x: updated.delta.x + snapped.deltaAdjustment.x,
                    y: updated.delta.y + snapped.deltaAdjustment.y,
                  },
                };
              }
              setSnapGuides(snapped.guides);
            } else {
              setSnapGuides([]);
            }
          } else {
            setSnapGuides([]);
          }
          dragPreviewRef.current = nextDrag;
          setDragPreview(nextDrag);
          transientStore?.setIsInteracting(true);
        }
        return;
      }

      const activeMarquee = marqueePreviewRef.current;
      if (activeMarquee && activeMarquee.pointerId === event.pointerId) {
        const screenDist = Math.hypot(
          localPoint.x - activeMarquee.startScreen.x,
          localPoint.y - activeMarquee.startScreen.y,
        );
        const hasMoved = activeMarquee.hasMoved || screenDist >= DRAG_THRESHOLD_PX;
        const updated: MarqueePreviewState = {
          ...activeMarquee,
          currentWorld: worldPoint,
          hasMoved,
        };
        marqueePreviewRef.current = updated;
        setMarqueePreview(updated);

        if (hasMoved) {
          transientStore?.setIsInteracting(true);
          const rect = normalizeDragRect(updated.startWorld, updated.currentWorld);
          const hitIds = getObjectsInRect(rect, store.getObjects()).map((obj) => obj.id);
          const nextIds = resolveMarqueeSelection(
            updated.baseSelectedIds,
            hitIds,
            updated.mode,
          );
          if (!areIdArraysEqual(selectedIdsRef.current, nextIds)) {
            onSelectedObjectIdsChange?.(nextIds);
          }
        }
      }
    },
    [getCachedSnapCandidates, onSelectedObjectIdsChange, store, toLocalPoint, transientStore],
  );

  const finishGesture = useCallback(
    (pointerId: number) => {
      if (gestureRafRef.current !== null) {
        window.cancelAnimationFrame(gestureRafRef.current);
        gestureRafRef.current = null;
      }
      const pendingMove = pendingGestureMoveRef.current;
      pendingGestureMoveRef.current = null;
      if (pendingMove && pendingMove.pointerId === pointerId) {
        processGesturePointerMove(pendingMove);
      }

      snapCandidatesRef.current = null;

      const activeRotate = rotatePreviewRef.current;
      if (activeRotate && activeRotate.pointerId === pointerId) {
        rotatePreviewRef.current = null;
        setRotatePreview(null);
        transientStore?.setIsInteracting(false);
        if (activeRotate.currentRotation !== activeRotate.initialRotation) {
          onUpdateObject?.(activeRotate.objectId, { rotation: activeRotate.currentRotation });
        }
        return;
      }

      const activeResize = resizePreviewRef.current;
      if (activeResize && activeResize.pointerId === pointerId) {
        resizePreviewRef.current = null;
        setResizePreview(null);
        setSnapGuides([]);
        transientStore?.setIsInteracting(false);

        if (activeResize.kind === "box") {
          const changed =
            activeResize.currentRect.x !== activeResize.initialRect.x ||
            activeResize.currentRect.y !== activeResize.initialRect.y ||
            activeResize.currentRect.width !== activeResize.initialRect.width ||
            activeResize.currentRect.height !== activeResize.initialRect.height;
          if (changed) {
            onResizeObject?.(activeResize.objectId, activeResize.currentRect);
          }
        } else {
          const coordsChanged =
            activeResize.currentStart.x !== activeResize.initialStart.x ||
            activeResize.currentStart.y !== activeResize.initialStart.y ||
            activeResize.currentEnd.x !== activeResize.initialEnd.x ||
            activeResize.currentEnd.y !== activeResize.initialEnd.y;
          const connectionChanged =
            activeResize.currentSourceId !== activeResize.initialSourceId ||
            activeResize.currentTargetId !== activeResize.initialTargetId ||
            !anchorsEqual(activeResize.currentStartAnchor, activeResize.initialStartAnchor) ||
            !anchorsEqual(activeResize.currentEndAnchor, activeResize.initialEndAnchor);

          if (coordsChanged || connectionChanged) {
            onResizeConnector?.(
              activeResize.objectId,
              activeResize.currentStart,
              activeResize.currentEnd,
              {
                sourceId: activeResize.currentSourceId,
                targetId: activeResize.currentTargetId,
                startAnchor: activeResize.currentStartAnchor,
                endAnchor: activeResize.currentEndAnchor,
              },
            );
            const attachedPoint =
              activeResize.handle === "start" && activeResize.currentSourceId
                ? activeResize.currentStart
                : activeResize.handle === "end" && activeResize.currentTargetId
                  ? activeResize.currentEnd
                  : null;
            if (attachedPoint) {
              triggerAttachPulse(attachedPoint);
            }
          }
        }
        return;
      }

      const activeDrag = dragPreviewRef.current;
      if (activeDrag && activeDrag.pointerId === pointerId) {
        dragPreviewRef.current = null;
        setDragPreview(null);
        setSnapGuides([]);
        transientStore?.setIsInteracting(false);

        const outcome = resolveDragPointerUp(activeDrag, selectedIdsRef.current);
        switch (outcome.kind) {
          case "move":
            onMoveObjects?.(outcome.objectIds, outcome.delta);
            break;
          case "toggle_select":
          case "select_single":
            if (!areIdArraysEqual(selectedIdsRef.current, outcome.nextSelectedIds)) {
              onSelectedObjectIdsChange?.(outcome.nextSelectedIds);
            }
            break;
          case "noop":
            break;
        }
        return;
      }

      const activeMarquee = marqueePreviewRef.current;
      if (activeMarquee && activeMarquee.pointerId === pointerId) {
        marqueePreviewRef.current = null;
        setMarqueePreview(null);
        transientStore?.setIsInteracting(false);

        if (!activeMarquee.hasMoved && activeMarquee.mode === "replace") {
          if (selectedIdsRef.current.length > 0) {
            onSelectedObjectIdsChange?.([]);
          }
          onEditingObjectIdChange?.(null);
        }
      }
    },
    [
      onEditingObjectIdChange,
      onMoveObjects,
      onResizeConnector,
      onResizeObject,
      onSelectedObjectIdsChange,
      onUpdateObject,
      processGesturePointerMove,
      transientStore,
      triggerAttachPulse,
    ],
  );

  // Track drag, resize, rotate, and marquee gestures on window instead of using ancestor
  // setPointerCapture, which retargets pointerup/click/dblclick away from child nodes.
  const hasActiveGesture =
    Boolean(dragPreview) ||
    Boolean(resizePreview) ||
    Boolean(rotatePreview) ||
    Boolean(marqueePreview);

  useEffect(() => {
    if (!hasActiveGesture) {
      return;
    }

    const handleWindowPointerMove = (event: PointerEvent) => {
      // Safety net: if a mouse button release happened outside the browser window, commit/end.
      if (event.pointerType === "mouse" && event.buttons === 0) {
        finishGesture(event.pointerId);
        return;
      }

      pendingGestureMoveRef.current = {
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        pointerType: event.pointerType,
        buttons: event.buttons,
      };
      if (gestureRafRef.current === null) {
        gestureRafRef.current = window.requestAnimationFrame(() => {
          gestureRafRef.current = null;
          const move = pendingGestureMoveRef.current;
          pendingGestureMoveRef.current = null;
          if (move) {
            processGesturePointerMove(move);
          }
        });
      }
    };

    const handleWindowPointerUp = (event: PointerEvent) => {
      finishGesture(event.pointerId);
    };

    const handleWindowPointerCancel = (event: PointerEvent) => {
      if (
        dragPreviewRef.current?.pointerId === event.pointerId ||
        resizePreviewRef.current?.pointerId === event.pointerId ||
        rotatePreviewRef.current?.pointerId === event.pointerId ||
        marqueePreviewRef.current?.pointerId === event.pointerId
      ) {
        clearTransientInteractions();
      }
    };

    window.addEventListener("pointermove", handleWindowPointerMove);
    window.addEventListener("pointerup", handleWindowPointerUp);
    window.addEventListener("pointercancel", handleWindowPointerCancel);
    return () => {
      window.removeEventListener("pointermove", handleWindowPointerMove);
      window.removeEventListener("pointerup", handleWindowPointerUp);
      window.removeEventListener("pointercancel", handleWindowPointerCancel);
    };
  }, [clearTransientInteractions, finishGesture, hasActiveGesture, processGesturePointerMove]);

  const isHandPanActive = toolMode === "hand" || isSpacePressed;
  const isCommentMode = toolMode === "comment" && !isSpacePressed;
  const isCreateOverlayActive =
    ((!isReadOnly && isCreationTool(toolMode)) || (isCommentMode && canComment)) && !isSpacePressed;
  const isSelectMode = toolMode === "select" && !isSpacePressed;

  const handleCommitObject = useCallback(
    (id: string, patch: BoardObjectPatch) => {
      if (isReadOnly) {
        return;
      }
      if (onUpdateObject) {
        onUpdateObject(id, patch);
      } else {
        store.updateObject(id, { ...patch, updatedAt: new Date().toISOString() });
      }
    },
    [isReadOnly, onUpdateObject, store],
  );

  const handleStartEdit = useCallback(
    (id: string) => {
      if (isReadOnly) {
        return;
      }
      const target = store.getObjectById(id);
      if (!target || target.locked) {
        return;
      }
      clearTransientInteractions();
      onSelectedObjectIdsChange?.([id]);
      onEditingObjectIdChange?.(id);
    },
    [clearTransientInteractions, isReadOnly, onEditingObjectIdChange, onSelectedObjectIdsChange, store],
  );

  const handleFinishEdit = useCallback(() => {
    onEditingObjectIdChange?.(null);
  }, [onEditingObjectIdChange]);

  const handleObjectPointerDown = useCallback(
    (id: string, event: ReactPointerEvent) => {
      if (!isSelectMode || event.button !== 0) {
        return;
      }
      event.stopPropagation();

      const target = store.getObjectById(id);
      if (!target) {
        return;
      }

      const localPoint = toLocalPoint(event.clientX, event.clientY);
      if (!localPoint) {
        return;
      }

      if (editingObjectId && editingObjectId !== id) {
        onEditingObjectIdChange?.(null);
      }

      const currentSelected = selectedIdsRef.current;
      const isAlreadySelected = currentSelected.includes(id);
      const isShift = event.shiftKey;

      let dragIds: readonly string[];
      if (isShift) {
        // Defer toggle to pointerUp so Shift+click behaves predictably.
        dragIds = isAlreadySelected ? currentSelected : [...currentSelected, id];
      } else if (isAlreadySelected) {
        // Keep full multi-selection intact while dragging a group member.
        dragIds = currentSelected;
      } else {
        dragIds = [id];
        onSelectedObjectIdsChange?.([id]);
      }

      const unlockedDragIds = isReadOnly
        ? []
        : dragIds.filter((candidateId) => {
            const obj = store.getObjectById(candidateId);
            return Boolean(obj && !obj.locked);
          });

      const startWorld = screenToWorld(localPoint, currentViewportRef.current);
      const nextDrag: DragPreviewState = {
        pointerId: event.pointerId,
        startWorld,
        startScreen: localPoint,
        delta: { x: 0, y: 0 },
        objectIds: target.locked && unlockedDragIds.length === 0 ? [] : unlockedDragIds,
        hasMoved: false,
        isShiftClick: isShift,
        clickedId: id,
        clickedLocked: isReadOnly || Boolean(target.locked),
      };

      dragPreviewRef.current = nextDrag;
      setDragPreview(nextDrag);
    },
    [
      editingObjectId,
      isReadOnly,
      isSelectMode,
      onEditingObjectIdChange,
      onSelectedObjectIdsChange,
      store,
      toLocalPoint,
    ],
  );

  const handleStartBoxResize = useCallback(
    (objectId: string, handle: ResizeHandle, event: ReactPointerEvent) => {
      if (isReadOnly || !isSelectMode || event.button !== 0) {
        return;
      }
      const target = store.getObjectById(objectId);
      if (!target || target.type === "connector" || target.locked) {
        return;
      }
      const localPoint = toLocalPoint(event.clientX, event.clientY);
      if (!localPoint) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();

      const startWorld = screenToWorld(localPoint, currentViewportRef.current);
      const initialRect = getBoardObjectBounds(target);
      const nextResize: ResizePreviewState = {
        kind: "box",
        pointerId: event.pointerId,
        objectId,
        handle,
        startWorld,
        initialRect,
        currentRect: initialRect,
        minSize: getMinObjectSize(target.type),
      };
      resizePreviewRef.current = nextResize;
      setResizePreview(nextResize);
    },
    [isReadOnly, isSelectMode, store, toLocalPoint],
  );

  const handleStartRotate = useCallback(
    (objectId: string, event: ReactPointerEvent) => {
      if (isReadOnly || !isSelectMode || event.button !== 0) {
        return;
      }
      const target = store.getObjectById(objectId);
      if (!target || !isRotatableObject(target) || target.locked) {
        return;
      }
      const localPoint = toLocalPoint(event.clientX, event.clientY);
      if (!localPoint) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();

      const worldPoint = screenToWorld(localPoint, currentViewportRef.current);
      const centerWorld: Point = {
        x: target.x + target.width / 2,
        y: target.y + target.height / 2,
      };
      const initialRotation = getObjectRotationDegrees(target);
      const startPointerAngleDeg = computeRotationAngleDegrees(centerWorld, worldPoint);
      const nextRotate: RotatePreviewState = {
        pointerId: event.pointerId,
        objectId,
        centerWorld,
        initialRotation,
        startPointerAngleDeg,
        currentRotation: initialRotation,
      };
      rotatePreviewRef.current = nextRotate;
      setRotatePreview(nextRotate);
    },
    [isReadOnly, isSelectMode, store, toLocalPoint],
  );

  const handleStartConnectorResize = useCallback(
    (objectId: string, handle: ConnectorEndpointHandle, event: ReactPointerEvent) => {
      if (isReadOnly || !isSelectMode || event.button !== 0) {
        return;
      }
      const target = store.getObjectById(objectId);
      if (!target || target.type !== "connector" || target.locked) {
        return;
      }
      const localPoint = toLocalPoint(event.clientX, event.clientY);
      if (!localPoint) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();

      const startWorld = screenToWorld(localPoint, currentViewportRef.current);
      const objectsById = buildObjectsByIdMap(store.getObjects());
      const resolved = resolveConnectorEndpoints(target, objectsById);
      const nextResize: ResizePreviewState = {
        kind: "connector",
        pointerId: event.pointerId,
        objectId,
        handle,
        startWorld,
        initialStart: { ...resolved.start },
        initialEnd: { ...resolved.end },
        currentStart: { ...resolved.start },
        currentEnd: { ...resolved.end },
        ...(target.sourceId !== undefined
          ? { initialSourceId: target.sourceId, currentSourceId: target.sourceId }
          : {}),
        ...(target.targetId !== undefined
          ? { initialTargetId: target.targetId, currentTargetId: target.targetId }
          : {}),
        ...(target.startAnchor !== undefined
          ? {
              initialStartAnchor: { ...target.startAnchor },
              currentStartAnchor: { ...target.startAnchor },
            }
          : {}),
        ...(target.endAnchor !== undefined
          ? {
              initialEndAnchor: { ...target.endAnchor },
              currentEndAnchor: { ...target.endAnchor },
            }
          : {}),
        snapTarget: null,
      };
      resizePreviewRef.current = nextResize;
      setResizePreview(nextResize);
    },
    [isReadOnly, isSelectMode, store, toLocalPoint],
  );

  const handleContainerPointerDownCapture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!isSelectMode || event.button !== 0 || editingObjectId !== null) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (!target || !target.classList.contains("react-flow__pane")) {
        return;
      }
      const localPoint = toLocalPoint(event.clientX, event.clientY);
      if (!localPoint) {
        return;
      }
      const startWorld = screenToWorld(localPoint, currentViewportRef.current);
      const nextMarquee: MarqueePreviewState = {
        pointerId: event.pointerId,
        startScreen: localPoint,
        startWorld,
        currentWorld: startWorld,
        mode: event.shiftKey ? "add" : "replace",
        baseSelectedIds: [...selectedIdsRef.current],
        hasMoved: false,
      };
      marqueePreviewRef.current = nextMarquee;
      setMarqueePreview(nextMarquee);
    },
    [editingObjectId, isSelectMode, toLocalPoint],
  );

  const handleCursorPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!onCursorWorldChange && !transientStore) {
        return;
      }
      const localPoint = toLocalPoint(event.clientX, event.clientY);
      if (!localPoint) {
        return;
      }
      pendingCursorRef.current = screenToWorld(localPoint, currentViewportRef.current);
      if (cursorRafRef.current === null) {
        cursorRafRef.current = window.requestAnimationFrame(() => {
          cursorRafRef.current = null;
          transientStore?.setCursorWorld(pendingCursorRef.current);
          onCursorWorldChange?.(pendingCursorRef.current);
        });
      }
    },
    [onCursorWorldChange, toLocalPoint, transientStore],
  );

  const handlePointerLeave = useCallback(() => {
    transientStore?.setCursorWorld(null);
    onCursorWorldChange?.(null);
  }, [onCursorWorldChange, transientStore]);

  const handleObjectContextMenu = useCallback(
    (id: string, event: ReactMouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (!onRequestContextMenu) {
        return;
      }
      const localPoint = toLocalPoint(event.clientX, event.clientY);
      if (!localPoint) {
        return;
      }
      const worldPoint = screenToWorld(localPoint, currentViewportRef.current);
      onRequestContextMenu({
        screenPoint: { x: event.clientX, y: event.clientY },
        worldPoint,
        targetObjectId: id,
      });
    },
    [onRequestContextMenu, toLocalPoint],
  );

  const handleContainerContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      event.preventDefault();
      if (!onRequestContextMenu) {
        return;
      }
      const localPoint = toLocalPoint(event.clientX, event.clientY);
      if (!localPoint) {
        return;
      }
      const worldPoint = screenToWorld(localPoint, currentViewportRef.current);
      onRequestContextMenu({
        screenPoint: { x: event.clientX, y: event.clientY },
        worldPoint,
        targetObjectId: null,
      });
    },
    [onRequestContextMenu, toLocalPoint],
  );

  const interactionValue = useMemo(
    () => ({
      interactionStore,
      isSelectMode,
      isReadOnly,
      onObjectPointerDown: handleObjectPointerDown,
      onObjectContextMenu: handleObjectContextMenu,
      onStartEdit: handleStartEdit,
      onCommitObject: handleCommitObject,
      onFinishEdit: handleFinishEdit,
    }),
    [
      handleCommitObject,
      handleFinishEdit,
      handleObjectContextMenu,
      handleObjectPointerDown,
      handleStartEdit,
      interactionStore,
      isReadOnly,
      isSelectMode,
    ],
  );

  const handleCreatePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) {
        return;
      }
      if (toolMode === "comment") {
        if (!canComment) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        const localPoint = toLocalPoint(event.clientX, event.clientY);
        if (localPoint && onPlaceCommentPin) {
          onPlaceCommentPin(screenToWorld(localPoint, { ...currentViewportRef.current }));
        }
        return;
      }
      if (isReadOnly || !isCreationTool(toolMode)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const localPoint = toLocalPoint(event.clientX, event.clientY);
      if (!localPoint) {
        return;
      }
      const viewport = { ...currentViewportRef.current };
      const rawStartWorld = screenToWorld(localPoint, viewport);
      event.currentTarget.setPointerCapture(event.pointerId);

      if (toolMode === "connector") {
        const { thresholdWorld, cardinalSnapWorld } = getConnectorSnapThresholds(viewport.zoom);
        const startHit = findBestAttachmentTarget(rawStartWorld, store.getObjects(), {
          thresholdWorld,
          cardinalSnapWorld,
        });
        const startWorld = startHit ? startHit.point : rawStartWorld;
        const startAnchor = startHit
          ? resolveAnchorFromTarget(startHit, cardinalSnapWorld)
          : undefined;
        updateHoveredAttachment(
          startHit
            ? { target: startHit, allPorts: getCardinalAttachmentPoints(startHit.object) }
            : null,
        );
        setDragCreation({
          toolMode,
          startWorld,
          currentWorld: startWorld,
          viewport,
          ...(startHit ? { sourceId: startHit.objectId } : {}),
          ...(startAnchor ? { startAnchor } : {}),
        });
        return;
      }

      setDragCreation({ toolMode, startWorld: rawStartWorld, currentWorld: rawStartWorld, viewport });
    },
    [canComment, isReadOnly, onPlaceCommentPin, store, toLocalPoint, toolMode, updateHoveredAttachment],
  );

  const handleCreatePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      pendingCreateMoveRef.current = {
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        pointerType: event.pointerType,
        buttons: event.buttons,
      };
      if (createHoverRafRef.current !== null) {
        return;
      }
      createHoverRafRef.current = window.requestAnimationFrame(() => {
        createHoverRafRef.current = null;
        const move = pendingCreateMoveRef.current;
        pendingCreateMoveRef.current = null;
        if (!move) {
          return;
        }
        const localPoint = toLocalPoint(move.clientX, move.clientY);
        if (!localPoint) {
          return;
        }

        if (!dragCreation) {
          if (toolMode === "connector") {
            const viewport = currentViewportRef.current;
            const worldPoint = screenToWorld(localPoint, viewport);
            const { thresholdWorld, cardinalSnapWorld } = getConnectorSnapThresholds(viewport.zoom);
            const hit = findBestAttachmentTarget(worldPoint, store.getObjects(), {
              thresholdWorld,
              cardinalSnapWorld,
            });
            updateHoveredAttachment(
              hit ? { target: hit, allPorts: getCardinalAttachmentPoints(hit.object) } : null,
            );
          }
          return;
        }

        const rawCurrentWorld = screenToWorld(localPoint, dragCreation.viewport);
        if (dragCreation.toolMode === "connector") {
          const { thresholdWorld, cardinalSnapWorld } = getConnectorSnapThresholds(
            dragCreation.viewport.zoom,
          );
          const endHit = findBestAttachmentTarget(rawCurrentWorld, store.getObjects(), {
            thresholdWorld,
            cardinalSnapWorld,
            excludeIds: dragCreation.sourceId ? [dragCreation.sourceId] : undefined,
          });
          updateHoveredAttachment(
            endHit ? { target: endHit, allPorts: getCardinalAttachmentPoints(endHit.object) } : null,
          );
          const endWorld = endHit ? endHit.point : rawCurrentWorld;
          const endAnchor = endHit
            ? resolveAnchorFromTarget(endHit, cardinalSnapWorld)
            : undefined;
          setDragCreation((prev) =>
            prev
              ? {
                  ...prev,
                  currentWorld: endWorld,
                  ...(endHit ? { targetId: endHit.objectId } : { targetId: undefined }),
                  ...(endAnchor ? { endAnchor } : { endAnchor: undefined }),
                }
              : null,
          );
          return;
        }

        setDragCreation((prev) => (prev ? { ...prev, currentWorld: rawCurrentWorld } : null));
      });
    },
    [dragCreation, store, toLocalPoint, toolMode, updateHoveredAttachment],
  );

  const handleCreatePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (createHoverRafRef.current !== null) {
        window.cancelAnimationFrame(createHoverRafRef.current);
        createHoverRafRef.current = null;
      }
      pendingCreateMoveRef.current = null;
      if (isReadOnly || !dragCreation || !isCreationTool(toolMode) || dragCreation.toolMode !== toolMode) {
        return;
      }
      event.stopPropagation();
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      const localPoint = toLocalPoint(event.clientX, event.clientY);
      const rawEndWorld = localPoint
        ? screenToWorld(localPoint, dragCreation.viewport)
        : dragCreation.currentWorld;
      const { thresholdWorld, cardinalSnapWorld } = getConnectorSnapThresholds(
        dragCreation.viewport.zoom,
      );

      const created = createBoardObjectForTool(
        toolMode,
        toolMode === "connector"
          ? {
              start: dragCreation.startWorld,
              end: dragCreation.targetId ? dragCreation.currentWorld : rawEndWorld,
              ...(dragCreation.sourceId !== undefined ? { sourceId: dragCreation.sourceId } : {}),
              ...(dragCreation.targetId !== undefined ? { targetId: dragCreation.targetId } : {}),
              ...(dragCreation.startAnchor !== undefined
                ? { startAnchor: dragCreation.startAnchor }
                : {}),
              ...(dragCreation.endAnchor !== undefined
                ? { endAnchor: dragCreation.endAnchor }
                : {}),
              snapThresholdWorld: thresholdWorld,
              cardinalSnapWorld,
            }
          : { start: dragCreation.startWorld, end: rawEndWorld },
        { existingObjects: store.getObjects() },
      );

      setDragCreation(null);
      setHoveredAttachment(null);
      store.addObject(created);
      onObjectCreated?.(created);

      if (created.type === "connector") {
        if (created.targetId) {
          triggerAttachPulse(created.end);
        } else if (created.sourceId) {
          triggerAttachPulse(created.start);
        }
      }
    },
    [dragCreation, isReadOnly, onObjectCreated, store, toLocalPoint, toolMode, triggerAttachPulse],
  );

  const gridMetrics = useMemo(
    () => computeGridMetrics({ x: 0, y: 0, zoom: gridZoom }, { mode: gridMode }),
    [gridMode, gridZoom],
  );

  // Only lock panOnDrag/panOnScroll once movement actually begins so simple clicks
  // and double-clicks do not reconfigure React Flow's XYPanZoom mid-gesture.
  const isObjectInteractionActive =
    Boolean(dragPreview?.hasMoved) ||
    Boolean(resizePreview) ||
    Boolean(rotatePreview) ||
    Boolean(marqueePreview?.hasMoved);

  const activeResizeCursor = rotatePreview
    ? "grabbing"
    : resizePreview?.kind === "box"
      ? getResizeCursor(
          resizePreview.handle,
          (() => {
            const obj = store.getObjectById(resizePreview.objectId);
            return obj ? getObjectRotationDegrees(obj) : 0;
          })(),
        )
      : resizePreview?.kind === "connector"
        ? "grabbing"
        : undefined;

  const cursorClass = isPanning || dragPreview?.hasMoved
    ? "canvas-cursor-grabbing"
    : isHandPanActive
      ? "canvas-cursor-grab"
      : isCreateOverlayActive
        ? "canvas-cursor-crosshair"
        : "canvas-cursor-default";

  const previewScreen = useMemo(() => {
    if (!dragCreation || !isCreationTool(toolMode) || dragCreation.toolMode !== toolMode) {
      return null;
    }
    const { viewport } = dragCreation;
    if (toolMode === "connector") {
      return {
        kind: "line" as const,
        start: worldToScreen(dragCreation.startWorld, viewport),
        end: worldToScreen(dragCreation.currentWorld, viewport),
      };
    }
    const worldRect = normalizeDragRect(dragCreation.startWorld, dragCreation.currentWorld);
    return {
      kind: toolMode === "ellipse" ? ("ellipse" as const) : ("rect" as const),
      rect: worldRectToScreen(worldRect, viewport),
    };
  }, [dragCreation, toolMode]);

  return (
    <BoardInteractionContext.Provider value={interactionValue}>
      <div
        ref={containerRef}
        className={`canvas-container ${cursorClass} ${isSelectMode ? "is-select-mode" : ""} ${isReadOnly ? "is-readonly-canvas" : ""} ${dragPreview?.hasMoved ? "is-dragging-object" : ""}`}
        style={activeResizeCursor ? { cursor: activeResizeCursor } : undefined}
        onPointerDownCapture={handleContainerPointerDownCapture}
        onPointerMove={handleCursorPointerMove}
        onPointerLeave={handlePointerLeave}
        onContextMenu={handleContainerContextMenu}
      >
        <ReactFlow
          nodes={flowScene.nodes}
          edges={flowScene.edges}
          nodeTypes={MIRRO_NODE_TYPES}
          minZoom={MIN_ZOOM}
          maxZoom={MAX_ZOOM}
          onInit={() => {
            rfInitializedRef.current = true;
            const size = containerSizeRef.current;
            if (!hasInitializedRef.current && size.width > 0 && size.height > 0) {
              hasInitializedRef.current = true;
              initRafRef.current = window.requestAnimationFrame(() => {
                initRafRef.current = null;
                fitToContent(false);
              });
            }
          }}
          panOnScroll={!isObjectInteractionActive && editingObjectId === null}
          zoomOnScroll={false}
          zoomOnPinch
          zoomOnDoubleClick={false}
          panOnDrag={
            isObjectInteractionActive || editingObjectId !== null
              ? false
              : isHandPanActive
                ? true
                : [1]
          }
          preventScrolling
          onlyRenderVisibleElements
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          deleteKeyCode={null}
          selectionKeyCode={null}
          multiSelectionKeyCode={null}
          panActivationKeyCode={null}
          onEdgeClick={(event, edge) => {
            if (!isSelectMode) return;
            event.stopPropagation();
            if (event.shiftKey) {
              onSelectedObjectIdsChange?.(toggleSelectionId(selectedIdsRef.current, edge.id));
            } else {
              onSelectedObjectIdsChange?.([edge.id]);
            }
          }}
          onEdgeContextMenu={(event, edge) => {
            event.preventDefault();
            event.stopPropagation();
            if (!onRequestContextMenu) return;
            const localPoint = toLocalPoint(event.clientX, event.clientY);
            if (!localPoint) return;
            onRequestContextMenu({
              screenPoint: { x: event.clientX, y: event.clientY },
              worldPoint: screenToWorld(localPoint, currentViewportRef.current),
              targetObjectId: edge.id,
            });
          }}
          onMoveStart={() => setIsPanning(true)}
          onMove={(_event, nextViewport) => flushViewport(nextViewport)}
          onMoveEnd={(_event, nextViewport) => {
            setIsPanning(false);
            flushViewport(nextViewport);
          }}
        >
          {gridMode === "dots" && (
            <Background
              id="mirro-grid-dots"
              variant={BackgroundVariant.Dots}
              gap={gridMetrics.minor.spacingWorld}
              size={Math.max(
                1.1,
                Math.min(2.2, 1.5 / Math.sqrt(Math.max(0.2, gridZoom))),
              )}
              color={`rgba(148, 163, 184, ${Math.min(0.7, gridMetrics.minor.opacity * 0.72).toFixed(3)})`}
            />
          )}
          {gridMode === "lines" && (
            <Background
              id="mirro-grid-lines"
              variant={BackgroundVariant.Lines}
              gap={gridMetrics.minor.spacingWorld}
              lineWidth={1}
              color={`rgba(203, 213, 225, ${Math.min(0.85, gridMetrics.minor.opacity * 0.85).toFixed(3)})`}
            />
          )}
          <ViewportPortal>
            <div className="world-origin-marker" aria-hidden="true">
              <span className="world-origin-h" />
              <span className="world-origin-v" />
            </div>
          </ViewportPortal>
        </ReactFlow>

        <SelectionOverlay
          objects={previewObjects}
          selectedObjectIds={selectedObjectIds}
          editingObjectId={editingObjectId}
          transientStore={transientStore}
          isSelectMode={isSelectMode}
          isReadOnly={isReadOnly}
          dragPreview={dragPreview}
          resizePreview={resizePreview}
          rotatePreview={rotatePreview}
          marqueePreview={marqueePreview}
          snapGuides={snapGuides}
          hoveredAttachment={toolMode === "connector" ? hoveredAttachment : null}
          attachPulse={attachPulse}
          onStartBoxResize={handleStartBoxResize}
          onStartRotate={handleStartRotate}
          onStartConnectorResize={handleStartConnectorResize}
        />

        {collaborators.length > 0 && (
          <RemotePresenceOverlay
            objects={previewObjects}
            collaborators={collaborators}
            transientStore={transientStore}
          />
        )}

        {isCreateOverlayActive && (
          <div
            className="canvas-create-overlay"
            aria-label={`Click or drag to create ${toolMode.replace("_", " ")}`}
            onPointerDown={handleCreatePointerDown}
            onPointerMove={handleCreatePointerMove}
            onPointerUp={handleCreatePointerUp}
            onPointerLeave={() => {
              if (createHoverRafRef.current !== null) {
                window.cancelAnimationFrame(createHoverRafRef.current);
                createHoverRafRef.current = null;
              }
              pendingCreateMoveRef.current = null;
              if (!dragCreation) {
                updateHoveredAttachment(null);
              }
            }}
            onPointerCancel={() => {
              if (createHoverRafRef.current !== null) {
                window.cancelAnimationFrame(createHoverRafRef.current);
                createHoverRafRef.current = null;
              }
              pendingCreateMoveRef.current = null;
              setDragCreation(null);
              updateHoveredAttachment(null);
            }}
          >
            {previewScreen?.kind === "rect" && (
              <div
                className={`create-preview-rect ${toolMode === "frame" ? "is-frame" : ""}`}
                style={{
                  left: previewScreen.rect.x,
                  top: previewScreen.rect.y,
                  width: previewScreen.rect.width,
                  height: previewScreen.rect.height,
                }}
              />
            )}
            {previewScreen?.kind === "ellipse" && (
              <div
                className="create-preview-rect is-ellipse"
                style={{
                  left: previewScreen.rect.x,
                  top: previewScreen.rect.y,
                  width: previewScreen.rect.width,
                  height: previewScreen.rect.height,
                }}
              />
            )}
            {previewScreen?.kind === "line" && (
              <svg className="create-preview-svg" aria-hidden="true">
                <line
                  x1={previewScreen.start.x}
                  y1={previewScreen.start.y}
                  x2={previewScreen.end.x}
                  y2={previewScreen.end.y}
                  stroke="#3b5bfd"
                  strokeWidth={2}
                  strokeDasharray="5 4"
                />
                <circle cx={previewScreen.start.x} cy={previewScreen.start.y} r={3.5} fill="#3b5bfd" />
                <circle cx={previewScreen.end.x} cy={previewScreen.end.y} r={3.5} fill="#3b5bfd" />
              </svg>
            )}
          </div>
        )}
      </div>
    </BoardInteractionContext.Provider>
  );
}

/**
 * React Flow implementation of Mirro's replaceable BoardCanvas contract.
 */
export function ReactFlowBoard(props: BoardCanvasProps) {
  return (
    <ReactFlowProvider>
      <ReactFlowBoardInner {...props} />
    </ReactFlowProvider>
  );
}
