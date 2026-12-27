import {
  getBoardObjectBounds,
  getRectBounds,
  getVisibleWorldBounds,
} from "@mirro/canvas-engine";
import type { BoardObject, Point, Rect } from "@mirro/canvas-engine";
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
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

interface MapProjection {
  readonly scale: number;
  readonly offsetX: number;
  readonly offsetY: number;
  toMapX(x: number): number;
  toMapY(y: number): number;
  toWorld(mapX: number, mapY: number): Point;
}

function buildProjection(rawBounds: Rect): MapProjection {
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
}

/**
 * Renderer-agnostic mini-map navigator drawing board objects onto a single
 * DPR-aware HTML5 canvas (eliminating up to 2,000 SVG DOM nodes) with a
 * lightweight live viewport box overlay that updates independently during pan/zoom.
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

  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const selectedSet = useMemo(() => new Set(selectedObjectIds), [selectedObjectIds]);

  const contentBounds: Rect = useMemo(() => {
    if (objects.length === 0) {
      return { x: -400, y: -300, width: 800, height: 600 };
    }
    return (
      getRectBounds(objects.map((obj) => getBoardObjectBounds(obj))) ?? {
        x: -400,
        y: -300,
        width: 800,
        height: 600,
      }
    );
  }, [objects]);

  const projection = useMemo(() => buildProjection(contentBounds), [contentBounds]);

  // Paint all static objects onto the canvas only when objects, selection, or projection change.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }

    const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    const targetW = Math.round(MAP_WIDTH * dpr);
    const targetH = Math.round(MAP_HEIGHT * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, MAP_WIDTH, MAP_HEIGHT);

    const { scale, offsetX, offsetY } = projection;

    for (const object of objects) {
      const isSelected = selectedSet.has(object.id);
      if (object.type === "connector") {
        ctx.save();
        ctx.globalAlpha = 0.7;
        ctx.strokeStyle = isSelected ? "#3b5bfd" : object.strokeColor;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(object.start.x * scale + offsetX, object.start.y * scale + offsetY);
        ctx.lineTo(object.end.x * scale + offsetX, object.end.y * scale + offsetY);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      const x = object.x * scale + offsetX;
      const y = object.y * scale + offsetY;
      const width = Math.max(2, object.width * scale);
      const height = Math.max(2, object.height * scale);

      if (object.type === "frame") {
        ctx.fillStyle = "rgba(226, 232, 240, 0.35)";
        ctx.strokeStyle = isSelected ? "#3b5bfd" : "#94a3b8";
        ctx.lineWidth = isSelected ? 1.5 : 1;
        ctx.fillRect(x, y, width, height);
        ctx.strokeRect(x, y, width, height);
        continue;
      }

      if (object.type === "sticky_note") {
        ctx.fillStyle = object.backgroundColor;
        ctx.strokeStyle = isSelected ? "#3b5bfd" : "rgba(15, 23, 42, 0.16)";
        ctx.lineWidth = isSelected ? 1.2 : 0.6;
        ctx.fillRect(x, y, width, height);
        ctx.strokeRect(x, y, width, height);
        continue;
      }

      if (object.type === "shape") {
        const hasFill = object.fillColor !== "transparent";
        ctx.strokeStyle = isSelected ? "#3b5bfd" : object.strokeColor;
        ctx.lineWidth = isSelected ? 1.2 : 0.8;
        if (object.shapeKind === "ellipse") {
          ctx.beginPath();
          ctx.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
          if (hasFill) {
            ctx.fillStyle = object.fillColor;
            ctx.fill();
          }
          ctx.stroke();
        } else {
          if (hasFill) {
            ctx.fillStyle = object.fillColor;
            ctx.fillRect(x, y, width, height);
          }
          ctx.strokeRect(x, y, width, height);
        }
        continue;
      }

      ctx.save();
      ctx.globalAlpha = 0.75;
      ctx.fillStyle = isSelected ? "#3b5bfd" : "#475569";
      ctx.fillRect(x, y, Math.max(4, width), Math.max(2, Math.min(4, height)));
      ctx.restore();
    }
  }, [objects, projection, selectedSet]);

  const panFromClientPoint = useCallback(
    (clientX: number, clientY: number) => {
      const stage = stageRef.current;
      if (!stage) {
        return;
      }
      const rect = stage.getBoundingClientRect();
      const mapX = clientX - rect.left;
      const mapY = clientY - rect.top;
      onPanToWorld(projection.toWorld(mapX, mapY));
    },
    [onPanToWorld, projection],
  );

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setIsDragging(true);
    panFromClientPoint(event.clientX, event.clientY);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!isDragging) {
      return;
    }
    panFromClientPoint(event.clientX, event.clientY);
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setIsDragging(false);
  };

  const visibleWorld: Rect =
    containerSize.width > 0 && containerSize.height > 0
      ? getVisibleWorldBounds(viewport, containerSize)
      : { x: -400, y: -300, width: 800, height: 600 };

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
      <div
        ref={stageRef}
        className={`minimap-stage ${isDragging ? "is-dragging" : ""}`}
        style={{ width: MAP_WIDTH, height: MAP_HEIGHT }}
        role="img"
        aria-label="Mini-map preview. Click or drag to navigate the board."
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => setIsDragging(false)}
      >
        <canvas
          ref={canvasRef}
          className="minimap-canvas"
          style={{ width: MAP_WIDTH, height: MAP_HEIGHT }}
        />
        <div
          className="minimap-viewport-box"
          style={{
            transform: `translate3d(${viewRectX}px, ${viewRectY}px, 0)`,
            width: viewRectW,
            height: viewRectH,
          }}
        />
      </div>
    </aside>
  );
}

export const MiniMapNavigator = memo(MiniMapNavigatorComponent);
