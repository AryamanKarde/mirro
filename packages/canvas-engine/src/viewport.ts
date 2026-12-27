import { clamp } from "./geometry.js";
import type { Point, Rect, Size } from "./geometry.js";

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export interface ZoomLimits {
  minZoom?: number;
  maxZoom?: number;
}

export interface FitOptions extends ZoomLimits {
  padding?: number;
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 4;
export const ZOOM_STEP_FACTOR = 1.25;
export const FIT_PADDING = 64;
export const DEFAULT_FIT_MAX_ZOOM = 1;
export const ZOOM_PRESETS: readonly number[] = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];

export const DEFAULT_VIEWPORT: Readonly<Viewport> = {
  x: 0,
  y: 0,
  zoom: 1,
};

function resolveZoomLimits(limits?: ZoomLimits): { minZoom: number; maxZoom: number } {
  const minZoom = limits?.minZoom ?? MIN_ZOOM;
  const maxZoom = limits?.maxZoom ?? MAX_ZOOM;
  if (!Number.isFinite(minZoom) || minZoom <= 0) {
    throw new RangeError(`minZoom must be a finite positive number, received ${minZoom}`);
  }
  if (!Number.isFinite(maxZoom) || maxZoom < minZoom) {
    throw new RangeError(`maxZoom (${maxZoom}) must be finite and >= minZoom (${minZoom})`);
  }
  return { minZoom, maxZoom };
}

function assertValidZoom(zoom: number): void {
  if (!Number.isFinite(zoom) || zoom <= 0) {
    throw new RangeError(`viewport zoom must be a finite positive number, received ${zoom}`);
  }
}

/**
 * Clamps a requested zoom factor within configured bounds.
 */
export function clampZoom(zoom: number, limits?: ZoomLimits): number {
  const { minZoom, maxZoom } = resolveZoomLimits(limits);
  if (!Number.isFinite(zoom)) {
    return clamp(1, minZoom, maxZoom);
  }
  return clamp(zoom, minZoom, maxZoom);
}

/**
 * Converts a client-space point (e.g. pointer clientX/clientY) into local canvas
 * screen coordinates given the canvas container's top-left origin.
 */
export function offsetPointByOrigin(point: Point, origin: Point): Point {
  return {
    x: point.x - origin.x,
    y: point.y - origin.y,
  };
}

/**
 * Converts a screen-space coordinate (relative to the canvas container) into board/world space.
 * Pure domain math independent of React or DOM APIs.
 */
export function screenToWorld(point: Point, viewport: Viewport): Point {
  assertValidZoom(viewport.zoom);
  return {
    x: (point.x - viewport.x) / viewport.zoom,
    y: (point.y - viewport.y) / viewport.zoom,
  };
}

/**
 * Converts a board/world-space coordinate into screen space (relative to the canvas container).
 */
export function worldToScreen(point: Point, viewport: Viewport): Point {
  assertValidZoom(viewport.zoom);
  return {
    x: point.x * viewport.zoom + viewport.x,
    y: point.y * viewport.zoom + viewport.y,
  };
}

/**
 * Converts a screen-space delta vector into world-space delta units.
 */
export function screenDeltaToWorld(delta: Point, zoom: number): Point {
  assertValidZoom(zoom);
  return {
    x: delta.x / zoom,
    y: delta.y / zoom,
  };
}

/**
 * Converts a world-space delta vector into screen-space delta pixels.
 */
export function worldDeltaToScreen(delta: Point, zoom: number): Point {
  assertValidZoom(zoom);
  return {
    x: delta.x * zoom,
    y: delta.y * zoom,
  };
}

/**
 * Converts a screen-space rectangle into board/world space.
 */
export function screenRectToWorld(rect: Rect, viewport: Viewport): Rect {
  const topLeft = screenToWorld({ x: rect.x, y: rect.y }, viewport);
  const size = screenDeltaToWorld({ x: rect.width, y: rect.height }, viewport.zoom);
  return {
    x: topLeft.x,
    y: topLeft.y,
    width: size.x,
    height: size.y,
  };
}

/**
 * Converts a board/world-space rectangle into screen space.
 */
export function worldRectToScreen(rect: Rect, viewport: Viewport): Rect {
  const topLeft = worldToScreen({ x: rect.x, y: rect.y }, viewport);
  const size = worldDeltaToScreen({ x: rect.width, y: rect.height }, viewport.zoom);
  return {
    x: topLeft.x,
    y: topLeft.y,
    width: size.x,
    height: size.y,
  };
}

/**
 * Returns the world-space rectangle currently visible inside a container of the given size.
 */
export function getVisibleWorldBounds(viewport: Viewport, containerSize: Size): Rect {
  return screenRectToWorld(
    {
      x: 0,
      y: 0,
      width: Math.max(0, containerSize.width),
      height: Math.max(0, containerSize.height),
    },
    viewport,
  );
}

/**
 * Translates the viewport by a screen-space delta.
 */
export function panViewport(viewport: Viewport, deltaScreen: Point): Viewport {
  if (deltaScreen.x === 0 && deltaScreen.y === 0) {
    return viewport;
  }
  return {
    x: viewport.x + deltaScreen.x,
    y: viewport.y + deltaScreen.y,
    zoom: viewport.zoom,
  };
}

/**
 * Zooms to a target zoom level while keeping the world point beneath anchorScreen stationary.
 * Returns the existing viewport reference when clamped zoom matches current zoom.
 */
export function zoomAtPoint(
  viewport: Viewport,
  anchorScreen: Point,
  targetZoom: number,
  limits?: ZoomLimits,
): Viewport {
  assertValidZoom(viewport.zoom);
  const nextZoom = clampZoom(targetZoom, limits);
  if (nextZoom === viewport.zoom) {
    return viewport;
  }

  const worldAnchor = screenToWorld(anchorScreen, viewport);
  return {
    x: anchorScreen.x - worldAnchor.x * nextZoom,
    y: anchorScreen.y - worldAnchor.y * nextZoom,
    zoom: nextZoom,
  };
}

/**
 * Multiplies the current zoom by a positive factor while preserving anchorScreen's world position.
 */
export function zoomByFactorAtPoint(
  viewport: Viewport,
  anchorScreen: Point,
  factor: number,
  limits?: ZoomLimits,
): Viewport {
  if (!Number.isFinite(factor) || factor <= 0) {
    return viewport;
  }
  return zoomAtPoint(viewport, anchorScreen, viewport.zoom * factor, limits);
}

/**
 * Steps zoom in or out to the next preset level (with epsilon guard to avoid getting stuck).
 */
export function zoomStepAtPoint(
  viewport: Viewport,
  anchorScreen: Point,
  direction: "in" | "out",
  limits?: ZoomLimits,
): Viewport {
  const { minZoom, maxZoom } = resolveZoomLimits(limits);
  const epsilon = 0.005;

  let targetZoom: number;
  if (direction === "in") {
    const nextPreset = ZOOM_PRESETS.find((preset) => preset > viewport.zoom + epsilon);
    targetZoom = nextPreset ?? viewport.zoom * ZOOM_STEP_FACTOR;
  } else {
    let prevPreset: number | undefined;
    for (let i = ZOOM_PRESETS.length - 1; i >= 0; i -= 1) {
      const candidate = ZOOM_PRESETS[i];
      if (candidate !== undefined && candidate < viewport.zoom - epsilon) {
        prevPreset = candidate;
        break;
      }
    }
    targetZoom = prevPreset ?? viewport.zoom / ZOOM_STEP_FACTOR;
  }

  return zoomAtPoint(viewport, anchorScreen, clamp(targetZoom, minZoom, maxZoom), {
    minZoom,
    maxZoom,
  });
}

/**
 * Returns a viewport that centers world origin (0, 0) within containerSize at the given zoom.
 */
export function centerOriginViewport(containerSize: Size, zoom = 1): Viewport {
  const safeZoom = clampZoom(zoom);
  const width = Number.isFinite(containerSize.width) ? Math.max(0, containerSize.width) : 0;
  const height = Number.isFinite(containerSize.height) ? Math.max(0, containerSize.height) : 0;
  return {
    x: width / 2,
    y: height / 2,
    zoom: safeZoom,
  };
}

/**
 * Resets the viewport to 100% zoom. When containerSize is provided with positive dimensions,
 * world origin (0, 0) is centered in the container; otherwise returns DEFAULT_VIEWPORT.
 */
export function resetViewport(containerSize?: Size): Viewport {
  if (!containerSize || containerSize.width <= 0 || containerSize.height <= 0) {
    return { ...DEFAULT_VIEWPORT };
  }
  return centerOriginViewport(containerSize, 1);
}

/**
 * Computes a viewport that frames bounds centered inside containerSize with screen-space padding.
 */
export function fitBoundsInViewport(
  bounds: Rect,
  containerSize: Size,
  options?: FitOptions,
): Viewport {
  const { minZoom, maxZoom } = resolveZoomLimits({
    minZoom: options?.minZoom ?? MIN_ZOOM,
    maxZoom: options?.maxZoom ?? DEFAULT_FIT_MAX_ZOOM,
  });
  const padding = Math.max(0, options?.padding ?? FIT_PADDING);

  if (
    !Number.isFinite(containerSize.width) ||
    !Number.isFinite(containerSize.height) ||
    containerSize.width <= 0 ||
    containerSize.height <= 0
  ) {
    return { ...DEFAULT_VIEWPORT };
  }

  const availableWidth = Math.max(1, containerSize.width - padding * 2);
  const availableHeight = Math.max(1, containerSize.height - padding * 2);

  const safeWidth = Math.max(0, bounds.width);
  const safeHeight = Math.max(0, bounds.height);

  let zoom: number;
  if (safeWidth === 0 && safeHeight === 0) {
    zoom = clamp(1, minZoom, maxZoom);
  } else {
    const scaleX = safeWidth > 0 ? availableWidth / safeWidth : Infinity;
    const scaleY = safeHeight > 0 ? availableHeight / safeHeight : Infinity;
    zoom = clamp(Math.min(scaleX, scaleY), minZoom, maxZoom);
  }

  const centerX = bounds.x + safeWidth / 2;
  const centerY = bounds.y + safeHeight / 2;

  return {
    x: containerSize.width / 2 - centerX * zoom,
    y: containerSize.height / 2 - centerY * zoom,
    zoom,
  };
}

/**
 * Compares two viewports within an absolute floating-point tolerance.
 */
export function areViewportsEqual(a: Viewport, b: Viewport, epsilon = 1e-6): boolean {
  return (
    Math.abs(a.x - b.x) <= epsilon &&
    Math.abs(a.y - b.y) <= epsilon &&
    Math.abs(a.zoom - b.zoom) <= epsilon
  );
}

/**
 * Cubic ease-out interpolation curve in [0, 1].
 */
export function easeOutCubic(t: number): number {
  const clamped = clamp(t, 0, 1);
  return 1 - Math.pow(1 - clamped, 3);
}

/**
 * Linearly interpolates between two viewports with t clamped to [0, 1].
 */
export function lerpViewport(from: Viewport, to: Viewport, t: number): Viewport {
  const progress = clamp(t, 0, 1);
  if (progress === 0) {
    return from;
  }
  if (progress === 1) {
    return to;
  }
  return {
    x: from.x + (to.x - from.x) * progress,
    y: from.y + (to.y - from.y) * progress,
    zoom: from.zoom + (to.zoom - from.zoom) * progress,
  };
}
