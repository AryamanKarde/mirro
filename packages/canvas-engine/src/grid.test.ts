import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_GRID_SCREEN_SPACING,
  DEFAULT_MIN_GRID_SCREEN_SPACING,
  computeGridMetrics,
} from "./grid.js";

describe("grid metrics", () => {
  it("keeps screen spacing bounded across extreme zoom levels", () => {
    for (const zoom of [0.1, 0.15, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4]) {
      const metrics = computeGridMetrics({ x: 120, y: -80, zoom });
      expect(metrics.minor.spacingScreen).toBeGreaterThanOrEqual(DEFAULT_MIN_GRID_SCREEN_SPACING);
      expect(metrics.minor.spacingScreen).toBeLessThanOrEqual(DEFAULT_MAX_GRID_SCREEN_SPACING);
      expect(metrics.minor.opacity).toBeGreaterThanOrEqual(0.2);
      expect(metrics.minor.opacity).toBeLessThanOrEqual(1);
      expect(metrics.minor.offsetX).toBeGreaterThanOrEqual(0);
      expect(metrics.minor.offsetX).toBeLessThan(metrics.minor.spacingScreen);
      expect(metrics.minor.offsetY).toBeGreaterThanOrEqual(0);
      expect(metrics.minor.offsetY).toBeLessThan(metrics.minor.spacingScreen);
    }
  });

  it("stays locked to world coordinates when panning by whole multiples of spacing", () => {
    const base = computeGridMetrics({ x: 10, y: 20, zoom: 1 });
    const shifted = computeGridMetrics({
      x: 10 + base.minor.spacingScreen * 4,
      y: 20 - base.minor.spacingScreen * 3,
      zoom: 1,
    });
    expect(shifted.minor.offsetX).toBeCloseTo(base.minor.offsetX, 6);
    expect(shifted.minor.offsetY).toBeCloseTo(base.minor.offsetY, 6);
  });

  it("zeros opacity when grid mode is none", () => {
    const metrics = computeGridMetrics({ x: 0, y: 0, zoom: 1 }, { mode: "none" });
    expect(metrics.minor.opacity).toBe(0);
    expect(metrics.major.opacity).toBe(0);
  });
});
