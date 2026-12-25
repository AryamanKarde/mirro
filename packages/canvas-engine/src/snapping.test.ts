import { describe, expect, it } from "vitest";
import {
  collectSnapCandidates,
  computeSnapForMove,
  computeSnapForResize,
  getSnapThresholdWorld,
} from "./snapping.js";
import type { BoardObject } from "./types.js";

describe("snapping and alignment guides", () => {
  it("scales snap threshold inversely with zoom", () => {
    expect(getSnapThresholdWorld(1, 6)).toBe(6);
    expect(getSnapThresholdWorld(2, 6)).toBe(3);
    expect(getSnapThresholdWorld(0.5, 6)).toBe(12);
    expect(getSnapThresholdWorld(0, 6)).toBe(6);
  });

  it("collects non-connector candidates excluding specified IDs", () => {
    const ts = "2026-12-25T00:00:00.000Z";
    const objects: BoardObject[] = [
      {
        id: "n1",
        type: "sticky_note",
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        zIndex: 0,
        text: "",
        backgroundColor: "#fef08a",
        textColor: "#1e293b",
        updatedAt: ts,
        updatedBy: "t",
      },
      {
        id: "n2",
        type: "sticky_note",
        x: 200,
        y: 0,
        width: 100,
        height: 100,
        zIndex: 1,
        text: "",
        backgroundColor: "#bfdbfe",
        textColor: "#1e293b",
        updatedAt: ts,
        updatedBy: "t",
      },
      {
        id: "c1",
        type: "connector",
        x: 100,
        y: 50,
        width: 100,
        height: 1,
        zIndex: -100,
        start: { x: 100, y: 50 },
        end: { x: 200, y: 50 },
        strokeColor: "#475569",
        strokeWidth: 2,
        lineStyle: "solid",
        startArrow: "none",
        endArrow: "arrow",
        updatedAt: ts,
        updatedBy: "t",
      },
    ];

    const candidates = collectSnapCandidates(objects, new Set(["n1"]));
    expect(candidates).toEqual([{ x: 200, y: 0, width: 100, height: 100 }]);
  });

  it("snaps move left/top edges and centers within threshold and emits guides", () => {
    const candidates = [{ x: 100, y: 50, width: 120, height: 80 }];

    // Left edge close to 100 (diff = -3), top close to 50 (diff = +2)
    const edgeResult = computeSnapForMove(
      { x: 103, y: 48, width: 100, height: 80 },
      candidates,
      6,
    );
    expect(edgeResult.deltaAdjustment).toEqual({ x: -3, y: 2 });
    expect(edgeResult.guides).toHaveLength(2);
    expect(edgeResult.guides[0]).toMatchObject({ axis: "vertical", position: 100 });
    expect(edgeResult.guides[1]).toMatchObject({ axis: "horizontal", position: 50 });

    // Outside threshold -> no snap
    const farResult = computeSnapForMove(
      { x: 500, y: 500, width: 100, height: 80 },
      candidates,
      6,
    );
    expect(farResult.deltaAdjustment).toEqual({ x: 0, y: 0 });
    expect(farResult.guides).toHaveLength(0);
  });

  it("snaps only active resize edges while honoring minimum dimensions", () => {
    const candidates = [{ x: 240, y: 180, width: 100, height: 80 }];

    // Dragging east handle: right edge is 237 -> snaps to 240
    const res = computeSnapForResize(
      { x: 100, y: 100, width: 137, height: 77 },
      "se",
      candidates,
      6,
      { width: 40, height: 40 },
    );
    expect(res.rect).toEqual({ x: 100, y: 100, width: 140, height: 80 });
    expect(res.guides).toHaveLength(2);

    // Dragging west handle does not snap east edge
    const westRes = computeSnapForResize(
      { x: 100, y: 100, width: 137, height: 80 },
      "w",
      candidates,
      6,
      { width: 40, height: 40 },
    );
    expect(westRes.rect).toEqual({ x: 100, y: 100, width: 137, height: 80 });
    expect(westRes.guides).toHaveLength(0);
  });
});
