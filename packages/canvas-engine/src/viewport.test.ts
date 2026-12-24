import { describe, expect, it } from "vitest";
import {
  DEFAULT_VIEWPORT,
  MAX_ZOOM,
  MIN_ZOOM,
  areViewportsEqual,
  centerOriginViewport,
  clampZoom,
  easeOutCubic,
  fitBoundsInViewport,
  getVisibleWorldBounds,
  lerpViewport,
  offsetPointByOrigin,
  panViewport,
  resetViewport,
  screenDeltaToWorld,
  screenRectToWorld,
  screenToWorld,
  worldDeltaToScreen,
  worldRectToScreen,
  worldToScreen,
  zoomAtPoint,
  zoomByFactorAtPoint,
  zoomStepAtPoint,
} from "./viewport.js";
import type { Viewport } from "./viewport.js";

describe("viewport coordinate transformations", () => {
  it("round-trips screen and world coordinates accurately across zooms and pans", () => {
    const viewports: Viewport[] = [
      { x: 0, y: 0, zoom: 1 },
      { x: 100, y: 50, zoom: 2 },
      { x: -340, y: 215, zoom: 0.25 },
      { x: 1280.5, y: -740.25, zoom: 3.33 },
      { x: -10000, y: 10000, zoom: MIN_ZOOM },
      { x: 5000, y: -5000, zoom: MAX_ZOOM },
    ];

    const screenPoints = [
      { x: 0, y: 0 },
      { x: 640, y: 360 },
      { x: 123.45, y: 987.65 },
      { x: -50, y: 140 },
    ];

    for (const vp of viewports) {
      for (const sp of screenPoints) {
        const world = screenToWorld(sp, vp);
        const backToScreen = worldToScreen(world, vp);
        expect(backToScreen.x).toBeCloseTo(sp.x, 6);
        expect(backToScreen.y).toBeCloseTo(sp.y, 6);
      }
    }
  });

  it("handles large world coordinates cleanly", () => {
    const vp: Viewport = { x: -2450, y: 1800, zoom: 0.75 };
    const worldPoint = { x: 100_000, y: -100_000 };
    const screen = worldToScreen(worldPoint, vp);
    const roundTrip = screenToWorld(screen, vp);
    expect(roundTrip.x).toBeCloseTo(worldPoint.x, 6);
    expect(roundTrip.y).toBeCloseTo(worldPoint.y, 6);
  });

  it("transforms deltas, rectangles, origins, and visible world bounds", () => {
    const vp: Viewport = { x: 200, y: 100, zoom: 2 };
    expect(screenDeltaToWorld({ x: 80, y: -40 }, vp.zoom)).toEqual({ x: 40, y: -20 });
    expect(worldDeltaToScreen({ x: 40, y: -20 }, vp.zoom)).toEqual({ x: 80, y: -40 });
    expect(offsetPointByOrigin({ x: 350, y: 210 }, { x: 50, y: 10 })).toEqual({ x: 300, y: 200 });

    const screenRect = { x: 200, y: 100, width: 400, height: 200 };
    const worldRect = screenRectToWorld(screenRect, vp);
    expect(worldRect).toEqual({ x: 0, y: 0, width: 200, height: 100 });
    expect(worldRectToScreen(worldRect, vp)).toEqual(screenRect);

    expect(getVisibleWorldBounds(vp, { width: 1000, height: 600 })).toEqual({
      x: -100,
      y: -50,
      width: 500,
      height: 300,
    });
  });

  it("throws on invalid non-positive or non-finite zoom values", () => {
    expect(() => screenToWorld({ x: 0, y: 0 }, { x: 0, y: 0, zoom: 0 })).toThrow(RangeError);
    expect(() => worldToScreen({ x: 0, y: 0 }, { x: 0, y: 0, zoom: -1 })).toThrow(RangeError);
    expect(() => screenDeltaToWorld({ x: 10, y: 10 }, Number.NaN)).toThrow(RangeError);
  });
});

describe("viewport navigation operations", () => {
  it("pans additively in screen space regardless of zoom", () => {
    const initial: Viewport = { x: 100, y: -50, zoom: 2.5 };
    expect(panViewport(initial, { x: 0, y: 0 })).toBe(initial);
    expect(panViewport(initial, { x: -30, y: 45 })).toEqual({
      x: 70,
      y: -5,
      zoom: 2.5,
    });
  });

  it("keeps the world point beneath the cursor invariant during zoomAtPoint", () => {
    let vp: Viewport = { x: 120, y: -80, zoom: 1 };
    const anchor = { x: 742, y: 418 };
    const initialWorld = screenToWorld(anchor, vp);

    for (const targetZoom of [1.5, 2.75, 4, 0.5, 0.1, 1.25]) {
      vp = zoomAtPoint(vp, anchor, targetZoom);
      const nextWorld = screenToWorld(anchor, vp);
      expect(nextWorld.x).toBeCloseTo(initialWorld.x, 6);
      expect(nextWorld.y).toBeCloseTo(initialWorld.y, 6);
    }
  });

  it("clamps zoom to limits without shifting viewport when already at the limit", () => {
    expect(clampZoom(0.01)).toBe(MIN_ZOOM);
    expect(clampZoom(10)).toBe(MAX_ZOOM);
    expect(clampZoom(Number.NaN)).toBe(1);

    const atMax: Viewport = { x: 40, y: -20, zoom: MAX_ZOOM };
    const zoomedMax = zoomAtPoint(atMax, { x: 500, y: 300 }, 99);
    expect(zoomedMax).toBe(atMax);

    const atMin: Viewport = { x: 40, y: -20, zoom: MIN_ZOOM };
    const zoomedMin = zoomAtPoint(atMin, { x: 500, y: 300 }, 0.001);
    expect(zoomedMin).toBe(atMin);
  });

  it("zooms by factor and steps through presets around an anchor point", () => {
    const start: Viewport = { x: 0, y: 0, zoom: 1 };
    const anchor = { x: 640, y: 360 };
    const anchorWorld = screenToWorld(anchor, start);

    const zoomedIn = zoomByFactorAtPoint(start, anchor, 2);
    expect(zoomedIn.zoom).toBe(2);
    expect(screenToWorld(anchor, zoomedIn).x).toBeCloseTo(anchorWorld.x, 6);
    expect(screenToWorld(anchor, zoomedIn).y).toBeCloseTo(anchorWorld.y, 6);

    expect(zoomStepAtPoint(start, anchor, "in").zoom).toBe(1.5);
    expect(zoomStepAtPoint(start, anchor, "out").zoom).toBe(0.75);
    expect(zoomByFactorAtPoint(start, anchor, -2)).toBe(start);
  });

  it("centers origin and resets viewport correctly", () => {
    expect(resetViewport()).toEqual(DEFAULT_VIEWPORT);
    expect(resetViewport({ width: 0, height: 0 })).toEqual(DEFAULT_VIEWPORT);

    const centered = resetViewport({ width: 1440, height: 900 });
    expect(centered).toEqual({ x: 720, y: 450, zoom: 1 });
    expect(worldToScreen({ x: 0, y: 0 }, centered)).toEqual({ x: 720, y: 450 });
    expect(centerOriginViewport({ width: 1280, height: 720 }, 2)).toEqual({
      x: 640,
      y: 360,
      zoom: 2,
    });
  });

  it("fits content bounds with padding, centering, and maxZoom cap", () => {
    const wide = fitBoundsInViewport(
      { x: -500, y: -100, width: 1000, height: 200 },
      { width: 1200, height: 800 },
      { padding: 100, maxZoom: 1 },
    );
    expect(wide.zoom).toBeCloseTo(1, 6);
    expect(worldToScreen({ x: 0, y: 0 }, wide)).toEqual({ x: 600, y: 400 });

    const oversized = fitBoundsInViewport(
      { x: 0, y: 0, width: 2000, height: 1000 },
      { width: 1200, height: 700 },
      { padding: 100, maxZoom: 1 },
    );
    // Available space is 1000x500 -> scaleX=0.5, scaleY=0.5
    expect(oversized.zoom).toBeCloseTo(0.5, 6);
    const centerScreen = worldToScreen({ x: 1000, y: 500 }, oversized);
    expect(centerScreen.x).toBeCloseTo(600, 6);
    expect(centerScreen.y).toBeCloseTo(350, 6);

    const degenerateContainer = fitBoundsInViewport(
      { x: 0, y: 0, width: 200, height: 200 },
      { width: 0, height: 0 },
    );
    expect(degenerateContainer).toEqual(DEFAULT_VIEWPORT);

    const pointBounds = fitBoundsInViewport(
      { x: 100, y: 200, width: 0, height: 0 },
      { width: 800, height: 600 },
      { maxZoom: 1 },
    );
    expect(pointBounds.zoom).toBe(1);
    expect(worldToScreen({ x: 100, y: 200 }, pointBounds)).toEqual({ x: 400, y: 300 });
  });

  it("compares and interpolates viewports cleanly", () => {
    const a: Viewport = { x: 0, y: 0, zoom: 1 };
    const b: Viewport = { x: 100, y: -200, zoom: 2 };

    expect(areViewportsEqual(a, { x: 1e-8, y: 0, zoom: 1 })).toBe(true);
    expect(areViewportsEqual(a, b)).toBe(false);
    expect(lerpViewport(a, b, 0)).toBe(a);
    expect(lerpViewport(a, b, 1)).toBe(b);
    expect(lerpViewport(a, b, 0.5)).toEqual({ x: 50, y: -100, zoom: 1.5 });
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(0.5)).toBeCloseTo(0.875, 6);
  });
});
