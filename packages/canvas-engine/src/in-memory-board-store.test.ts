import { describe, expect, it, vi } from "vitest";
import { createInMemoryBoardStore } from "./in-memory-board-store.js";
import type { ConnectorObject, StickyNoteObject } from "./types.js";

const timestamp = "2026-12-24T12:00:00.000Z";

const sampleNote: StickyNoteObject = {
  id: "note-1",
  type: "sticky_note",
  x: 100,
  y: 50,
  width: 200,
  height: 160,
  zIndex: 0,
  text: "Ship canvas foundation",
  backgroundColor: "#fef08a",
  textColor: "#1e293b",
  updatedAt: timestamp,
  updatedBy: "local-user",
};

const sampleConnector: ConnectorObject = {
  id: "conn-1",
  type: "connector",
  x: -100,
  y: -50,
  width: 150,
  height: 100,
  zIndex: -100,
  start: { x: -100, y: -50 },
  end: { x: 50, y: 50 },
  strokeColor: "#64748b",
  strokeWidth: 2,
  lineStyle: "solid",
  startArrow: "none",
  endArrow: "arrow",
  updatedAt: timestamp,
  updatedBy: "local-user",
};

describe("InMemoryBoardStore", () => {
  it("supports CRUD operations, content bounds, and subscriber notifications", () => {
    const store = createInMemoryBoardStore({ meta: { title: "Planning" } });
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    expect(store.getBoardMeta().title).toBe("Planning");
    expect(store.getObjects()).toEqual([]);
    expect(store.getContentBounds()).toBeNull();

    const initialSnapshot = store.getSnapshot();
    store.addObject(sampleNote);
    expect(store.getSnapshot()).not.toBe(initialSnapshot);
    expect(store.getSnapshot().version).toBe(1);
    expect(listener).toHaveBeenCalledTimes(1);

    const updated = store.updateObject("note-1", { text: "Updated note", x: 140 });
    expect(updated.id).toBe("note-1");
    expect(updated.type).toBe("sticky_note");
    expect((updated as StickyNoteObject).text).toBe("Updated note");
    expect(updated.x).toBe(140);
    expect(listener).toHaveBeenCalledTimes(2);

    store.addObject(sampleConnector);
    expect(store.getContentBounds()).toEqual({
      x: -100,
      y: -50,
      width: 440,
      height: 260,
    });

    unsubscribe();
    expect(store.deleteObject("note-1")).toBe(true);
    expect(store.deleteObject("missing")).toBe(false);
    expect(listener).toHaveBeenCalledTimes(3);

    store.clear();
    expect(store.getObjects()).toEqual([]);
    expect(store.getContentBounds()).toBeNull();
  });

  it("isolates internal state from external mutations", () => {
    const mutableConnector: ConnectorObject = {
      ...sampleConnector,
      start: { x: 0, y: 0 },
      end: { x: 100, y: 100 },
    };
    const store = createInMemoryBoardStore({ initialObjects: [mutableConnector] });
    mutableConnector.start.x = 9999;

    const stored = store.getObjectById("conn-1") as ConnectorObject;
    expect(stored.start.x).toBe(0);

    stored.end.y = -9999;
    expect((store.getObjectById("conn-1") as ConnectorObject).end.y).toBe(100);

    const movedConnector = store.updateObject("conn-1", {
      start: { x: 200, y: 10 },
      end: { x: 50, y: 10 },
    }) as ConnectorObject;
    expect(movedConnector.x).toBe(50);
    expect(movedConnector.y).toBe(10);
    expect(movedConnector.width).toBe(150);
    expect(movedConnector.height).toBe(1);
  });

  it("rejects duplicate IDs and missing update targets", () => {
    const store = createInMemoryBoardStore({ initialObjects: [sampleNote] });
    expect(() => store.addObject(sampleNote)).toThrow(/already exists/i);
    expect(() => store.updateObject("does-not-exist", { x: 0 })).toThrow(/not found/i);
    expect(() => store.replaceObjects([sampleNote, sampleNote])).toThrow(/duplicate/i);
  });

  it("keeps getSnapshot and subscribe safe when detached for useSyncExternalStore", () => {
    const store = createInMemoryBoardStore();
    const { subscribe, getSnapshot } = store;
    const listener = vi.fn();

    const initial = getSnapshot();
    expect(initial.objects).toEqual([]);

    const unsubscribe = subscribe(listener);
    store.addObject(sampleNote);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getSnapshot().objects).toHaveLength(1);

    unsubscribe();
    store.clear();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("supports atomic batch addObjects, updateObjects, and deleteObjects", () => {
    const note2: StickyNoteObject = {
      ...sampleNote,
      id: "note-2",
      x: 360,
      zIndex: 1,
    };
    const store = createInMemoryBoardStore();
    const listener = vi.fn();
    store.subscribe(listener);

    store.addObjects([sampleNote, note2, sampleConnector]);
    expect(store.getObjects()).toHaveLength(3);
    expect(listener).toHaveBeenCalledTimes(1);

    const updated = store.updateObjects([
      { id: "note-1", patch: { x: 120, locked: true } },
      { id: "note-2", patch: { x: 380 } },
    ]);
    expect(updated).toHaveLength(2);
    expect(store.getObjectById("note-1")?.x).toBe(120);
    expect(store.getObjectById("note-1")?.locked).toBe(true);
    expect(store.getObjectById("note-2")?.x).toBe(380);
    expect(listener).toHaveBeenCalledTimes(2);

    // Clearing locked via undefined removes the optional field cleanly
    store.updateObjects([{ id: "note-1", patch: { locked: undefined } }]);
    expect(store.getObjectById("note-1")?.locked).toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(3);

    // Atomic validation failure leaves existing state untouched
    expect(() =>
      store.updateObjects([
        { id: "note-1", patch: { x: 999 } },
        { id: "missing-id", patch: { x: 1 } },
      ]),
    ).toThrow(/not found/i);
    expect(store.getObjectById("note-1")?.x).toBe(120);
    expect(listener).toHaveBeenCalledTimes(3);

    expect(() => store.addObjects([{ ...sampleNote, id: "note-3" }, note2])).toThrow(
      /already exists/i,
    );
    expect(store.getObjectById("note-3")).toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(3);

    expect(store.deleteObjects(["note-1", "missing", "note-2"])).toBe(2);
    expect(store.getObjects()).toHaveLength(1);
    expect(listener).toHaveBeenCalledTimes(4);
  });
});
