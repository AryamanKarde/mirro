import { describe, expect, it } from "vitest";
import { computeBringToFrontUpdates, computeSendToBackUpdates } from "./object-interactions.js";
import { computeAlignUpdates, computeDistributeUpdates } from "./object-layout.js";
import type { BoardObject, StickyNoteObject } from "./types.js";

const ts = "2026-12-25T00:00:00.000Z";

function makeNote(id: string, x: number, y: number, width = 100, height = 80, zIndex = 0, locked = false): StickyNoteObject {
  return {
    id,
    type: "sticky_note",
    x,
    y,
    width,
    height,
    zIndex,
    locked,
    text: id,
    backgroundColor: "#fef08a",
    textColor: "#1e293b",
    updatedAt: ts,
    updatedBy: "test",
  };
}

describe("object-layout align and distribute", () => {
  it("aligns objects left, center, right, top, middle, and bottom", () => {
    const a = makeNote("a", 0, 10, 100, 60);
    const b = makeNote("b", 200, 50, 60, 100);
    const objects: BoardObject[] = [a, b];

    // Left: group x=0 -> b shifts from 200 to 0
    expect(computeAlignUpdates(objects, ["a", "b"], "left", ts)).toEqual([
      { id: "b", patch: { x: 0, y: 50, updatedAt: ts } },
    ]);

    // Right: group right=260 -> a shifts from 0 to 160
    expect(computeAlignUpdates(objects, ["a", "b"], "right", ts)).toEqual([
      { id: "a", patch: { x: 160, y: 10, updatedAt: ts } },
    ]);

    // Center X: group center=130 -> a center 50 (+80), b center 230 (-100)
    expect(computeAlignUpdates(objects, ["a", "b"], "center", ts)).toEqual([
      { id: "a", patch: { x: 80, y: 10, updatedAt: ts } },
      { id: "b", patch: { x: 100, y: 50, updatedAt: ts } },
    ]);

    // Top: group y=10 -> b shifts from 50 to 10
    expect(computeAlignUpdates(objects, ["a", "b"], "top", ts)).toEqual([
      { id: "b", patch: { x: 200, y: 10, updatedAt: ts } },
    ]);

    // Bottom: group bottom=150 -> a shifts from 10 to 90
    expect(computeAlignUpdates(objects, ["a", "b"], "bottom", ts)).toEqual([
      { id: "a", patch: { x: 0, y: 90, updatedAt: ts } },
    ]);

    // Middle Y: group center=80 -> a center 40 (+40), b center 100 (-20)
    expect(computeAlignUpdates(objects, ["a", "b"], "middle", ts)).toEqual([
      { id: "a", patch: { x: 0, y: 50, updatedAt: ts } },
      { id: "b", patch: { x: 200, y: 30, updatedAt: ts } },
    ]);
  });

  it("keeps locked objects stationary as alignment anchors and ignores single selection", () => {
    const locked = makeNote("locked", 50, 0, 100, 100, 0, true);
    const free = makeNote("free", 200, 0, 100, 100, 1, false);
    expect(computeAlignUpdates([locked], ["locked"], "left", ts)).toEqual([]);
    expect(computeAlignUpdates([locked, free], ["locked", "free"], "left", ts)).toEqual([
      { id: "free", patch: { x: 50, y: 0, updatedAt: ts } },
    ]);
  });

  it("distributes 3+ objects horizontally and vertically with equal gaps", () => {
    const a = makeNote("a", 0, 0, 100, 40);
    const b = makeNote("b", 120, 180, 100, 40);
    const c = makeNote("c", 400, 200, 100, 40);
    // Span X: 0..500 (500), total width: 300, gap: 100 -> b belongs at x=200
    expect(computeDistributeUpdates([a, b, c], ["a", "b", "c"], "horizontal", ts)).toEqual([
      { id: "b", patch: { x: 200, y: 180, updatedAt: ts } },
    ]);

    // Span Y: 0..240 (240), total height: 120, gap: 60 -> b belongs at y=100
    expect(computeDistributeUpdates([a, b, c], ["a", "b", "c"], "vertical", ts)).toEqual([
      { id: "b", patch: { x: 120, y: 100, updatedAt: ts } },
    ]);

    // Fewer than 3 objects is a no-op
    expect(computeDistributeUpdates([a, b], ["a", "b"], "horizontal", ts)).toEqual([]);
  });

  it("falls back to equal center spacing when objects overlap", () => {
    const a = makeNote("a", 0, 0, 100, 40);
    const b = makeNote("b", 10, 0, 100, 40);
    const c = makeNote("c", 60, 0, 100, 40);
    // Centers: a=50, b=60, c=110 -> target b center = 80 -> x=30
    expect(computeDistributeUpdates([a, b, c], ["a", "b", "c"], "horizontal", ts)).toEqual([
      { id: "b", patch: { x: 30, y: 0, updatedAt: ts } },
    ]);
  });

  it("moves selected objects to front or back within their layer band", () => {
    const a = makeNote("a", 0, 0, 100, 100, 0);
    const b = makeNote("b", 0, 0, 100, 100, 1);
    const c = makeNote("c", 0, 0, 100, 100, 2);

    expect(computeBringToFrontUpdates([a, b, c], ["a"], ts)).toEqual([
      { id: "b", patch: { zIndex: 0, updatedAt: ts } },
      { id: "c", patch: { zIndex: 1, updatedAt: ts } },
      { id: "a", patch: { zIndex: 2, updatedAt: ts } },
    ]);

    expect(computeSendToBackUpdates([a, b, c], ["c"], ts)).toEqual([
      { id: "c", patch: { zIndex: 0, updatedAt: ts } },
      { id: "a", patch: { zIndex: 1, updatedAt: ts } },
      { id: "b", patch: { zIndex: 2, updatedAt: ts } },
    ]);
  });
});
