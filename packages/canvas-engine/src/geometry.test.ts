import { describe, expect, it } from "vitest";
import { createDefaultViewport, isPointInRect } from "./index.js";

describe("@mirro/canvas-engine", () => {
  it("creates a default viewport", () => {
    expect(createDefaultViewport()).toEqual({ x: 0, y: 0, zoom: 1 });
  });

  it("checks whether a point lies inside a rectangle", () => {
    const rect = { x: 10, y: 20, width: 100, height: 50 };
    expect(isPointInRect({ x: 50, y: 40 }, rect)).toBe(true);
    expect(isPointInRect({ x: 150, y: 40 }, rect)).toBe(false);
  });
});
