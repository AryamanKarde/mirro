import { describe, expect, it } from "vitest";
import { screenToWorld, worldToScreen } from "./index.js";

describe("@mirro/canvas-engine", () => {
  it("converts coordinates cleanly between screen and world space", () => {
    const viewport = { x: 100, y: 50, zoom: 2 };
    const worldPoint = screenToWorld({ x: 300, y: 150 }, viewport);
    expect(worldPoint).toEqual({ x: 100, y: 50 });
    expect(worldToScreen(worldPoint, viewport)).toEqual({ x: 300, y: 150 });
  });
});
