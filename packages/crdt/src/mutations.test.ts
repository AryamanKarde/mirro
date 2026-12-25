import type { ConnectorObject, FrameObject, StickyNoteObject } from "@mirro/shared";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  BOARD_DOC_KEYS,
  TRANSACTION_ORIGINS,
  createBoardDoc,
  createObject,
  createYjsBoardHistory,
  createYjsBoardStore,
  deleteObject,
  getBoardObjectFromDoc,
  getBoardObjectsMap,
  inspectUpdateObjectDiff,
  isYMapEntry,
  listBoardObjectsFromDoc,
  moveObjects,
  reorderObjects,
  resizeObjects,
  updateObject,
  updateObjectStyle,
} from "./index.js";

function makeSticky(id: string, text: string, x = 0, y = 0, zIndex = 0): StickyNoteObject {
  return {
    id,
    type: "sticky_note",
    x,
    y,
    width: 180,
    height: 140,
    zIndex,
    text,
    backgroundColor: "#fef08a",
    textColor: "#1e293b",
    updatedAt: "2026-12-25T00:00:00.000Z",
    updatedBy: "user-1",
  };
}

function makeConnector(id: string, x = 0, y = 0): ConnectorObject {
  return {
    id,
    type: "connector",
    x,
    y,
    width: 100,
    height: 50,
    zIndex: -100,
    start: { x, y },
    end: { x: x + 100, y: y + 50 },
    strokeColor: "#475569",
    strokeWidth: 2,
    lineStyle: "solid",
    startArrow: "none",
    endArrow: "arrow",
    routeType: "straight",
    updatedAt: "2026-12-25T00:00:00.000Z",
    updatedBy: "user-1",
  };
}

function makeFrame(id: string, title: string): FrameObject {
  return {
    id,
    type: "frame",
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    zIndex: -1000,
    title,
    backgroundColor: "#ffffff",
    borderColor: "#cbd5e1",
    updatedAt: "2026-12-25T00:00:00.000Z",
    updatedBy: "user-1",
  };
}

describe("@mirro/crdt mutation layer", () => {
  it("supports createObject, updateObject, moveObjects, resizeObjects, updateObjectStyle, reorderObjects, deleteObject", () => {
    const doc = createBoardDoc();
    createObject(doc, makeSticky("s1", "Hello", 10, 20, 1), TRANSACTION_ORIGINS.LOCAL_USER);
    createObject(doc, makeConnector("c1", 0, 0), TRANSACTION_ORIGINS.LOCAL_USER);

    // Stored as nested Y.Map with Y.Text field for collaborative editing
    const raw = getBoardObjectsMap(doc).get("s1");
    expect(isYMapEntry(raw)).toBe(true);
    expect((raw as Y.Map<unknown>).get("text")).toBeInstanceOf(Y.Text);

    // Duplicate create throws
    expect(() =>
      createObject(doc, makeSticky("s1", "Dup"), TRANSACTION_ORIGINS.LOCAL_USER),
    ).toThrow(/already exists/);

    // updateObject
    const updated = updateObject(doc, "s1", { text: "Hello World" }, TRANSACTION_ORIGINS.LOCAL_USER);
    expect(updated?.object).toMatchObject({ id: "s1", text: "Hello World" });

    // moveObjects by delta shifts connectors too
    moveObjects(doc, { ids: ["s1", "c1"], delta: { x: 15, y: -5 } }, TRANSACTION_ORIGINS.LOCAL_USER);
    expect(getBoardObjectFromDoc(doc, "s1")).toMatchObject({ x: 25, y: 15 });
    expect(getBoardObjectFromDoc(doc, "c1")).toMatchObject({
      x: 15,
      y: -5,
      start: { x: 15, y: -5 },
      end: { x: 115, y: 45 },
    });

    // moveObjects absolute
    moveObjects(doc, [{ id: "s1", x: 100, y: 200 }], TRANSACTION_ORIGINS.LOCAL_USER);
    expect(getBoardObjectFromDoc(doc, "s1")).toMatchObject({ x: 100, y: 200 });

    // resizeObjects
    resizeObjects(
      doc,
      [{ id: "s1", x: 100, y: 200, width: 260, height: 180 }],
      TRANSACTION_ORIGINS.LOCAL_USER,
    );
    expect(getBoardObjectFromDoc(doc, "s1")).toMatchObject({ width: 260, height: 180 });

    // updateObjectStyle allows style fields and rejects non-style fields
    updateObjectStyle(
      doc,
      [{ id: "s1", style: { backgroundColor: "#bfdbfe", fontSize: 18 } }],
      TRANSACTION_ORIGINS.LOCAL_USER,
    );
    expect(getBoardObjectFromDoc(doc, "s1")).toMatchObject({
      backgroundColor: "#bfdbfe",
      fontSize: 18,
    });
    expect(() =>
      updateObjectStyle(
        doc,
        [{ id: "s1", style: { x: 999 } }],
        TRANSACTION_ORIGINS.LOCAL_USER,
      ),
    ).toThrow(/not a valid style field/);

    // reorderObjects
    reorderObjects(doc, [{ id: "s1", zIndex: 42 }], TRANSACTION_ORIGINS.LOCAL_USER);
    expect(getBoardObjectFromDoc(doc, "s1")?.zIndex).toBe(42);

    // deleteObject
    expect(deleteObject(doc, "s1", TRANSACTION_ORIGINS.LOCAL_USER)).not.toBeNull();
    expect(deleteObject(doc, "s1", TRANSACTION_ORIGINS.LOCAL_USER)).toBeNull();
    expect(getBoardObjectFromDoc(doc, "s1")).toBeUndefined();

    doc.destroy();
  });

  it("reads legacy v1 plain BoardObject entries and upgrades lazily on mutation", () => {
    const doc = createBoardDoc();
    const map = doc.getMap<unknown>(BOARD_DOC_KEYS.objects);
    const legacy = makeSticky("legacy-1", "Old format", 5, 10, 0);
    doc.transact(() => {
      map.set("legacy-1", legacy);
    }, TRANSACTION_ORIGINS.HYDRATE);

    expect(isYMapEntry(map.get("legacy-1"))).toBe(false);
    expect(getBoardObjectFromDoc(doc, "legacy-1")).toEqual(legacy);

    moveObjects(doc, { ids: ["legacy-1"], delta: { x: 10, y: 10 } }, TRANSACTION_ORIGINS.LOCAL_USER);
    expect(isYMapEntry(map.get("legacy-1"))).toBe(true);
    expect(getBoardObjectFromDoc(doc, "legacy-1")).toMatchObject({ x: 15, y: 20, text: "Old format" });

    doc.destroy();
  });

  it("merges concurrent disjoint field updates and Y.Text edits without losing either edit", () => {
    const base = createBoardDoc();
    createObject(base, makeSticky("note-1", "Hello world", 0, 0, 0), TRANSACTION_ORIGINS.SYSTEM);
    createObject(base, makeFrame("frame-1", "Sprint"), TRANSACTION_ORIGINS.SYSTEM);

    const peerA = createBoardDoc();
    const peerB = createBoardDoc();
    const initial = Y.encodeStateAsUpdate(base);
    Y.applyUpdate(peerA, initial, TRANSACTION_ORIGINS.HYDRATE);
    Y.applyUpdate(peerB, initial, TRANSACTION_ORIGINS.HYDRATE);

    // Peer A moves note-1 and edits the start of its text
    const moveA = moveObjects(peerA, [{ id: "note-1", x: 120, y: 80 }], TRANSACTION_ORIGINS.LOCAL_USER).update;
    const textA = updateObject(peerA, "note-1", { text: "Hi world" }, TRANSACTION_ORIGINS.LOCAL_USER)!.update;

    // Peer B changes backgroundColor and appends at the end of its text
    const styleB = updateObjectStyle(
      peerB,
      [{ id: "note-1", style: { backgroundColor: "#fecaca" } }],
      TRANSACTION_ORIGINS.LOCAL_USER,
    ).update;
    const textB = updateObject(peerB, "note-1", { text: "Hello world!" }, TRANSACTION_ORIGINS.LOCAL_USER)!.update;

    Y.applyUpdate(peerA, styleB, TRANSACTION_ORIGINS.REMOTE_SYNC);
    Y.applyUpdate(peerA, textB, TRANSACTION_ORIGINS.REMOTE_SYNC);
    Y.applyUpdate(peerB, moveA, TRANSACTION_ORIGINS.REMOTE_SYNC);
    Y.applyUpdate(peerB, textA, TRANSACTION_ORIGINS.REMOTE_SYNC);

    const objA = getBoardObjectFromDoc(peerA, "note-1") as StickyNoteObject;
    const objB = getBoardObjectFromDoc(peerB, "note-1") as StickyNoteObject;
    expect(objA).toEqual(objB);
    expect(objA.x).toBe(120);
    expect(objA.y).toBe(80);
    expect(objA.backgroundColor).toBe("#fecaca");
    expect(objA.text).toBe("Hi world!");

    base.destroy();
    peerA.destroy();
    peerB.destroy();
  });

  it("converges cleanly on concurrent delete vs update conflict", () => {
    const base = createBoardDoc();
    createObject(base, makeSticky("target", "Initial", 0, 0), TRANSACTION_ORIGINS.SYSTEM);
    const snapshot = Y.encodeStateAsUpdate(base);

    const peerA = createBoardDoc();
    const peerB = createBoardDoc();
    Y.applyUpdate(peerA, snapshot, TRANSACTION_ORIGINS.HYDRATE);
    Y.applyUpdate(peerB, snapshot, TRANSACTION_ORIGINS.HYDRATE);

    const deleteUpdate = deleteObject(peerA, "target", TRANSACTION_ORIGINS.LOCAL_USER)!;
    const moveUpdate = moveObjects(peerB, [{ id: "target", x: 500, y: 500 }], TRANSACTION_ORIGINS.LOCAL_USER).update;

    Y.applyUpdate(peerA, moveUpdate, TRANSACTION_ORIGINS.REMOTE_SYNC);
    Y.applyUpdate(peerB, deleteUpdate, TRANSACTION_ORIGINS.REMOTE_SYNC);

    // Both peers converge to deleted state with zero ghost objects
    expect(listBoardObjectsFromDoc(peerA)).toHaveLength(0);
    expect(listBoardObjectsFromDoc(peerB)).toHaveLength(0);

    base.destroy();
    peerA.destroy();
    peerB.destroy();
  });

  it("computes accurate update object diff for server-side permission checks", () => {
    const doc = createBoardDoc();
    createObject(doc, makeSticky("a", "A"), TRANSACTION_ORIGINS.SYSTEM);

    const clone = createBoardDoc();
    Y.applyUpdate(clone, Y.encodeStateAsUpdate(doc), TRANSACTION_ORIGINS.HYDRATE);
    const addUpd = createObject(clone, makeSticky("b", "B", 10), TRANSACTION_ORIGINS.LOCAL_USER);
    const delUpd = deleteObject(clone, "a", TRANSACTION_ORIGINS.LOCAL_USER)!;

    expect(inspectUpdateObjectDiff(doc, addUpd)).toMatchObject({ added: 1, updated: 0, deleted: 0 });
    expect(inspectUpdateObjectDiff(clone, delUpd)).toMatchObject({ added: 0, updated: 0, deleted: 0 });

    const delClone = createBoardDoc();
    Y.applyUpdate(delClone, Y.encodeStateAsUpdate(doc), TRANSACTION_ORIGINS.HYDRATE);
    const delA = deleteObject(delClone, "a", TRANSACTION_ORIGINS.LOCAL_USER)!;
    expect(inspectUpdateObjectDiff(doc, delA)).toMatchObject({ added: 0, updated: 0, deleted: 1 });

    doc.destroy();
    clone.destroy();
    delClone.destroy();
  });
});

describe("YjsBoardStore & YjsBoardHistory (Y.UndoManager)", () => {
  it("preserves structural sharing for unchanged objects across mutations", () => {
    const store = createYjsBoardStore({
      initialObjects: [makeSticky("a", "A", 0, 0, 0), makeSticky("b", "B", 50, 0, 1)],
    });

    const before = store.getSnapshot();
    const refA = before.objects[0]!;
    const refB = before.objects[1]!;

    store.updateObject("a", { x: 25 });
    const after = store.getSnapshot();

    expect(after.objects[0]).not.toBe(refA);
    expect(after.objects[0]).toMatchObject({ id: "a", x: 25 });
    expect(after.objects[1]).toBe(refB);

    store.dispose();
  });

  it("undoes and redoes ONLY local user edits without reverting remote collaborator edits", () => {
    const storeA = createYjsBoardStore({ meta: { id: "b1", title: "Collab" } });
    const storeB = createYjsBoardStore({ meta: { id: "b1", title: "Collab" } });

    // Perform initial state-vector handshake (mirrors y-protocols/sync on WS connect).
    storeB.applyRemoteUpdate(Y.encodeStateAsUpdate(storeA.getDoc()), TRANSACTION_ORIGINS.HYDRATE);
    storeA.applyRemoteUpdate(Y.encodeStateAsUpdate(storeB.getDoc()), TRANSACTION_ORIGINS.HYDRATE);

    const syncAB = (u: Uint8Array, origin: unknown) => {
      if (origin === TRANSACTION_ORIGINS.REMOTE_SYNC || origin === TRANSACTION_ORIGINS.HYDRATE) return;
      storeB.applyRemoteUpdate(u, TRANSACTION_ORIGINS.REMOTE_SYNC);
    };
    const syncBA = (u: Uint8Array, origin: unknown) => {
      if (origin === TRANSACTION_ORIGINS.REMOTE_SYNC || origin === TRANSACTION_ORIGINS.HYDRATE) return;
      storeA.applyRemoteUpdate(u, TRANSACTION_ORIGINS.REMOTE_SYNC);
    };
    storeA.getDoc().on("update", syncAB);
    storeB.getDoc().on("update", syncBA);

    const historyA = createYjsBoardHistory(storeA);
    const historyB = createYjsBoardHistory(storeB);

    historyA.transaction("Add note A", () => {
      historyA.trackedStore.addObject(makeSticky("note-a", "From A", 10, 10, 0));
    });
    historyB.transaction("Add note B", () => {
      historyB.trackedStore.addObject(makeSticky("note-b", "From B", 200, 10, 1));
    });

    expect(historyA.getState().canUndo).toBe(true);
    expect(historyA.getState().undoLabel).toBe("Add note A");
    expect(storeA.getObjects().map((o) => o.id)).toEqual(["note-a", "note-b"]);

    // User A undoes: note-a is removed, note-b from User B MUST remain!
    const undone = historyA.undo();
    expect(undone).toBe("Add note A");
    expect(storeA.getObjects().map((o) => o.id)).toEqual(["note-b"]);
    expect(storeB.getObjects().map((o) => o.id)).toEqual(["note-b"]);
    expect(historyA.getState().canRedo).toBe(true);
    expect(historyA.getState().redoLabel).toBe("Add note A");

    // User A redoes: note-a returns alongside note-b
    const redone = historyA.redo();
    expect(redone).toBe("Add note A");
    expect(storeA.getObjects().map((o) => o.id)).toEqual(["note-a", "note-b"]);
    expect(storeB.getObjects().map((o) => o.id)).toEqual(["note-a", "note-b"]);

    historyA.dispose();
    historyB.dispose();
    storeA.dispose();
    storeB.dispose();
  });

  it("groups nested mutations into one undo step and supports coalescing", () => {
    const store = createYjsBoardStore({
      initialObjects: [makeSticky("s1", "A", 0, 0, 0)],
    });
    const history = createYjsBoardHistory(store, { coalesceWindowMs: 1000 });

    history.transaction(
      "Nudge",
      () => {
        history.trackedStore.updateObject("s1", { x: 10 });
      },
      { coalesceKey: "nudge:s1" },
    );
    history.transaction(
      "Nudge",
      () => {
        history.trackedStore.updateObject("s1", { x: 20 });
      },
      { coalesceKey: "nudge:s1" },
    );

    expect(store.getObjectById("s1")?.x).toBe(20);
    expect(history.getState().undoCount).toBe(1);

    history.undo();
    expect(store.getObjectById("s1")?.x).toBe(0);

    history.dispose();
    store.dispose();
  });
});
