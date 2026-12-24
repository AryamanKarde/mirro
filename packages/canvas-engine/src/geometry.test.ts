import { describe, expect, it } from "vitest";
import {
  clamp,
  expandRect,
  getRectBounds,
  getRectCenter,
  isFinitePoint,
  isPointInRect,
  rectsIntersect,
} from "./geometry.js";

describe("geometry utilities", () => {
  it("clamps numbers to inclusive bounds", () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-3, 0, 10)).toBe(0);
    expect(clamp(42, 0, 10)).toBe(10);
    expect(() => clamp(1, 5, 2)).toThrow(RangeError);
  });

  it("checks finite points accurately", () => {
    expect(isFinitePoint({ x: 0, y: -12.5 })).toBe(true);
    expect(isFinitePoint({ x: Number.NaN, y: 0 })).toBe(false);
    expect(isFinitePoint({ x: 0, y: Infinity })).toBe(false);
  });

  it("computes bounding boxes for multiple rectangles including negative coordinates", () => {
    expect(getRectBounds([])).toBeNull();
    expect(
      getRectBounds([
        { x: -120, y: -40, width: 100, height: 80 },
        { x: 50, y: 10, width: 200, height: 140 },
      ]),
    ).toEqual({
      x: -120,
      y: -40,
      width: 370,
      height: 190,
    });
  });

  it("expands rectangles and calculates centers", () => {
    const rect = { x: 10, y: 20, width: 100, height: 60 };
    expect(expandRect(rect, 15)).toEqual({ x: -5, y: 5, width: 130, height: 90 });
    expect(getRectCenter(rect)).toEqual({ x: 60, y: 50 });
  });

  it("detects rectangle intersections and point containment", () => {
    const a = { x: 0, y: 0, width: 100, height: 100 };
    const b = { x: 50, y: 50, width: 100, height: 100 };
    const c = { x: 101, y: 0, width: 50, height: 50 };

    expect(rectsIntersect(a, b)).toBe(true);
    expect(rectsIntersect(a, c)).toBe(false);
    expect(isPointInRect({ x: 100, y: 100 }, a)).toBe(true);
    expect(isPointInRect({ x: 101, y: 50 }, a)).toBe(false);
  });
});
