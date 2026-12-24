import {
  DEFAULT_FIT_MAX_ZOOM,
  DEFAULT_VIEWPORT,
  FIT_PADDING,
  MAX_ZOOM,
  MIN_ZOOM,
  computeGridMetrics,
  fitBoundsInViewport,
  offsetPointByOrigin,
  resetViewport as resetEngineViewport,
  screenToWorld,
  zoomAtPoint,
  zoomStepAtPoint,
} from "@mirro/canvas-engine";
import type { Point, Size, Viewport } from "@mirro/canvas-engine";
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
import type { PointerEvent as ReactPointerEvent } from "react";
import type { BoardCanvasProps } from "../canvas-adapter.js";
import { isEditableElement } from "../interactions.js";
import { mapBoardObjectsToFlow } from "./mappers.js";
import { MIRRO_NODE_TYPES } from "./nodes/node-types.js";

const ANIMATION_DURATION_MS = 220;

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
  viewportRef,
  onZoomChange,
  onCursorWorldChange,
}: BoardCanvasProps) {
  const reactFlow = useReactFlow();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const currentViewportRef = useRef<Viewport>({ ...DEFAULT_VIEWPORT });
  const containerSizeRef = useRef<Size>({ width: 0, height: 0 });
  const hasInitializedRef = useRef(false);
  const cursorRafRef = useRef<number | null>(null);
  const pendingCursorRef = useRef<Point | null>(null);
  const zoomRafRef = useRef<number | null>(null);
  const pendingZoomRef = useRef<number>(DEFAULT_VIEWPORT.zoom);

  const [isSpacePressed, setIsSpacePressed] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [gridViewport, setGridViewport] = useState<Viewport>({ ...DEFAULT_VIEWPORT });

  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const getSnapshot = useCallback(() => store.getSnapshot(), [store]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const flowScene = useMemo(() => mapBoardObjectsToFlow(snapshot.objects), [snapshot.objects]);

  const flushZoom = useCallback(
    (nextViewport: Viewport) => {
      currentViewportRef.current = nextViewport;
      pendingZoomRef.current = nextViewport.zoom;
      if (zoomRafRef.current !== null) {
        return;
      }
      zoomRafRef.current = window.requestAnimationFrame(() => {
        zoomRafRef.current = null;
        onZoomChange?.(pendingZoomRef.current);
        setGridViewport((prev) =>
          Math.abs(prev.zoom - currentViewportRef.current.zoom) > 0.001
            ? { ...currentViewportRef.current }
            : prev,
        );
      });
    },
    [onZoomChange],
  );

  const applyViewport = useCallback(
    (next: Viewport, animate: boolean) => {
      const duration = animate ? getAnimationDuration() : 0;
      currentViewportRef.current = next;
      pendingZoomRef.current = next.zoom;
      onZoomChange?.(next.zoom);
      setGridViewport(next);
      void reactFlow.setViewport(next, { duration });
    },
    [onZoomChange, reactFlow],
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
    }),
    [applyViewport, fitToContent, getAnchorCenter, resetView],
  );

  // Measure container size via ResizeObserver and apply initial viewport once ready.
  useEffect(() => {
    const element = containerRef.current;
    if (!element) {
      return;
    }

    const updateSize = (width: number, height: number) => {
      containerSizeRef.current = { width, height };
      if (!hasInitializedRef.current && width > 0 && height > 0) {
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
  }, [fitToContent]);

  // Track temporary Spacebar hold for quick panning from any mode.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code === "Space" && !isEditableElement(event.target)) {
        event.preventDefault();
        setIsSpacePressed(true);
      }
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") {
        setIsSpacePressed(false);
      }
    };
    const handleBlur = () => {
      setIsSpacePressed(false);
      setIsPanning(false);
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);
    };
  }, []);

  // Cancel any pending rAF callbacks on unmount.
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

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!onCursorWorldChange) {
        return;
      }
      const element = containerRef.current;
      if (!element) {
        return;
      }
      const rect = element.getBoundingClientRect();
      const localPoint = offsetPointByOrigin(
        { x: event.clientX, y: event.clientY },
        { x: rect.left, y: rect.top },
      );
      pendingCursorRef.current = screenToWorld(localPoint, currentViewportRef.current);

      if (cursorRafRef.current !== null) {
        return;
      }
      cursorRafRef.current = window.requestAnimationFrame(() => {
        cursorRafRef.current = null;
        onCursorWorldChange(pendingCursorRef.current);
      });
    },
    [onCursorWorldChange],
  );

  const handlePointerLeave = useCallback(() => {
    onCursorWorldChange?.(null);
  }, [onCursorWorldChange]);

  const gridMetrics = useMemo(
    () => computeGridMetrics(gridViewport, { mode: gridMode }),
    [gridMode, gridViewport],
  );

  const isHandPanActive = toolMode === "hand" || isSpacePressed;
  const cursorClass = isPanning
    ? "canvas-cursor-grabbing"
    : isHandPanActive
      ? "canvas-cursor-grab"
      : "canvas-cursor-default";

  return (
    <div
      ref={containerRef}
      className={`canvas-container ${cursorClass}`}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
    >
      <ReactFlow
        nodes={flowScene.nodes}
        edges={flowScene.edges}
        nodeTypes={MIRRO_NODE_TYPES}
        minZoom={MIN_ZOOM}
        maxZoom={MAX_ZOOM}
        panOnScroll
        zoomOnScroll={false}
        zoomOnPinch
        zoomOnDoubleClick={false}
        panOnDrag={isHandPanActive ? true : [1]}
        preventScrolling
        onlyRenderVisibleElements
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        deleteKeyCode={null}
        onMoveStart={() => setIsPanning(true)}
        onMove={(_event, nextViewport) => flushZoom(nextViewport)}
        onMoveEnd={(_event, nextViewport) => {
          setIsPanning(false);
          flushZoom(nextViewport);
        }}
      >
        {gridMode === "dots" && (
          <Background
            id="mirro-grid-dots"
            variant={BackgroundVariant.Dots}
            gap={gridMetrics.minor.spacingWorld}
            size={Math.max(1.1, Math.min(2.2, 1.5 / Math.sqrt(Math.max(0.2, gridViewport.zoom))))}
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
    </div>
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
