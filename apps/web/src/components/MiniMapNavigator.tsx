import {
  getBoardObjectBounds,
  getRectBounds,
  getVisibleWorldBounds,
} from "@mirro/canvas-engine";
import type { BoardObject, Point, Rect } from "@mirro/canvas-engine";
import { memo, useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { BoardTransientStore } from "../canvas/transient-store.js";
import { CloseIcon } from "./Icons.js";

export interface MiniMapNavigatorProps {
  objects: readonly BoardObject[];
  selectedObjectIds: readonly string[];
  transientStore: BoardTransientStore;
  onPanToWorld: (point: Point) => void;
  onClose: () => void;
}

const MAP_WIDTH = 188;
const MAP_HEIGHT = 124;
const MAP_PADDING = 10;

/**
 * Renderer-agnostic SVG mini-map navigator displaying board objects and the
 * live viewport rectangle. Click or drag to pan the canvas smoothly.
 */
function MiniMapNavigatorComponent({
  objects,
  selectedObjectIds,
  transientStore,
  onPanToWorld,
  onClose,
}: MiniMapNavigatorProps) {
  const subscribe = useCallback(
    (listener: () => void) => transientStore.subscribeViewport(listener),
    [transientStore],
  );
  const getSnapshot = useCallback(() => transientStore.getViewportSnapshot(), [transientStore]);
  const { viewport, containerSize } = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const selectedSet = useMemo(() => new Set(selectedObjectIds), [selectedObjectIds]);

  const visibleWorld: Rect = useMemo(
    () =>
      containerSize.width > 0 && containerSize.height > 0
        ? getVisibleWorldBounds(viewport, containerSize)
        : { x: -400, y: -300, width: 800, height: 600 },
    [containerSize, viewport],
  );

  const projection = useMemo(() => {
    const rects: Rect[] = objects.map((obj) => getBoardObjectBounds(obj));
    rects.push(visibleWorld);
    const rawBounds = getRectBounds(rects) ?? { x: -400, y: -300, width: 800, height: 600 };

    const safeW = Math.max(200, rawBounds.width);
    const safeH = Math.max(150, rawBounds.height);
    const padX = safeW * 0.1;
    const padY = safeH * 0.1;
    const worldBounds: Rect = {
      x: rawBounds.x - padX,
      y: rawBounds.y - padY,
      width: safeW + padX * 2,
      height: safeH + padY * 2,
    };

    const innerW = MAP_WIDTH - MAP_PADDING * 2;
    const innerH = MAP_HEIGHT - MAP_PADDING * 2;
    const scale = Math.min(innerW / worldBounds.width, innerH / worldBounds.height);
    const offsetX = MAP_PADDING + (innerW - worldBounds.width * scale) / 2 - worldBounds.x * scale;
    const offsetY = MAP_PADDING + (innerH - worldBounds.height * scale) / 2 - worldBounds.y * scale;

    return {
      scale,
      offsetX,
      offsetY,
      toMapX: (x: number) => x * scale + offsetX,
      toMapY: (y: number) => y * scale + offsetY,
      toWorld: (mapX: number, mapY: number): Point => ({
        x: (mapX - offsetX) / scale,
        y: (mapY - offsetY) / scale,
      }),
    };
  }, [objects, visibleWorld]);

  const panFromClientPoint = useCallback(
    (clientX: number, clientY: number) => {
      const svg = svgRef.current;
      if (!svg) {
        return;
      }
      const rect = svg.getBoundingClientRect();
      const mapX = clientX - rect.left;
      const mapY = clientY - rect.top;
      onPanToWorld(projection.toWorld(mapX, mapY));
    },
    [onPanToWorld, projection],
  );

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setIsDragging(true);
    panFromClientPoint(event.clientX, event.clientY);
  };

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!isDragging) {
      return;
    }
    panFromClientPoint(event.clientX, event.clientY);
  };

  const handlePointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setIsDragging(false);
  };

  const viewRectX = projection.toMapX(visibleWorld.x);
  const viewRectY = projection.toMapY(visibleWorld.y);
  const viewRectW = Math.max(8, visibleWorld.width * projection.scale);
  const viewRectH = Math.max(6, visibleWorld.height * projection.scale);

  return (
    <aside className="hud-panel hud-minimap" aria-label="Board navigator mini-map">
      <div className="minimap-header">
        <span className="minimap-title">Navigator</span>
        <button
          type="button"
          className="minimap-close-btn"
          aria-label="Hide mini-map"
          title="Hide mini-map"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      <svg
        ref={svgRef}
        width={MAP_WIDTH}
        height={MAP_HEIGHT}
        viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
        className={`minimap-svg ${isDragging ? "is-dragging" : ""}`}
        role="img"
        aria-label="Mini-map preview. Click or drag to navigate the board."
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => setIsDragging(false)}
      >
        {objects.map((object) => {
          const isSelected = selectedSet.has(object.id);
          if (object.type === "connector") {
            return (
              <line
                key={object.id}
                x1={projection.toMapX(object.start.x)}
                y1={projection.toMapY(object.start.y)}
                x2={projection.toMapX(object.end.x)}
                y2={projection.toMapY(object.end.y)}
                stroke={isSelected ? "#3b5bfd" : object.strokeColor}
                strokeWidth={1}
                opacity={0.7}
              />
            );
          }

          const x = projection.toMapX(object.x);
          const y = projection.toMapY(object.y);
          const width = Math.max(2, object.width * projection.scale);
          const height = Math.max(2, object.height * projection.scale);

          if (object.type === "frame") {
            return (
              <rect
                key={object.id}
                x={x}
                y={y}
                width={width}
                height={height}
                rx={2}
                fill="rgba(226, 232, 240, 0.35)"
                stroke={isSelected ? "#3b5bfd" : "#94a3b8"}
                strokeWidth={isSelected ? 1.5 : 1}
              />
            );
          }

          if (object.type === "sticky_note") {
            return (
              <rect
                key={object.id}
                x={x}
                y={y}
                width={width}
                height={height}
                rx={1}
                fill={object.backgroundColor}
                stroke={isSelected ? "#3b5bfd" : "rgba(15, 23, 42, 0.16)"}
                strokeWidth={isSelected ? 1.2 : 0.6}
              />
            );
          }

          if (object.type === "shape") {
            const fill = object.fillColor === "transparent" ? "none" : object.fillColor;
            if (object.shapeKind === "ellipse") {
              return (
                <ellipse
                  key={object.id}
                  cx={x + width / 2}
                  cy={y + height / 2}
                  rx={width / 2}
                  ry={height / 2}
                  fill={fill}
                  stroke={isSelected ? "#3b5bfd" : object.strokeColor}
                  strokeWidth={isSelected ? 1.2 : 0.8}
                />
              );
            }
            return (
              <rect
                key={object.id}
                x={x}
                y={y}
                width={width}
                height={height}
                rx={object.shapeKind === "rounded_rectangle" ? 2 : 0}
                fill={fill}
                stroke={isSelected ? "#3b5bfd" : object.strokeColor}
                strokeWidth={isSelected ? 1.2 : 0.8}
              />
            );
          }

          return (
            <rect
              key={object.id}
              x={x}
              y={y}
              width={Math.max(4, width)}
              height={Math.max(2, Math.min(4, height))}
              rx={1}
              fill={isSelected ? "#3b5bfd" : "#475569"}
              opacity={0.75}
            />
          );
        })}

        <rect
          x={viewRectX}
          y={viewRectY}
          width={viewRectW}
          height={viewRectH}
          rx={2}
          className="minimap-viewport-rect"
        />
      </svg>
    </aside>
  );
}

export const MiniMapNavigator = memo(MiniMapNavigatorComponent);
