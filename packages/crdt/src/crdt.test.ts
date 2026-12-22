import { describe, expect, it } from "vitest";
import { createBoardDoc, getBoardElementsMap, runBoardMutation } from "./index.js";

describe("@mirro/crdt", () => {
  it("initializes a board Yjs document with expected root keys", () => {
    const doc = createBoardDoc("board_1");
    expect(doc.getMap("meta").get("boardId")).toBe("board_1");
    expect(getBoardElementsMap(doc).size).toBe(0);
    doc.destroy();
  });

  it("tags transactions with mutation origin metadata", () => {
    const doc = createBoardDoc("board_2");
    let capturedOrigin: unknown;

    doc.on("afterTransaction", (tx) => {
      capturedOrigin = tx.origin;
    });

    const origin = {
      boardId: "board_2",
      source: "ai" as const,
      actorId: "worker_1",
      timestamp: new Date().toISOString(),
    };

    runBoardMutation(doc, origin, () => {
      getBoardElementsMap(doc).set("el_1", { type: "placeholder" });
    });

    expect(capturedOrigin).toEqual(origin);
    expect(getBoardElementsMap(doc).has("el_1")).toBe(true);
    doc.destroy();
  });
});
