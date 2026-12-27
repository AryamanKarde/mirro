import type { BoardObject, ConnectorObject, StickyNoteObject } from "@mirro/canvas-engine";
import { describe, expect, it } from "vitest";
import {
  applyTransientPreviews,
  resolveDragPointerMove,
  resolveDragPointerUp,
} from "./drag-gesture.js";
import type { DragPreviewState, ResizePreviewState, RotatePreviewState } from "./interaction-state.js";

const TS = "2026-12-25T00:00:00.000Z";

function makeNote(id: string, overrides?: Partial<StickyNoteObject>): StickyNoteObject {
  return {
    id,
    type: "sticky_note",
    x: 100,
    y: 100,
    width: 200,
    height: 160,
    zIndex: 0,
    text: id,
    backgroundColor: "#fef08a",
    textColor: "#1e293b",
    updatedAt: TS,
    updatedBy: "u1",
    ...overrides,
  };
}

function makeDrag(overrides?: Partial<DragPreviewState>): DragPreviewState {
  return {
    pointerId: 1,
    startWorld: { x: 120, y: 120 },
    startScreen: { x: 120, y: 120 },
    delta: { x: 0, y: 0 },
    objectIds: ["a"],
    hasMoved: false,
    isShiftClick: false,
    clickedId: "a",
    clickedLocked: false,
    ...overrides,
  };
}

describe("drag-gesture helpers", () => {
  it("ignores jitter below the drag threshold and resolves to click selection", () => {
    const start = makeDrag();
    const moved = resolveDragPointerMove(start, { x: 122, y: 121 }, { x: 122, y: 121 }, 3);
    expect(moved).toBeNull();

    expect(resolveDragPointerUp(start, ["a", "b"])).toEqual({
      kind: "select_single",
      nextSelectedIds: ["a"],
    });

    expect(resolveDragPointerUp(makeDrag({ isShiftClick: true }), ["a", "b"])).toEqual({
      kind: "toggle_select",
      nextSelectedIds: ["b"],
    });
  });

  it("tracks group drag past threshold, previews positions, and commits move on pointer up", () => {
    const a = makeNote("a", { x: 0, y: 0 });
    const b = makeNote("b", { x: 250, y: 50 });
    const locked = makeNote("locked", { x: 500, y: 500, locked: true });
    const objects: BoardObject[] = [a, b, locked];

    const start = makeDrag({
      objectIds: ["a", "b", "locked"],
      startWorld: { x: 10, y: 10 },
      startScreen: { x: 10, y: 10 },
    });

    const moved = resolveDragPointerMove(start, { x: 110, y: 70 }, { x: 60, y: 40 }, 3);
    expect(moved).not.toBeNull();
    expect(moved?.hasMoved).toBe(true);
    expect(moved?.delta).toEqual({ x: 50, y: 30 });

    const previewed = applyTransientPreviews(objects, moved, null);
    expect(previewed[0]).toMatchObject({ id: "a", x: 50, y: 30 });
    expect(previewed[1]).toMatchObject({ id: "b", x: 300, y: 80 });
    expect(previewed[2]).toMatchObject({ id: "locked", x: 500, y: 500 });

    expect(resolveDragPointerUp(moved!, ["a", "b", "locked"])).toEqual({
      kind: "move",
      objectIds: ["a", "b", "locked"],
      delta: { x: 50, y: 30 },
    });
  });

  it("blocks dragging when the clicked object is locked", () => {
    const lockedDrag = makeDrag({ clickedLocked: true, objectIds: [] });
    expect(resolveDragPointerMove(lockedDrag, { x: 200, y: 200 }, { x: 200, y: 200 }, 3)).toBeNull();
  });

  it("applies box and free-floating connector resize previews cleanly", () => {
    const note = makeNote("n1", { x: 10, y: 20, width: 100, height: 80 });
    const freeConn: ConnectorObject = {
      id: "c1",
      type: "connector",
      x: 0,
      y: 0,
      width: 100,
      height: 1,
      zIndex: -100,
      start: { x: 0, y: 0 },
      end: { x: 100, y: 0 },
      strokeColor: "#475569",
      strokeWidth: 2,
      lineStyle: "solid",
      startArrow: "none",
      endArrow: "arrow",
      updatedAt: TS,
      updatedBy: "u1",
    };

    const boxResize: ResizePreviewState = {
      kind: "box",
      pointerId: 1,
      objectId: "n1",
      handle: "se",
      startWorld: { x: 110, y: 100 },
      initialRect: { x: 10, y: 20, width: 100, height: 80 },
      currentRect: { x: 10, y: 20, width: 180, height: 120 },
      minSize: { width: 80, height: 60 },
    };

    const boxPreview = applyTransientPreviews([note, freeConn], null, boxResize);
    expect(boxPreview[0]).toMatchObject({ x: 10, y: 20, width: 180, height: 120 });
    expect(boxPreview[1]).toEqual(freeConn);

    const connResize: ResizePreviewState = {
      kind: "connector",
      pointerId: 1,
      objectId: "c1",
      handle: "end",
      startWorld: { x: 100, y: 0 },
      initialStart: { x: 0, y: 0 },
      initialEnd: { x: 100, y: 0 },
      currentStart: { x: 0, y: 0 },
      currentEnd: { x: 150, y: 50 },
    };

    const connPreview = applyTransientPreviews([note, freeConn], null, connResize);
    expect(connPreview[0]).toEqual(note);
    expect(connPreview[1]).toMatchObject({
      start: { x: 0, y: 0 },
      end: { x: 150, y: 50 },
      width: 150,
      height: 50,
    });
  });

  it("dynamically updates attached connectors during box drag and resize previews", () => {
    const a: BoardObject = {
      id: "a",
      type: "shape",
      shapeKind: "rectangle",
      x: 0,
      y: 0,
      width: 100,
      height: 80,
      zIndex: 0,
      fillColor: "#eef2ff",
      strokeColor: "#6366f1",
      strokeWidth: 2,
      updatedAt: TS,
      updatedBy: "u1",
    };
    const b: BoardObject = {
      ...a,
      id: "b",
      x: 200,
      y: 0,
    };
    const conn: ConnectorObject = {
      id: "c",
      type: "connector",
      x: 100,
      y: 40,
      width: 100,
      height: 1,
      zIndex: -100,
      start: { x: 100, y: 40 },
      end: { x: 200, y: 40 },
      sourceId: "a",
      targetId: "b",
      strokeColor: "#475569",
      strokeWidth: 2,
      lineStyle: "solid",
      startArrow: "none",
      endArrow: "arrow",
      updatedAt: TS,
      updatedBy: "u1",
    };

    const drag = makeDrag({ objectIds: ["b"], delta: { x: -200, y: 200 }, hasMoved: true });
    const dragged = applyTransientPreviews([a, b, conn], drag, null);
    const draggedConn = dragged[2] as ConnectorObject;
    expect(draggedConn.start).toEqual({ x: 50, y: 80 });
    expect(draggedConn.end).toEqual({ x: 50, y: 200 });

    const resize: ResizePreviewState = {
      kind: "box",
      pointerId: 1,
      objectId: "a",
      handle: "e",
      startWorld: { x: 100, y: 40 },
      initialRect: { x: 0, y: 0, width: 100, height: 80 },
      currentRect: { x: 0, y: 0, width: 140, height: 80 },
      minSize: { width: 40, height: 40 },
    };
    const resized = applyTransientPreviews([a, b, conn], null, resize);
    const resizedConn = resized[2] as ConnectorObject;
    expect(resizedConn.start).toEqual({ x: 140, y: 40 });
    expect(resizedConn.end).toEqual({ x: 200, y: 40 });
  });

  it("applies rotation preview and updates attached connector endpoints live", () => {
    const a = makeNote("a", { x: 0, y: 0, width: 100, height: 100, rotation: 0 });
    const b = makeNote("b", { x: 250, y: 0, width: 100, height: 100, rotation: 0 });
    const conn: ConnectorObject = {
      id: "c-rot",
      type: "connector",
      x: 100,
      y: 50,
      width: 150,
      height: 1,
      zIndex: -100,
      start: { x: 100, y: 50 },
      end: { x: 250, y: 50 },
      sourceId: "a",
      targetId: "b",
      strokeColor: "#475569",
      strokeWidth: 2,
      lineStyle: "solid",
      startArrow: "none",
      endArrow: "arrow",
      updatedAt: TS,
      updatedBy: "u1",
    };

    const rotate: RotatePreviewState = {
      pointerId: 1,
      objectId: "a",
      centerWorld: { x: 50, y: 50 },
      initialRotation: 0,
      startPointerAngleDeg: 0,
      currentRotation: 45,
    };

    const rotated = applyTransientPreviews([a, b, conn], null, null, rotate);
    expect((rotated[0] as StickyNoteObject).rotation).toBe(45);
    const rotatedConn = rotated[2] as ConnectorObject;
    // At 45deg, square half-diagonal reaches x = 50 + 50*sqrt(2) ~= 120.71
    expect(rotatedConn.start.x).toBeCloseTo(50 + 50 * Math.SQRT2, 1);
    expect(rotatedConn.start.y).toBeCloseTo(50, 1);
  });
});
