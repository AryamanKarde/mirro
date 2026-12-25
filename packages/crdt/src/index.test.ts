import type { StickyNoteObject } from "@mirro/shared";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  BOARD_DOC_KEYS,
  compactBoardDocState,
  createBoardDoc,
  createEmptyBoardDocSnapshot,
  deleteBoardObjectInDoc,
  duplicateBoardDocSnapshot,
  encodeBoardDocSnapshot,
  getBoardObjectsMap,
  getBoardTitleFromDoc,
  hydrateBoardDoc,
  listBoardObjectsFromDoc,
  patchBoardObjectInDoc,
  replaceBoardObjectsInDoc,
  upsertBoardObjectInDoc,
} from "./index.js";

function makeSticky(id: string, text: string, x = 0, zIndex = 0): StickyNoteObject {
  return {
    id,
    type: "sticky_note",
    x,
    y: 0,
    width: 120,
    height: 100,
    zIndex,
    text,
    backgroundColor: "#fef08a",
    textColor: "#1e293b",
    updatedAt: "2026-12-25T00:00:00.000Z",
    updatedBy: "user-1",
  };
}

describe("@mirro/crdt", () => {
  it("initializes canonical root maps on a new board document", () => {
    const doc = createBoardDoc();
    expect(doc.share.has(BOARD_DOC_KEYS.objects)).toBe(true);
    expect(doc.share.has(BOARD_DOC_KEYS.meta)).toBe(true);
    expect(getBoardObjectsMap(doc).size).toBe(0);
    doc.destroy();
  });

  it("supports upsert, incremental updates, patch, delete, and rehydration", () => {
    const initial = createEmptyBoardDocSnapshot();
    const doc = hydrateBoardDoc(initial.snapshot);

    const u1 = upsertBoardObjectInDoc(doc, makeSticky("s1", "First", 10, 0), "api");
    const patched = patchBoardObjectInDoc(
      doc,
      "s1",
      (current) => ({ ...current, x: 42 }),
      "api",
    );
    expect(patched).not.toBeNull();
    const u2 = patched!.update;
    const u3 = upsertBoardObjectInDoc(doc, makeSticky("s2", "Second", 20, 1), "browser");
    const u4 = deleteBoardObjectInDoc(doc, "s1", "api");
    expect(u4).not.toBeNull();
    expect(deleteBoardObjectInDoc(doc, "missing", "api")).toBeNull();

    const rehydrated = hydrateBoardDoc(initial.snapshot, [u1, u2, u3, u4!]);
    const objects = listBoardObjectsFromDoc(rehydrated);
    expect(objects).toHaveLength(1);
    expect(objects[0]?.id).toBe("s2");

    const compacted = compactBoardDocState(initial.snapshot, [u1, u2, u3, u4!]);
    const fromCompacted = hydrateBoardDoc(compacted.snapshot);
    expect(listBoardObjectsFromDoc(fromCompacted)).toEqual(objects);

    doc.destroy();
    rehydrated.destroy();
    fromCompacted.destroy();
  });

  it("computes accurate diff counts in replaceBoardObjectsInDoc", () => {
    const doc = createBoardDoc();
    const r1 = replaceBoardObjectsInDoc(
      doc,
      [makeSticky("a", "A", 0, 0), makeSticky("b", "B", 10, 1)],
      "Sprint Board",
      "api",
    );
    expect(r1).toMatchObject({ added: 2, updated: 0, deleted: 0, titleChanged: true });
    expect(getBoardTitleFromDoc(doc)).toBe("Sprint Board");

    const r2 = replaceBoardObjectsInDoc(
      doc,
      [makeSticky("a", "A updated", 5, 0), makeSticky("c", "C", 20, 2)],
      "Sprint Board",
      "api",
    );
    expect(r2).toMatchObject({ added: 1, updated: 1, deleted: 1, titleChanged: false });
    expect(listBoardObjectsFromDoc(doc).map((o) => o.id)).toEqual(["a", "c"]);
    doc.destroy();
  });

  it("duplicates document state independently without shared history", () => {
    const source = createBoardDoc();
    upsertBoardObjectInDoc(source, makeSticky("orig", "Original"), "api");
    const encoded = encodeBoardDocSnapshot(source);

    const copiedState = duplicateBoardDocSnapshot(encoded.snapshot);
    const copy = hydrateBoardDoc(copiedState.snapshot);
    upsertBoardObjectInDoc(copy, makeSticky("copy-only", "Added to copy", 50, 1), "api");

    expect(listBoardObjectsFromDoc(source).map((o) => o.id)).toEqual(["orig"]);
    expect(listBoardObjectsFromDoc(copy).map((o) => o.id)).toEqual(["orig", "copy-only"]);

    source.destroy();
    copy.destroy();
  });

  it("merges concurrent edits from independent Y.Doc peers", () => {
    const base = createEmptyBoardDocSnapshot();
    const peerA = hydrateBoardDoc(base.snapshot);
    const peerB = hydrateBoardDoc(base.snapshot);

    const updateA = upsertBoardObjectInDoc(peerA, makeSticky("a", "From A", 10, 0), "browser");
    const updateB = upsertBoardObjectInDoc(peerB, makeSticky("b", "From B", 20, 1), "api");

    Y.applyUpdate(peerA, updateB);
    Y.applyUpdate(peerB, updateA);

    expect(listBoardObjectsFromDoc(peerA).map((o) => o.id)).toEqual(["a", "b"]);
    expect(listBoardObjectsFromDoc(peerB).map((o) => o.id)).toEqual(["a", "b"]);

    peerA.destroy();
    peerB.destroy();
  });
});
