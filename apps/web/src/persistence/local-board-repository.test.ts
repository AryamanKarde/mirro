import {
  SERIALIZED_BOARD_VERSION,
  createBoardHistory,
  createInMemoryBoardStore,
  createStickyNote,
} from "@mirro/canvas-engine";
import { describe, expect, it } from "vitest";
import { sanitizeBoardFilename, validateImportedBoardJson } from "./board-io.js";
import { createLargeBoardSnapshot } from "../testing/large-board-fixture.js";
import { createLocalBoardRepository } from "./local-board-repository.js";
import type { KeyValueStorage } from "./local-board-repository.js";

function createFakeStorage(initial?: Record<string, string>): KeyValueStorage & {
  data: Map<string, string>;
} {
  const data = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    data,
    getItem(key) {
      return data.has(key) ? data.get(key)! : null;
    },
    setItem(key, value) {
      data.set(key, value);
    },
    removeItem(key) {
      data.delete(key);
    },
  };
}

const ctx = {
  now: () => "2026-12-25T10:00:00.000Z",
  updatedBy: "persistence-test",
};

describe("LocalBoardRepository", () => {
  it("saves, loads, and removes versioned boards including cleared empty boards", async () => {
    const storage = createFakeStorage();
    const repository = createLocalBoardRepository({ storage });

    expect(await repository.load("board-1")).toEqual({ status: "not_found" });

    const note = createStickyNote({ id: "n1", x: 10, y: 20, text: "Saved note" }, ctx);
    const saveResult = await repository.save({
      version: SERIALIZED_BOARD_VERSION,
      meta: {
        id: "board-1",
        title: "Sprint Board",
        createdAt: "2026-12-25T10:00:00.000Z",
        updatedAt: "2026-12-25T10:00:00.000Z",
      },
      objects: [note],
    });
    expect(saveResult.ok).toBe(true);

    const loaded = await repository.load("board-1");
    expect(loaded.status).toBe("found");
    if (loaded.status === "found") {
      expect(loaded.board.version).toBe(1);
      expect(loaded.board.meta.title).toBe("Sprint Board");
      expect(loaded.board.objects).toEqual([note]);
      expect(loaded.migrated).toBe(false);
    }

    // Saving a cleared board preserves empty objects array instead of reverting to not_found
    await repository.save({
      version: SERIALIZED_BOARD_VERSION,
      meta: {
        id: "board-1",
        title: "Sprint Board",
        createdAt: "2026-12-25T10:00:00.000Z",
        updatedAt: "2026-12-25T10:05:00.000Z",
      },
      objects: [],
    });
    const cleared = await repository.load("board-1");
    expect(cleared.status).toBe("found");
    if (cleared.status === "found") {
      expect(cleared.board.objects).toEqual([]);
    }

    expect(await repository.remove("board-1")).toEqual({ ok: true });
    expect(await repository.load("board-1")).toEqual({ status: "not_found" });
  });

  it("handles malformed JSON, invalid payloads, and unsupported schema versions safely", async () => {
    const storage = createFakeStorage({
      "mirro:board:bad-json": "{not valid json",
      "mirro:board:future": JSON.stringify({
        version: 42,
        meta: {
          id: "future",
          title: "Future",
          createdAt: "2026-12-25T10:00:00.000Z",
          updatedAt: "2026-12-25T10:00:00.000Z",
        },
        objects: [],
      }),
      "mirro:board:invalid": JSON.stringify({
        version: 1,
        meta: { id: "invalid" },
        objects: [],
      }),
    });

    const repository = createLocalBoardRepository({ storage });

    expect(await repository.load("bad-json")).toMatchObject({
      status: "corrupted",
      code: "INVALID_JSON",
    });
    expect(await repository.load("future")).toMatchObject({
      status: "corrupted",
      code: "UNSUPPORTED_VERSION",
    });
    expect(await repository.load("invalid")).toMatchObject({
      status: "corrupted",
      code: "VALIDATION_ERROR",
    });
  });

  it("handles unavailable storage, security errors, and quota exceeded gracefully", async () => {
    const unavailable = createLocalBoardRepository({ storage: null });
    expect(await unavailable.load("b1")).toMatchObject({
      status: "error",
      code: "STORAGE_UNAVAILABLE",
    });
    expect(
      await unavailable.save({
        version: 1,
        meta: {
          id: "b1",
          title: "Test",
          createdAt: "2026-12-25T10:00:00.000Z",
          updatedAt: "2026-12-25T10:00:00.000Z",
        },
        objects: [],
      }),
    ).toMatchObject({ ok: false, code: "STORAGE_UNAVAILABLE" });

    const quotaStorage: KeyValueStorage = {
      getItem: () => null,
      setItem: () => {
        const error = new Error("Storage quota exceeded");
        error.name = "QuotaExceededError";
        throw error;
      },
      removeItem: () => {
        const error = new Error("Blocked");
        error.name = "SecurityError";
        throw error;
      },
    };
    const quotaRepo = createLocalBoardRepository({ storage: quotaStorage });
    expect(
      await quotaRepo.save({
        version: 1,
        meta: {
          id: "b1",
          title: "Test",
          createdAt: "2026-12-25T10:00:00.000Z",
          updatedAt: "2026-12-25T10:00:00.000Z",
        },
        objects: [],
      }),
    ).toMatchObject({ ok: false, code: "QUOTA_EXCEEDED" });
    expect(await quotaRepo.remove("b1")).toMatchObject({
      ok: false,
      code: "STORAGE_UNAVAILABLE",
    });
  });

  it("validates imported board JSON and sanitizes export filenames", () => {
    expect(sanitizeBoardFilename("Q1 Architecture / Draft!")).toBe(
      "q1-architecture-draft.mirro.json",
    );
    expect(sanitizeBoardFilename("   ")).toBe("mirro-board.mirro.json");

    const note = createStickyNote({ id: "imp-1", x: 0, y: 0, text: "Imported" }, ctx);
    const valid = validateImportedBoardJson(
      JSON.stringify({
        version: 1,
        meta: {
          id: "export-id",
          title: "Exported",
          createdAt: "2026-12-25T10:00:00.000Z",
          updatedAt: "2026-12-25T10:00:00.000Z",
        },
        objects: [note],
      }),
    );
    expect(valid.ok).toBe(true);

    expect(validateImportedBoardJson("not json").ok).toBe(false);
    expect(validateImportedBoardJson(JSON.stringify({ version: 2, objects: [] })).ok).toBe(false);
  });

  it("round-trips full history edits through LocalBoardRepository into a fresh store", async () => {
    const storage = createFakeStorage();
    const repository = createLocalBoardRepository({ storage });

    const baseStore = createInMemoryBoardStore({
      meta: {
        id: "mirro-foundation-board",
        title: "Untitled board",
        createdAt: "2026-12-25T10:00:00.000Z",
        updatedAt: "2026-12-25T10:00:00.000Z",
      },
    });
    const history = createBoardHistory(baseStore);

    history.trackedStore.addObject(createStickyNote({ id: "s1", x: 10, y: 20, text: "One" }, ctx));
    history.trackedStore.updateObject("s1", { x: 110, text: "Two" });
    history.trackedStore.updateBoardMeta({ title: "Persisted Board" });
    history.undo(); // revert rename back to "Untitled board"
    history.trackedStore.updateBoardMeta({ title: "Final Board" });

    const snap = baseStore.getSnapshot();
    const saved = await repository.save({
      version: SERIALIZED_BOARD_VERSION,
      meta: snap.meta,
      objects: [...snap.objects],
    });
    expect(saved.ok).toBe(true);

    // Simulate browser refresh
    const loaded = await repository.load("mirro-foundation-board");
    expect(loaded.status).toBe("found");
    if (loaded.status === "found") {
      const restoredStore = createInMemoryBoardStore({
        meta: loaded.board.meta,
        initialObjects: loaded.board.objects,
      });
      expect(restoredStore.getBoardMeta().title).toBe("Final Board");
      expect(restoredStore.getObjects()).toEqual(baseStore.getObjects());
    }
  });

  it("persists and restores a 2,000-object board snapshot faithfully", async () => {
    const storage = createFakeStorage();
    const repository = createLocalBoardRepository({ storage });
    const snapshot = createLargeBoardSnapshot();
    expect(snapshot.objects).toHaveLength(2000);

    const saveResult = await repository.save(snapshot);
    expect(saveResult.ok).toBe(true);

    const loadResult = await repository.load(snapshot.meta.id);
    expect(loadResult.status).toBe("found");
    if (loadResult.status === "found") {
      expect(loadResult.board.objects).toHaveLength(2000);
      expect(loadResult.board.meta.title).toBe(snapshot.meta.title);
      expect(loadResult.board.objects[0]).toEqual(snapshot.objects[0]);
      expect(loadResult.board.objects[1999]).toEqual(snapshot.objects[1999]);
    }
  });
});
