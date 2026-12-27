import { clamp } from "./geometry.js";
import type { Viewport } from "./viewport.js";

export type GridMode = "dots" | "lines" | "none";

export const DEFAULT_GRID_SPACING = 24;
export const DEFAULT_GRID_MAJOR_MULTIPLIER = 5;
export const DEFAULT_MIN_GRID_SCREEN_SPACING = 14;
export const DEFAULT_MAX_GRID_SCREEN_SPACING = 96;

export interface GridLevel {
  spacingWorld: number;
  spacingScreen: number;
  offsetX: number;
  offsetY: number;
  opacity: number;
}

export interface GridMetrics {
  mode: GridMode;
  minor: GridLevel;
  major: GridLevel;
}

export interface GridOptions {
  mode?: GridMode;
  baseSpacing?: number;
  majorMultiplier?: number;
  minScreenSpacing?: number;
  maxScreenSpacing?: number;
}

function normalizeModulo(value: number, step: number): number {
  if (step <= 0 || !Number.isFinite(step) || !Number.isFinite(value)) {
    return 0;
  }
  const mod = value % step;
  return mod < 0 ? mod + step : mod;
}

/**
 * Computes adaptive minor and major grid spacing locked to world coordinates.
 * Screen-space spacing stays comfortably bounded across extreme zoom levels
 * while fading minor lines/dots smoothly before stepping up a scale tier.
 */
export function computeGridMetrics(viewport: Viewport, options?: GridOptions): GridMetrics {
  const mode = options?.mode ?? "dots";
  const baseSpacing = options?.baseSpacing ?? DEFAULT_GRID_SPACING;
  const majorMultiplier = options?.majorMultiplier ?? DEFAULT_GRID_MAJOR_MULTIPLIER;
  const minScreenSpacing = options?.minScreenSpacing ?? DEFAULT_MIN_GRID_SCREEN_SPACING;
  const maxScreenSpacing = options?.maxScreenSpacing ?? DEFAULT_MAX_GRID_SCREEN_SPACING;

  const zoom = Number.isFinite(viewport.zoom) && viewport.zoom > 0 ? viewport.zoom : 1;
  let spacingWorld = baseSpacing;
  let spacingScreen = spacingWorld * zoom;

  // Scale up by majorMultiplier when zoomed far out so grid never becomes dense noise.
  let guard = 0;
  while (spacingScreen < minScreenSpacing && guard < 16) {
    spacingWorld *= majorMultiplier;
    spacingScreen = spacingWorld * zoom;
    guard += 1;
  }

  // Scale down when zoomed far in so grid remains useful for alignment.
  guard = 0;
  while (spacingScreen > maxScreenSpacing && guard < 16) {
    spacingWorld /= majorMultiplier;
    spacingScreen = spacingWorld * zoom;
    guard += 1;
  }

  const majorWorld = spacingWorld * majorMultiplier;
  const majorScreen = majorWorld * zoom;

  // Gently fade minor grid as screen spacing approaches minScreenSpacing.
  const fadeRange = Math.max(1, minScreenSpacing);
  const minorOpacity =
    mode === "none" ? 0 : clamp((spacingScreen - minScreenSpacing * 0.5) / fadeRange, 0.2, 1);

  return {
    mode,
    minor: {
      spacingWorld,
      spacingScreen,
      offsetX: normalizeModulo(viewport.x, spacingScreen),
      offsetY: normalizeModulo(viewport.y, spacingScreen),
      opacity: minorOpacity,
    },
    major: {
      spacingWorld: majorWorld,
      spacingScreen: majorScreen,
      offsetX: normalizeModulo(viewport.x, majorScreen),
      offsetY: normalizeModulo(viewport.y, majorScreen),
      opacity: mode === "none" ? 0 : 1,
    },
  };
}
