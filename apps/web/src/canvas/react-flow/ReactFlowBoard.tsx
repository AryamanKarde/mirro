import {
  DEFAULT_FIT_MAX_ZOOM,
  DEFAULT_VIEWPORT,
  DRAG_THRESHOLD_PX,
  FIT_PADDING,
  MAX_ZOOM,
  MIN_CONNECTOR_LENGTH,
  MIN_ZOOM,
  collectSnapCandidates,
  computeGridMetrics,
  computeResizedConnectorEndpoints,
  computeResizedRect,
  computeSnapForMove,
  computeSnapForResize,
  createBoardObjectForTool,
  fitBoundsInViewport,
  getBoardObjectBounds,
  getMinObjectSize,
  getObjectsInRect,
  getRectBounds,
  getSnapThresholdWorld,
  getVisibleWorldBounds,
  normalizeDragRect,
  offsetPointByOrigin,
  resetViewport as resetEngineViewport,
  resolveMarqueeSelection,
  screenToWorld,
  toggleSelectionId,
  worldRectToScreen,
  worldToScreen,
  zoomAtPoint,
  zoomStepAtPoint,
} from "@mirro/canvas-engine";
import type {
  BoardObjectPatch,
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
} from "../interaction-state.js";
import { getResizeCursor } from "../interaction-state.js";
import { isCreationTool } from "../interactions.js";
import { BoardInteractionContext } from "./BoardInteractionContext.js";
import { mapBoardObjectsToFlow } from "./mappers.js";
import { MIRRO_NODE_TYPES } from "./nodes/node-types.js";
import { SelectionOverlay } from "./SelectionOverlay.js";

const ANIMATION_DURATION_MS = 220;
const EMPTY_SELECTION: readonly string[] = [];

interface DragCreationState {
  toolMode: ToolMode;
  startWorld: Point;
  currentWorld: Point;
  viewport: Viewport;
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

  const [isPanning, setIsPanning] = useState(false);
  const [overlayViewport, setOverlayViewport] = useState<Viewport>({ ...DEFAULT_VIEWPORT });
  const [dragCreation, setDragCreation] = useState<DragCreationState | null>(null);
  const [dragPreview, setDragPreview] = useState<DragPreviewState | null>(null);
  const [resizePreview, setResizePreview] = useState<ResizePreviewState | null>(null);
  const [marqueePreview, setMarqueePreview] = useState<MarqueePreviewState | null>(null);
  const [snapGuides, setSnapGuides] = useState<readonly SnapGuide[]>([]);

  // Refs mirror active gesture state so window pointer listeners never read stale closures.
  const dragPreviewRef = useRef<DragPreviewState | null>(null);
  const resizePreviewRef = useRef<ResizePreviewState | null>(null);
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
    dragPreviewRef.current = null;
    resizePreviewRef.current = null;
    marqueePreviewRef.current = null;
    setDragPreview(null);
    setResizePreview(null);
    setMarqueePreview(null);
    setDragCreation(null);
    setSnapGuides([]);
    transientStore?.setIsInteracting(false);
  }, [transientStore]);

  // Reset transient gestures if the window loses focus (e.g., Alt+Tab mid-drag).
  useEffect(() => {
    const handleBlur = () => {
      setIsPanning(false);
      clearTransientInteractions();
    };
    window.addEventListener("blur", handleBlur);
    return () => window.removeEventListener("blur", handleBlur);
  }, [clearTransientInteractions]);

  const selectedIdSet = useMemo(() => new Set(selectedObjectIds), [selectedObjectIds]);
  const activeDragObjectIds = useMemo(
    () => (dragPreview?.hasMoved ? new Set(dragPreview.objectIds) : new Set<string>()),
    [dragPreview],
  );

  const previewObjects = useMemo(
    () => applyTransientPreviews(snapshot.objects, dragPreview, resizePreview),
    [dragPreview, resizePreview, snapshot.objects],
  );

  const flowScene = useMemo(() => {
    const scene = mapBoardObjectsToFlow(previewObjects);
    if (selectedIdSet.size === 0) {
      return scene;
    }
    const edges = scene.edges.map((edge) =>
      selectedIdSet.has(edge.id)
        ? {
            ...edge,
            style: {
              ...edge.style,
              strokeWidth: ((edge.style?.strokeWidth as number | undefined) ?? 2) + 1.5,
              filter: "drop-shadow(0 0 4px rgba(59, 91, 253, 0.55))",
            },
          }
        : edge,
    );
    return { nodes: scene.nodes, edges };
  }, [previewObjects, selectedIdSet]);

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
        setOverlayViewport((prev) =>
          Math.abs(prev.zoom - currentViewportRef.current.zoom) > 0.0005 ||
          Math.abs(prev.x - currentViewportRef.current.x) > 0.25 ||
          Math.abs(prev.y - currentViewportRef.current.y) > 0.25
            ? { ...currentViewportRef.current }
            : prev,
        );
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
      setOverlayViewport(next);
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
    };
  }, []);

  const finishGesture = useCallback(
    (pointerId: number) => {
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
          const changed =
            activeResize.currentStart.x !== activeResize.initialStart.x ||
            activeResize.currentStart.y !== activeResize.initialStart.y ||
            activeResize.currentEnd.x !== activeResize.initialEnd.x ||
            activeResize.currentEnd.y !== activeResize.initialEnd.y;
          if (changed) {
            onResizeConnector?.(
              activeResize.objectId,
              activeResize.currentStart,
              activeResize.currentEnd,
            );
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
            onSelectedObjectIdsChange?.(outcome.nextSelectedIds);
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
          onSelectedObjectIdsChange?.([]);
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
      transientStore,
    ],
  );

  // Track drag, resize, and marquee gestures on window instead of using ancestor
  // setPointerCapture, which retargets pointerup/click/dblclick away from child nodes.
  const hasActiveGesture = Boolean(dragPreview) || Boolean(resizePreview) || Boolean(marqueePreview);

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

      const localPoint = toLocalPoint(event.clientX, event.clientY);
      if (!localPoint) {
        return;
      }
      const worldPoint = screenToWorld(localPoint, currentViewportRef.current);

      const activeResize = resizePreviewRef.current;
      if (activeResize && activeResize.pointerId === event.pointerId) {
        const delta: Point = {
          x: worldPoint.x - activeResize.startWorld.x,
          y: worldPoint.y - activeResize.startWorld.y,
        };
        if (activeResize.kind === "box") {
          let currentRect = computeResizedRect(
            activeResize.initialRect,
            activeResize.handle,
            delta,
            activeResize.minSize,
          );
          if (snapEnabledRef.current && !event.altKey) {
            const excluded = new Set([activeResize.objectId]);
            const candidates = collectSnapCandidates(store.getObjects(), excluded);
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
          const endpoints = computeResizedConnectorEndpoints(
            activeResize.initialStart,
            activeResize.initialEnd,
            activeResize.handle,
            delta,
            MIN_CONNECTOR_LENGTH,
          );
          const updated: ResizePreviewState = {
            ...activeResize,
            currentStart: endpoints.start,
            currentEnd: endpoints.end,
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
              const candidates = collectSnapCandidates(allObjects, movingSet);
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
          onSelectedObjectIdsChange?.(nextIds);
        }
      }
    };

    const handleWindowPointerUp = (event: PointerEvent) => {
      finishGesture(event.pointerId);
    };

    const handleWindowPointerCancel = (event: PointerEvent) => {
      if (
        dragPreviewRef.current?.pointerId === event.pointerId ||
        resizePreviewRef.current?.pointerId === event.pointerId ||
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
  }, [
    clearTransientInteractions,
    finishGesture,
    hasActiveGesture,
    onSelectedObjectIdsChange,
    store,
    toLocalPoint,
    transientStore,
  ]);

  const isHandPanActive = toolMode === "hand" || isSpacePressed;
  const isCreateOverlayActive = isCreationTool(toolMode) && !isSpacePressed;
  const isSelectMode = toolMode === "select" && !isSpacePressed;

  const handleCommitObject = useCallback(
    (id: string, patch: BoardObjectPatch) => {
      if (onUpdateObject) {
        onUpdateObject(id, patch);
      } else {
        store.updateObject(id, { ...patch, updatedAt: new Date().toISOString() });
      }
    },
    [onUpdateObject, store],
  );

  const handleStartEdit = useCallback(
    (id: string) => {
      const target = store.getObjectById(id);
      if (!target || target.locked) {
        return;
      }
      clearTransientInteractions();
      onSelectedObjectIdsChange?.([id]);
      onEditingObjectIdChange?.(id);
    },
    [clearTransientInteractions, onEditingObjectIdChange, onSelectedObjectIdsChange, store],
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

      const unlockedDragIds = dragIds.filter((candidateId) => {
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
        clickedLocked: Boolean(target.locked),
      };

      dragPreviewRef.current = nextDrag;
      setDragPreview(nextDrag);
    },
    [
      editingObjectId,
      isSelectMode,
      onEditingObjectIdChange,
      onSelectedObjectIdsChange,
      store,
      toLocalPoint,
    ],
  );

  const handleStartBoxResize = useCallback(
    (objectId: string, handle: ResizeHandle, event: ReactPointerEvent) => {
      if (!isSelectMode || event.button !== 0) {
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
    [isSelectMode, store, toLocalPoint],
  );

  const handleStartConnectorResize = useCallback(
    (objectId: string, handle: ConnectorEndpointHandle, event: ReactPointerEvent) => {
      if (!isSelectMode || event.button !== 0) {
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
      const nextResize: ResizePreviewState = {
        kind: "connector",
        pointerId: event.pointerId,
        objectId,
        handle,
        startWorld,
        initialStart: { ...target.start },
        initialEnd: { ...target.end },
        currentStart: { ...target.start },
        currentEnd: { ...target.end },
      };
      resizePreviewRef.current = nextResize;
      setResizePreview(nextResize);
    },
    [isSelectMode, store, toLocalPoint],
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
      selectedObjectIds: selectedIdSet,
      activeDragObjectIds,
      editingObjectId,
      isSelectMode,
      onObjectPointerDown: handleObjectPointerDown,
      onObjectContextMenu: handleObjectContextMenu,
      onStartEdit: handleStartEdit,
      onCommitObject: handleCommitObject,
      onFinishEdit: handleFinishEdit,
    }),
    [
      activeDragObjectIds,
      editingObjectId,
      handleCommitObject,
      handleFinishEdit,
      handleObjectContextMenu,
      handleObjectPointerDown,
      handleStartEdit,
      isSelectMode,
      selectedIdSet,
    ],
  );

  const handleCreatePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!isCreationTool(toolMode) || event.button !== 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const localPoint = toLocalPoint(event.clientX, event.clientY);
      if (!localPoint) {
        return;
      }
      const viewport = { ...currentViewportRef.current };
      const startWorld = screenToWorld(localPoint, viewport);
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragCreation({ toolMode, startWorld, currentWorld: startWorld, viewport });
    },
    [toLocalPoint, toolMode],
  );

  const handleCreatePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!dragCreation) {
        return;
      }
      const localPoint = toLocalPoint(event.clientX, event.clientY);
      if (!localPoint) {
        return;
      }
      const currentWorld = screenToWorld(localPoint, dragCreation.viewport);
      setDragCreation((prev) => (prev ? { ...prev, currentWorld } : null));
    },
    [dragCreation, toLocalPoint],
  );

  const handleCreatePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!dragCreation || !isCreationTool(toolMode) || dragCreation.toolMode !== toolMode) {
        return;
      }
      event.stopPropagation();
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      const localPoint = toLocalPoint(event.clientX, event.clientY);
      const endWorld = localPoint
        ? screenToWorld(localPoint, dragCreation.viewport)
        : dragCreation.currentWorld;

      const created = createBoardObjectForTool(
        toolMode,
        { start: dragCreation.startWorld, end: endWorld },
        { existingObjects: store.getObjects() },
      );

      setDragCreation(null);
      store.addObject(created);
      onObjectCreated?.(created);
    },
    [dragCreation, onObjectCreated, store, toLocalPoint, toolMode],
  );

  const gridMetrics = useMemo(
    () => computeGridMetrics(overlayViewport, { mode: gridMode }),
    [gridMode, overlayViewport],
  );

  // Only lock panOnDrag/panOnScroll once movement actually begins so simple clicks
  // and double-clicks do not reconfigure React Flow's XYPanZoom mid-gesture.
  const isObjectInteractionActive =
    Boolean(dragPreview?.hasMoved) ||
    Boolean(resizePreview) ||
    Boolean(marqueePreview?.hasMoved);

  const activeResizeCursor =
    resizePreview?.kind === "box"
      ? getResizeCursor(resizePreview.handle)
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
        className={`canvas-container ${cursorClass} ${isSelectMode ? "is-select-mode" : ""} ${dragPreview?.hasMoved ? "is-dragging-object" : ""}`}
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
              window.requestAnimationFrame(() => {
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
                Math.min(2.2, 1.5 / Math.sqrt(Math.max(0.2, overlayViewport.zoom))),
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
          objects={snapshot.objects}
          selectedObjectIds={selectedObjectIds}
          editingObjectId={editingObjectId}
          viewport={overlayViewport}
          isSelectMode={isSelectMode}
          dragPreview={dragPreview}
          resizePreview={resizePreview}
          marqueePreview={marqueePreview}
          snapGuides={snapGuides}
          onStartBoxResize={handleStartBoxResize}
          onStartConnectorResize={handleStartConnectorResize}
        />

        {isCreateOverlayActive && (
          <div
            className="canvas-create-overlay"
            aria-label={`Click or drag to create ${toolMode.replace("_", " ")}`}
            onPointerDown={handleCreatePointerDown}
            onPointerMove={handleCreatePointerMove}
            onPointerUp={handleCreatePointerUp}
            onPointerCancel={() => setDragCreation(null)}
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
