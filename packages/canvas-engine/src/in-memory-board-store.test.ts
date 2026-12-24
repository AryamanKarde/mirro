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
  start: { x: -100, y: -50 },
  end: { x: 50, y: 50 },
  strokeColor: "#64748b",
  strokeWidth: 2,
  arrowEnd: true,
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
});
