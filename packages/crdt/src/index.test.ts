import { describe, expect, it } from "vitest";
import { BOARD_DOC_KEYS, createBoardDoc, getBoardObjectsMap } from "./index.js";

describe("@mirro/crdt", () => {
  it("initializes canonical root maps on a new board document", () => {
    const doc = createBoardDoc();
    expect(doc.share.has(BOARD_DOC_KEYS.objects)).toBe(true);
    expect(doc.share.has(BOARD_DOC_KEYS.meta)).toBe(true);
    expect(getBoardObjectsMap(doc).size).toBe(0);
    doc.destroy();
  });
});
