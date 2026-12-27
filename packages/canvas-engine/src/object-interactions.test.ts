import { describe, expect, it } from "vitest";
import {
  cloneObjectsForPaste,
  computeBringForwardUpdates,
  computeLockUpdates,
  computeMoveUpdates,
  computeResizeObjectUpdates,
  computeResizedConnectorEndpoints,
  computeResizedRect,
  computeSendBackwardUpdates,
  filterExistingIds,
  getDeletableObjectIds,
  getMinObjectSize,
  getObjectsInRect,
  getSelectionBounds,
  getSelectionLockState,
  resolveMarqueeSelection,
  toggleSelectionId,
} from "./object-interactions.js";
import type {
  BoardObject,
  ConnectorObject,
  FrameObject,
  ShapeObject,
  StickyNoteObject,
} from "./types.js";

const TS = "2026-12-25T00:00:00.000Z";
const NOW = "2026-12-25T00:10:00.000Z";

function makeNote(id: string, overrides?: Partial<StickyNoteObject>): StickyNoteObject {
  return {
    id,
    type: "sticky_note",
    x: 0,
    y: 0,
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

function makeShape(id: string, overrides?: Partial<ShapeObject>): ShapeObject {
  return {
    id,
    type: "shape",
    shapeKind: "rectangle",
    x: 0,
    y: 0,
    width: 160,
    height: 100,
    zIndex: 1,
    fillColor: "#eef2ff",
    strokeColor: "#6366f1",
    strokeWidth: 2,
    updatedAt: TS,
    updatedBy: "u1",
    ...overrides,
  };
}

function makeFrame(id: string, overrides?: Partial<FrameObject>): FrameObject {
  return {
    id,
    type: "frame",
    title: id,
    x: -50,
    y: -50,
    width: 500,
    height: 400,
    zIndex: -1000,
    backgroundColor: "rgba(255,255,255,0.7)",
    borderColor: "#cbd5e1",
    updatedAt: TS,
    updatedBy: "u1",
    ...overrides,
  };
}

function makeConnector(id: string, overrides?: Partial<ConnectorObject>): ConnectorObject {
  const start = overrides?.start ?? { x: 10, y: 20 };
  const end = overrides?.end ?? { x: 110, y: 20 };
  return {
    id,
    type: "connector",
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.max(1, Math.abs(end.x - start.x)),
    height: Math.max(1, Math.abs(end.y - start.y)),
    zIndex: -100,
    start,
    end,
    strokeColor: "#475569",
    strokeWidth: 2,
    lineStyle: "solid",
    startArrow: "none",
    endArrow: "arrow",
    updatedAt: TS,
    updatedBy: "u1",
    ...overrides,
  };
}

describe("object selection helpers", () => {
  const a = makeNote("a", { x: 0, y: 0, width: 100, height: 100 });
  const b = makeNote("b", { x: 150, y: 50, width: 100, height: 100 });
  const c = makeNote("c", { x: 500, y: 500, width: 100, height: 100 });
  const objects: BoardObject[] = [a, b, c];

  it("finds objects intersecting a marquee rectangle", () => {
    const hits = getObjectsInRect({ x: 80, y: 40, width: 100, height: 30 }, objects);
    expect(hits.map((obj) => obj.id)).toEqual(["a", "b"]);
  });

  it("toggles selection IDs immutably", () => {
    const first = toggleSelectionId([], "a");
    expect(first).toEqual(["a"]);
    const second = toggleSelectionId(first, "b");
    expect(second).toEqual(["a", "b"]);
    const third = toggleSelectionId(second, "a");
    expect(third).toEqual(["b"]);
    expect(first).toEqual(["a"]);
  });

  it("resolves replace and additive marquee selection modes", () => {
    expect(resolveMarqueeSelection(["a"], ["b", "c", "b"], "replace")).toEqual(["b", "c"]);
    expect(resolveMarqueeSelection(["a", "b"], ["b", "c"], "add")).toEqual(["a", "b", "c"]);
  });

  it("computes selection bounding box and prunes stale IDs", () => {
    expect(getSelectionBounds([], objects)).toBeNull();
    expect(getSelectionBounds(["a", "b"], objects)).toEqual({
      x: 0,
      y: 0,
      width: 250,
      height: 150,
    });
    expect(filterExistingIds(["c", "ghost", "a"], objects)).toEqual(["c", "a"]);
  });
});

describe("object movement helpers", () => {
  it("moves multiple objects while preserving relative positions and skipping locked items", () => {
    const a = makeNote("a", { x: 10, y: 20 });
    const b = makeNote("b", { x: 260, y: 95 });
    const locked = makeNote("locked", { x: 500, y: 500, locked: true });
    const freeConn = makeConnector("conn-free", {
      start: { x: 0, y: 10 },
      end: { x: 100, y: 60 },
    });

    const updates = computeMoveUpdates(
      [a, b, locked, freeConn],
      ["a", "b", "locked", "conn-free"],
      { x: 40, y: -15 },
      NOW,
    );

    expect(updates).toHaveLength(3);
    expect(updates.find((u) => u.id === "locked")).toBeUndefined();

    const aUpdate = updates.find((u) => u.id === "a")?.patch;
    const bUpdate = updates.find((u) => u.id === "b")?.patch;
    expect(aUpdate).toMatchObject({ x: 50, y: 5, updatedAt: NOW });
    expect(bUpdate).toMatchObject({ x: 300, y: 80, updatedAt: NOW });
    // Relative offset preserved exactly
    expect((bUpdate!.x as number) - (aUpdate!.x as number)).toBe(b.x - a.x);
    expect((bUpdate!.y as number) - (aUpdate!.y as number)).toBe(b.y - a.y);

    const connUpdate = updates.find((u) => u.id === "conn-free")?.patch as Partial<ConnectorObject>;
    expect(connUpdate.start).toEqual({ x: 40, y: -5 });
    expect(connUpdate.end).toEqual({ x: 140, y: 45 });
  });

  it("keeps anchored connectors in sync without double-translating", () => {
    const source = makeShape("s1", { x: 0, y: 0, width: 100, height: 60 });
    const target = makeShape("s2", { x: 200, y: 0, width: 100, height: 60 });
    const anchored = makeConnector("c1", {
      sourceId: "s1",
      targetId: "s2",
      start: { x: 100, y: 30 },
      end: { x: 200, y: 30 },
    });

    const updates = computeMoveUpdates(
      [source, target, anchored],
      ["s1", "s2", "c1"],
      { x: 50, y: 25 },
      NOW,
    );
    const connUpdate = updates.find((u) => u.id === "c1")?.patch as Partial<ConnectorObject>;
    expect(connUpdate.start).toEqual({ x: 150, y: 55 });
    expect(connUpdate.end).toEqual({ x: 250, y: 55 });

    // Moving source directly below target dynamically switches attachment to top/bottom faces
    const belowUpdates = computeMoveUpdates(
      [source, target, anchored],
      ["s1"],
      { x: 200, y: 160 },
      NOW,
    );
    const reoriented = belowUpdates.find((u) => u.id === "c1")?.patch as Partial<ConnectorObject>;
    expect(reoriented.start).toEqual({ x: 250, y: 160 }); // top of moved source
    expect(reoriented.end).toEqual({ x: 250, y: 60 }); // bottom of stationary target
  });

  it("updates attached connectors when resizing a connected shape", () => {
    const circle = makeShape("circle", {
      shapeKind: "ellipse",
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    });
    const box = makeShape("box", { x: 250, y: 0, width: 100, height: 100 });
    const conn = makeConnector("c1", {
      sourceId: "circle",
      targetId: "box",
      start: { x: 100, y: 50 },
      end: { x: 250, y: 50 },
    });

    const updates = computeResizeObjectUpdates(
      [circle, box, conn],
      "circle",
      { x: 0, y: 0, width: 160, height: 100 },
      NOW,
    );
    const connUpdate = updates.find((u) => u.id === "c1")?.patch as Partial<ConnectorObject>;
    expect(connUpdate.start).toEqual({ x: 160, y: 50 });
    expect(connUpdate.end).toEqual({ x: 250, y: 50 });
  });

  it("returns no updates for zero delta or empty selection", () => {
    const a = makeNote("a");
    expect(computeMoveUpdates([a], [], { x: 10, y: 10 }, NOW)).toEqual([]);
    expect(computeMoveUpdates([a], ["a"], { x: 0, y: 0 }, NOW)).toEqual([]);
  });
});

describe("object resize helpers", () => {
  const initial = { x: 100, y: 100, width: 200, height: 150 };
  const minSticky = getMinObjectSize("sticky_note"); // 80 x 60

  it("resizes from all corners and edges while clamping minimum dimensions against opposite edge", () => {
    expect(computeResizedRect(initial, "se", { x: 50, y: 30 }, minSticky)).toEqual({
      x: 100,
      y: 100,
      width: 250,
      height: 180,
    });

    // Shrink past minimum from SE keeps top-left anchored
    expect(computeResizedRect(initial, "se", { x: -500, y: -500 }, minSticky)).toEqual({
      x: 100,
      y: 100,
      width: 80,
      height: 60,
    });

    // Shrink past minimum from NW keeps bottom-right (300, 250) anchored
    expect(computeResizedRect(initial, "nw", { x: 500, y: 500 }, minSticky)).toEqual({
      x: 220,
      y: 190,
      width: 80,
      height: 60,
    });

    // Drag N edge upward expands height and keeps bottom (250) anchored
    expect(computeResizedRect(initial, "n", { x: 99, y: -40 }, minSticky)).toEqual({
      x: 100,
      y: 60,
      width: 200,
      height: 190,
    });

    // Drag E edge outward leaves vertical bounds unchanged
    expect(computeResizedRect(initial, "e", { x: 60, y: 99 }, minSticky)).toEqual({
      x: 100,
      y: 100,
      width: 260,
      height: 150,
    });

    // Drag W edge past right edge clamps at 300 - 80 = 220
    expect(computeResizedRect(initial, "w", { x: 400, y: 0 }, minSticky)).toEqual({
      x: 220,
      y: 100,
      width: 80,
      height: 150,
    });

    // NE and SW diagonal checks
    expect(computeResizedRect(initial, "ne", { x: 20, y: -10 }, minSticky)).toEqual({
      x: 100,
      y: 90,
      width: 220,
      height: 160,
    });
    expect(computeResizedRect(initial, "sw", { x: -30, y: 40 }, minSticky)).toEqual({
      x: 70,
      y: 100,
      width: 230,
      height: 190,
    });
  });

  it("resizes connector endpoints while respecting minimum length", () => {
    const moved = computeResizedConnectorEndpoints(
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      "end",
      { x: -99, y: 0 },
      10,
    );
    expect(moved.start).toEqual({ x: 0, y: 0 });
    expect(moved.end).toEqual({ x: 10, y: 0 });

    const movedStart = computeResizedConnectorEndpoints(
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      "start",
      { x: 20, y: 30 },
      8,
    );
    expect(movedStart).toEqual({ start: { x: 20, y: 30 }, end: { x: 100, y: 0 } });
  });
});

describe("cloneObjectsForPaste (duplicate / copy-paste)", () => {
  it("generates independent IDs, offsets positions, unlocks copies, and remaps internal references", () => {
    let seq = 0;
    const idGenerator = () => `copy-${++seq}`;

    const frame = makeFrame("frame-1", { locked: true, zIndex: -1000 });
    const s1 = makeShape("s1", { parentId: "frame-1", x: 0, y: 0, zIndex: 2, locked: true });
    const s2 = makeShape("s2", { parentId: "frame-1", x: 220, y: 0, zIndex: 5 });
    const conn = makeConnector("c1", {
      parentId: "frame-1",
      sourceId: "s1",
      targetId: "s2",
      start: { x: 160, y: 50 },
      end: { x: 220, y: 50 },
      zIndex: -90,
    });

    const board = [frame, s1, s2, conn];
    const cloned = cloneObjectsForPaste(board, {
      offset: { x: 24, y: 32 },
      idGenerator,
      now: () => NOW,
      updatedBy: "u2",
      existingObjects: board,
    });

    expect(cloned).toHaveLength(4);
    const originalIds = new Set(board.map((o) => o.id));
    for (const item of cloned) {
      expect(originalIds.has(item.id)).toBe(false);
      expect(item.locked).toBe(false);
      expect(item.updatedAt).toBe(NOW);
      expect(item.updatedBy).toBe("u2");
    }

    const clonedFrame = cloned.find((o) => o.type === "frame")!;
    const clonedShapes = cloned.filter((o) => o.type === "shape") as ShapeObject[];
    const clonedConn = cloned.find((o) => o.type === "connector") as ConnectorObject;

    expect(clonedFrame.x).toBe(frame.x + 24);
    expect(clonedFrame.y).toBe(frame.y + 32);
    expect(clonedShapes[0]!.parentId).toBe(clonedFrame.id);
    expect(clonedShapes[1]!.parentId).toBe(clonedFrame.id);
    expect(clonedShapes[0]!.zIndex).toBeLessThan(clonedShapes[1]!.zIndex);
    expect(clonedShapes[0]!.zIndex).toBeGreaterThan(s2.zIndex);

    expect(clonedConn.parentId).toBe(clonedFrame.id);
    expect(clonedConn.sourceId).toBe(clonedShapes[0]!.id);
    expect(clonedConn.targetId).toBe(clonedShapes[1]!.id);
    expect(clonedConn.start).toEqual({ x: 184, y: 82 });
    expect(clonedConn.end).toEqual({ x: 244, y: 82 });
  });

  it("clears dangling connector anchors when duplicating a connector alone", () => {
    const s1 = makeShape("s1");
    const s2 = makeShape("s2", { x: 220 });
    const conn = makeConnector("c1", {
      sourceId: "s1",
      targetId: "s2",
      start: { x: 160, y: 50 },
      end: { x: 220, y: 50 },
    });

    const [copy] = cloneObjectsForPaste([conn], {
      offset: { x: 24, y: 24 },
      idGenerator: () => "c1-copy",
      existingObjects: [s1, s2, conn],
    }) as [ConnectorObject];

    expect(copy.id).toBe("c1-copy");
    expect(copy.sourceId).toBeUndefined();
    expect(copy.targetId).toBeUndefined();
    expect(copy.start).toEqual({ x: 184, y: 74 });
    expect(copy.end).toEqual({ x: 244, y: 74 });
  });
});

describe("z-ordering and lock helpers", () => {
  it("reorders selected objects within their layer band and preserves relative order", () => {
    const n1 = makeNote("n1", { zIndex: 0 });
    const n2 = makeNote("n2", { zIndex: 1 });
    const n3 = makeNote("n3", { zIndex: 2 });
    const frame = makeFrame("f1", { zIndex: -1000 });
    const objects = [frame, n1, n2, n3];

    const forwardUpdates = computeBringForwardUpdates(objects, ["n1"], NOW);
    expect(forwardUpdates.find((u) => u.id === "n1")?.patch.zIndex).toBe(1);
    expect(forwardUpdates.find((u) => u.id === "n2")?.patch.zIndex).toBe(0);
    expect(forwardUpdates.find((u) => u.id === "f1")).toBeUndefined();

    // Bringing top object forward is a no-op
    expect(computeBringForwardUpdates(objects, ["n3"], NOW)).toEqual([]);

    // Sending n2 and n3 backward moves the pair behind n1 while preserving n2 < n3
    const backUpdates = computeSendBackwardUpdates(objects, ["n2", "n3"], NOW);
    const zById = new Map(objects.map((o) => [o.id, o.zIndex]));
    for (const u of backUpdates) {
      if (typeof u.patch.zIndex === "number") {
        zById.set(u.id, u.patch.zIndex);
      }
    }
    expect(zById.get("n2")!).toBeLessThan(zById.get("n3")!);
    expect(zById.get("n3")!).toBeLessThan(zById.get("n1")!);
  });

  it("handles lock state queries, lock updates, and deletable filtering", () => {
    const a = makeNote("a", { locked: false });
    const b = makeNote("b", { locked: true });
    const objects = [a, b];

    expect(getSelectionLockState(objects, ["a"])).toBe("none");
    expect(getSelectionLockState(objects, ["b"])).toBe("all");
    expect(getSelectionLockState(objects, ["a", "b"])).toBe("partial");

    expect(getDeletableObjectIds(objects, ["a", "b"])).toEqual(["a"]);
    expect(computeLockUpdates(objects, ["a", "b"], true, NOW)).toEqual([
      { id: "a", patch: { locked: true, updatedAt: NOW } },
    ]);
    expect(computeLockUpdates(objects, ["a", "b"], false, NOW)).toEqual([
      { id: "b", patch: { locked: false, updatedAt: NOW } },
    ]);
  });
});
