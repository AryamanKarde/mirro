import { describe, expect, it, vi } from "vitest";
import { createBoardHistory } from "./board-history.js";
import { createInMemoryBoardStore } from "./in-memory-board-store.js";
import {
  createConnector,
  createFrame,
  createRectangle,
  createStickyNote,
  createTextObject,
} from "./object-factory.js";
import {
  cloneObjectsForPaste,
  computeBringToFrontUpdates,
  computeLockUpdates,
  computeMoveUpdates,
} from "./object-interactions.js";
import { computeAlignUpdates, computeDistributeUpdates } from "./object-layout.js";
import type { ConnectorObject, StickyNoteObject } from "./types.js";

const ctx = {
  now: () => "2026-12-25T10:00:00.000Z",
  updatedBy: "history-test",
};

describe("BoardHistory", () => {
  it("undoes and redoes object creation, movement, resizing, text editing, styling, and deletion", () => {
    const baseStore = createInMemoryBoardStore({
      meta: { id: "b1", title: "Initial" },
    });
    const history = createBoardHistory(baseStore);
    const store = history.trackedStore;

    expect(history.getState()).toEqual({
      canUndo: false,
      canRedo: false,
      undoCount: 0,
      redoCount: 0,
      undoLabel: null,
      redoLabel: null,
    });

    // Create
    const note = createStickyNote({ id: "note-1", x: 10, y: 20, text: "Draft" }, ctx);
    history.transaction("Create note", () => store.addObject(note));
    expect(store.getObjects()).toHaveLength(1);
    expect(history.getState().canUndo).toBe(true);
    expect(history.getState().undoLabel).toBe("Create note");

    // Move
    history.transaction("Move note", () => {
      const updates = computeMoveUpdates(store.getObjects(), ["note-1"], { x: 40, y: 30 });
      store.updateObjects(updates);
    });
    expect(store.getObjectById("note-1")?.x).toBe(50);

    // Resize
    history.transaction("Resize note", () => {
      store.updateObject("note-1", { width: 280, height: 220 });
    });
    expect(store.getObjectById("note-1")?.width).toBe(280);

    // Text edit
    history.transaction("Edit text", () => {
      store.updateObject("note-1", { text: "Final text" });
    });
    expect((store.getObjectById("note-1") as StickyNoteObject).text).toBe("Final text");

    // Styling
    history.transaction("Change style", () => {
      store.updateObject("note-1", { backgroundColor: "#bfdbfe", fontWeight: "bold" });
    });
    expect((store.getObjectById("note-1") as StickyNoteObject).backgroundColor).toBe("#bfdbfe");

    // Delete
    history.transaction("Delete note", () => {
      store.deleteObject("note-1");
    });
    expect(store.getObjects()).toHaveLength(0);

    // Step backward through every operation
    expect(history.undo()).toBe("Delete note");
    expect((store.getObjectById("note-1") as StickyNoteObject).backgroundColor).toBe("#bfdbfe");

    expect(history.undo()).toBe("Change style");
    expect((store.getObjectById("note-1") as StickyNoteObject).backgroundColor).toBe("#fef08a");
    expect((store.getObjectById("note-1") as StickyNoteObject).fontWeight).toBeUndefined();

    expect(history.undo()).toBe("Edit text");
    expect((store.getObjectById("note-1") as StickyNoteObject).text).toBe("Draft");

    expect(history.undo()).toBe("Resize note");
    expect(store.getObjectById("note-1")?.width).toBe(200);

    expect(history.undo()).toBe("Move note");
    expect(store.getObjectById("note-1")?.x).toBe(10);

    expect(history.undo()).toBe("Create note");
    expect(store.getObjects()).toHaveLength(0);
    expect(history.getState().canUndo).toBe(false);
    expect(history.getState().canRedo).toBe(true);
    expect(history.getState().redoCount).toBe(6);

    // Redo forward to completion
    expect(history.redo()).toBe("Create note");
    expect(history.redo()).toBe("Move note");
    expect(history.redo()).toBe("Resize note");
    expect(history.redo()).toBe("Edit text");
    expect(history.redo()).toBe("Change style");
    expect((store.getObjectById("note-1") as StickyNoteObject).backgroundColor).toBe("#bfdbfe");
    expect(history.redo()).toBe("Delete note");
    expect(store.getObjects()).toHaveLength(0);
    expect(history.redo()).toBeNull();
  });

  it("undoes and redoes connector endpoint resizing accurately", () => {
    const connector = createConnector(
      { id: "conn-1", start: { x: 0, y: 0 }, end: { x: 100, y: 50 } },
      ctx,
    );
    const baseStore = createInMemoryBoardStore({ initialObjects: [connector] });
    const history = createBoardHistory(baseStore);

    history.transaction("Resize connector", () => {
      history.trackedStore.updateObject("conn-1", {
        start: { x: 20, y: 10 },
        end: { x: 180, y: 90 },
      });
    });

    expect((baseStore.getObjectById("conn-1") as ConnectorObject).end).toEqual({ x: 180, y: 90 });

    history.undo();
    expect((baseStore.getObjectById("conn-1") as ConnectorObject).start).toEqual({ x: 0, y: 0 });
    expect((baseStore.getObjectById("conn-1") as ConnectorObject).end).toEqual({ x: 100, y: 50 });

    history.redo();
    expect((baseStore.getObjectById("conn-1") as ConnectorObject).start).toEqual({ x: 20, y: 10 });
    expect((baseStore.getObjectById("conn-1") as ConnectorObject).end).toEqual({ x: 180, y: 90 });
  });

  it("undoes and redoes connector anchor attachment, reconnection, and detachment", () => {
    const r1 = createRectangle({ id: "r1", x: 0, y: 0, width: 100, height: 80 }, ctx);
    const r2 = createRectangle({ id: "r2", x: 200, y: 0, width: 100, height: 80 }, ctx);
    const conn = createConnector(
      {
        id: "conn-1",
        start: { x: 100, y: 40 },
        end: { x: 200, y: 40 },
        sourceId: "r1",
        startAnchor: { mode: "fixed", rx: 1, ry: 0.5, side: "right" },
      },
      ctx,
    );
    const baseStore = createInMemoryBoardStore({ initialObjects: [r1, r2, conn] });
    const history = createBoardHistory(baseStore);

    // Attach target endpoint with fixed anchor
    history.transaction("Reconnect connector", () => {
      history.trackedStore.updateObject("conn-1", {
        targetId: "r2",
        endAnchor: { mode: "fixed", rx: 0, ry: 0.5, side: "left" },
      });
    });

    expect((baseStore.getObjectById("conn-1") as ConnectorObject).targetId).toBe("r2");
    expect((baseStore.getObjectById("conn-1") as ConnectorObject).endAnchor).toEqual({
      mode: "fixed",
      rx: 0,
      ry: 0.5,
      side: "left",
    });

    // Change only anchor mode (same coords!) -> must still record undo entry
    history.transaction("Update anchor mode", () => {
      history.trackedStore.updateObject("conn-1", {
        endAnchor: { mode: "auto", rx: 0, ry: 0.5, side: "left" },
      });
    });
    expect(history.getState().undoCount).toBe(2);

    // Detach source endpoint
    history.transaction("Detach connector", () => {
      history.trackedStore.updateObject("conn-1", {
        sourceId: undefined,
        startAnchor: undefined,
      });
    });
    expect((baseStore.getObjectById("conn-1") as ConnectorObject).sourceId).toBeUndefined();
    expect((baseStore.getObjectById("conn-1") as ConnectorObject).startAnchor).toBeUndefined();

    history.undo();
    expect((baseStore.getObjectById("conn-1") as ConnectorObject).sourceId).toBe("r1");
    expect((baseStore.getObjectById("conn-1") as ConnectorObject).endAnchor?.mode).toBe("auto");

    history.undo();
    expect((baseStore.getObjectById("conn-1") as ConnectorObject).endAnchor?.mode).toBe("fixed");

    history.undo();
    expect((baseStore.getObjectById("conn-1") as ConnectorObject).targetId).toBeUndefined();
    expect((baseStore.getObjectById("conn-1") as ConnectorObject).endAnchor).toBeUndefined();
  });

  it("handles multi-object operations as single atomic history entries", () => {
    const r1 = createRectangle({ id: "r1", x: 0, y: 0, zIndex: 0 }, ctx);
    const r2 = createRectangle({ id: "r2", x: 100, y: 80, zIndex: 1 }, ctx);
    const r3 = createRectangle({ id: "r3", x: 400, y: 40, zIndex: 2 }, ctx);
    const baseStore = createInMemoryBoardStore({ initialObjects: [r1, r2, r3] });
    const history = createBoardHistory(baseStore);
    const store = history.trackedStore;

    // Align
    history.transaction("Align top", () => {
      store.updateObjects(computeAlignUpdates(store.getObjects(), ["r1", "r2", "r3"], "top"));
    });
    expect(store.getObjectById("r2")?.y).toBe(0);
    expect(store.getObjectById("r3")?.y).toBe(0);

    // Distribute
    history.transaction("Distribute horizontally", () => {
      store.updateObjects(
        computeDistributeUpdates(store.getObjects(), ["r1", "r2", "r3"], "horizontal"),
      );
    });
    const distR2X = store.getObjectById("r2")?.x;
    expect(distR2X).toBe(200);

    // Z-order
    history.transaction("Bring to front", () => {
      store.updateObjects(computeBringToFrontUpdates(store.getObjects(), ["r1"]));
    });
    expect(store.getObjectById("r1")?.zIndex).toBeGreaterThan(
      store.getObjectById("r3")?.zIndex ?? 0,
    );

    // Lock
    history.transaction("Lock objects", () => {
      store.updateObjects(computeLockUpdates(store.getObjects(), ["r1", "r2"], true));
    });
    expect(store.getObjectById("r1")?.locked).toBe(true);

    // Duplicate
    let clonedIds: string[] = [];
    history.transaction("Duplicate", () => {
      const cloned = cloneObjectsForPaste(
        [store.getObjectById("r1")!, store.getObjectById("r2")!],
        {
          existingObjects: store.getObjects(),
          now: ctx.now,
        },
      );
      clonedIds = cloned.map((c) => c.id);
      store.addObjects(cloned);
    });
    expect(store.getObjects()).toHaveLength(5);

    // Undo in reverse order
    history.undo();
    expect(store.getObjects()).toHaveLength(3);
    expect(store.getObjectById(clonedIds[0]!)).toBeUndefined();

    history.undo();
    expect(store.getObjectById("r1")?.locked).toBeUndefined();

    history.undo();
    expect(store.getObjectById("r1")?.zIndex).toBe(0);

    history.undo();
    expect(store.getObjectById("r2")?.x).toBe(100);

    history.undo();
    expect(store.getObjectById("r2")?.y).toBe(80);
    expect(store.getObjectById("r3")?.y).toBe(40);
  });

  it("supports undoing clear board, board rename, and mixed transactions atomically", () => {
    const frame = createFrame({ id: "f1", x: 0, y: 0, title: "Old Frame" }, ctx);
    const text = createTextObject({ id: "t1", x: 20, y: 20, text: "Hello" }, ctx);
    const baseStore = createInMemoryBoardStore({
      meta: { id: "b1", title: "Roadmap" },
      initialObjects: [frame, text],
    });
    const history = createBoardHistory(baseStore);
    const store = history.trackedStore;

    // Rename board
    store.updateBoardMeta({ title: "Q1 Roadmap" });
    expect(store.getBoardMeta().title).toBe("Q1 Roadmap");
    history.undo();
    expect(store.getBoardMeta().title).toBe("Roadmap");
    history.redo();
    expect(store.getBoardMeta().title).toBe("Q1 Roadmap");

    // Clear board
    store.clear();
    expect(store.getObjects()).toHaveLength(0);
    history.undo();
    expect(store.getObjects()).toHaveLength(2);

    // Mixed transaction (create + update + delete + rename) -> single undo notification
    const listener = vi.fn();
    baseStore.subscribe(listener);
    history.transaction("Import board", () => {
      store.deleteObject("t1");
      store.updateObject("f1", { title: "Imported Frame" });
      store.addObject(createStickyNote({ id: "n-imported", x: 50, y: 50, text: "New" }, ctx));
      store.updateBoardMeta({ title: "Imported Board" });
    });

    listener.mockClear();
    history.undo();
    // replaceObjects (1) + updateBoardMeta (1) = 2 atomic updates, not per-object calls
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.getBoardMeta().title).toBe("Q1 Roadmap");
    expect(store.getObjectById("t1")).toBeDefined();
    expect(store.getObjectById("n-imported")).toBeUndefined();
    expect((store.getObjectById("f1") as { title: string }).title).toBe("Old Frame");

    history.redo();
    expect(store.getBoardMeta().title).toBe("Imported Board");
    expect(store.getObjectById("t1")).toBeUndefined();
    expect(store.getObjectById("n-imported")).toBeDefined();
    expect((store.getObjectById("f1") as { title: string }).title).toBe("Imported Frame");
  });

  it("coalesces rapid edits within window and splits after window expires", () => {
    let clock = 1000;
    const frame = createFrame({ id: "f1", x: 0, y: 0, title: "A" }, ctx);
    const baseStore = createInMemoryBoardStore({ initialObjects: [frame] });
    const history = createBoardHistory(baseStore, {
      coalesceWindowMs: 500,
      now: () => clock,
    });
    const store = history.trackedStore;

    history.transaction(
      "Rename frame",
      () => store.updateObject("f1", { title: "Ab" }),
      { coalesceKey: "field:f1:title" },
    );
    clock = 1200;
    history.transaction(
      "Rename frame",
      () => store.updateObject("f1", { title: "Abc" }),
      { coalesceKey: "field:f1:title" },
    );
    clock = 1400;
    history.transaction(
      "Rename frame",
      () => store.updateObject("f1", { title: "Abcd" }),
      { coalesceKey: "field:f1:title" },
    );

    expect(history.getState().undoCount).toBe(1);

    // Advance past coalesce window
    clock = 2500;
    history.transaction(
      "Rename frame",
      () => store.updateObject("f1", { title: "Final" }),
      { coalesceKey: "field:f1:title" },
    );
    expect(history.getState().undoCount).toBe(2);

    history.undo();
    expect((store.getObjectById("f1") as { title: string }).title).toBe("Abcd");
    history.undo();
    expect((store.getObjectById("f1") as { title: string }).title).toBe("A");
  });

  it("drops coalesced entry when value reverts back to start within window", () => {
    const clock = 1000;
    const note = createStickyNote({ id: "n1", x: 0, y: 0, backgroundColor: "#fef08a" }, ctx);
    const baseStore = createInMemoryBoardStore({ initialObjects: [note] });
    const history = createBoardHistory(baseStore, {
      coalesceWindowMs: 500,
      now: () => clock,
    });

    history.transaction(
      "Change color",
      () => history.trackedStore.updateObject("n1", { backgroundColor: "#bfdbfe" }),
      { coalesceKey: "style:n1:backgroundColor" },
    );
    expect(history.getState().undoCount).toBe(1);

    history.transaction(
      "Change color",
      () => history.trackedStore.updateObject("n1", { backgroundColor: "#fef08a" }),
      { coalesceKey: "style:n1:backgroundColor" },
    );
    expect(history.getState().undoCount).toBe(0);
    expect(history.getState().canUndo).toBe(false);
  });

  it("ignores timestamp-only no-ops, clears redo on new mutation, enforces maxEntries, and supports runWithoutHistory", () => {
    const note = createStickyNote({ id: "n1", x: 0, y: 0, text: "Hi" }, ctx);
    const baseStore = createInMemoryBoardStore({ initialObjects: [note] });
    const history = createBoardHistory(baseStore, { maxEntries: 3 });
    const store = history.trackedStore;

    store.updateObject("n1", { x: 10 });
    history.undo();
    expect(history.getState().canRedo).toBe(true);

    // Timestamp-only update must not create an undo entry or clear redo
    store.updateObject("n1", { x: 0, updatedAt: "2026-12-25T15:00:00.000Z" });
    expect(history.getState().canUndo).toBe(false);
    expect(history.getState().canRedo).toBe(true);

    // New real mutation clears redo
    store.updateObject("n1", { x: 20 });
    expect(history.getState().canRedo).toBe(false);

    // Exceed maxEntries
    store.updateObject("n1", { x: 30 });
    store.updateObject("n1", { x: 40 });
    store.updateObject("n1", { x: 50 });
    expect(history.getState().undoCount).toBe(3);

    // runWithoutHistory does not record or clear redo
    history.undo();
    expect(history.getState().canRedo).toBe(true);
    history.runWithoutHistory(() => {
      store.updateObject("n1", { text: "Hydrated" });
    });
    expect(history.getState().undoCount).toBe(2);
    expect(history.getState().canRedo).toBe(true);
  });

  it("supports nested transactions and detached subscribe/getState for useSyncExternalStore", () => {
    const baseStore = createInMemoryBoardStore();
    const history = createBoardHistory(baseStore);
    const { getState, subscribe } = history;
    const listener = vi.fn();
    const unsubscribe = subscribe(listener);

    history.transaction("Outer", () => {
      history.trackedStore.addObject(createStickyNote({ id: "n1", x: 0, y: 0 }, ctx));
      history.transaction("Inner", () => {
        history.trackedStore.updateObject("n1", { text: "Nested" });
      });
    });

    expect(getState().undoCount).toBe(1);
    expect(getState().undoLabel).toBe("Outer");
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    history.undo();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
