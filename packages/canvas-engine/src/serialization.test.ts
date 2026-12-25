import { describe, expect, it } from "vitest";
import { createInMemoryBoardStore } from "./in-memory-board-store.js";
import {
  createConnector,
  createEllipse,
  createFrame,
  createRectangle,
  createStickyNote,
  createTextObject,
} from "./object-factory.js";
import {
  SERIALIZED_BOARD_VERSION,
  deserializeBoardObjects,
  deserializeBoardSnapshot,
  parseBoardObject,
  safeDeserializeBoardObjects,
  safeDeserializeBoardSnapshot,
  serializeBoardObjects,
  serializeBoardSnapshot,
} from "./serialization.js";

function createSampleObjects() {
  const ctx = {
    now: () => "2026-12-24T12:00:00.000Z",
    updatedBy: "serializer-test",
  };
  return [
    createFrame({ id: "frame-1", x: -50, y: -50, width: 600, height: 400, title: "Sprint" }, ctx),
    createStickyNote(
      { id: "note-1", x: 10, y: 20, text: "Hello\nWorld", parentId: "frame-1", rotation: -1.5 },
      ctx,
    ),
    createRectangle({ id: "rect-1", x: 240, y: 20, fillColor: "#ffffff", strokeColor: "#dc2626" }, ctx),
    createEllipse({ id: "ellipse-1", x: 240, y: 150, text: "Goal" }, ctx),
    createTextObject({ id: "text-1", x: 10, y: 210, text: "Summary", align: "center", fontSize: 22 }, ctx),
    createConnector(
      {
        id: "conn-1",
        start: { x: 210, y: 100 },
        end: { x: 240, y: 70 },
        lineStyle: "dashed",
        startArrow: "open_arrow",
        endArrow: "arrow",
        sourceId: "note-1",
        targetId: "rect-1",
        parentId: "frame-1",
      },
      ctx,
    ),
  ];
}

describe("serialization", () => {
  it("round-trips all supported board object types losslessly", () => {
    const objects = createSampleObjects();
    const json = serializeBoardObjects(objects);
    const restored = deserializeBoardObjects(json);

    expect(restored).toEqual(objects);
    expect(parseBoardObject(restored[0])).toEqual(objects[0]);
  });

  it("round-trips a full versioned BoardSnapshot", () => {
    const store = createInMemoryBoardStore({
      meta: {
        id: "board-123",
        title: "Architecture",
        createdAt: "2026-12-24T10:00:00.000Z",
        updatedAt: "2026-12-24T12:00:00.000Z",
      },
      initialObjects: createSampleObjects(),
    });

    const json = serializeBoardSnapshot(store.getSnapshot());
    const restored = deserializeBoardSnapshot(json);

    expect(restored.version).toBe(SERIALIZED_BOARD_VERSION);
    expect(restored.meta).toEqual(store.getBoardMeta());
    expect(restored.objects).toEqual(store.getObjects());
  });

  it("rejects duplicate IDs, malformed JSON, and invalid objects", () => {
    const note = createStickyNote({ id: "dup-1", x: 0, y: 0 });
    expect(() => serializeBoardObjects([note, note])).toThrow(/duplicate/i);
    expect(() => deserializeBoardObjects(JSON.stringify([note, note]))).toThrow(/duplicate/i);
    expect(() => deserializeBoardObjects("{bad-json")).toThrow();
    expect(() => deserializeBoardObjects("{}")).toThrow(/array/i);

    const invalid = { ...note, width: -10 };
    const result = safeDeserializeBoardObjects(JSON.stringify([invalid]));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.length).toBeGreaterThan(0);
    }
  });

  it("pretty-prints and safely validates versioned board snapshots", () => {
    const store = createInMemoryBoardStore({
      meta: {
        id: "board-safe",
        title: "Safe Board",
        createdAt: "2026-12-24T10:00:00.000Z",
        updatedAt: "2026-12-24T12:00:00.000Z",
      },
      initialObjects: createSampleObjects(),
    });

    const prettyJson = serializeBoardSnapshot(store.getSnapshot(), true);
    expect(prettyJson).toContain("\n  \"version\": 1");

    const okResult = safeDeserializeBoardSnapshot(prettyJson);
    expect(okResult.ok).toBe(true);
    if (okResult.ok) {
      expect(okResult.migrated).toBe(false);
      expect(okResult.snapshot.version).toBe(SERIALIZED_BOARD_VERSION);
      expect(okResult.snapshot.objects).toEqual(store.getObjects());
    }

    const malformed = safeDeserializeBoardSnapshot("{bad-json");
    expect(malformed).toMatchObject({ ok: false, code: "INVALID_JSON" });

    const nonObject = safeDeserializeBoardSnapshot("[]");
    expect(nonObject).toMatchObject({ ok: false, code: "VALIDATION_ERROR" });

    const missingVersion = safeDeserializeBoardSnapshot(JSON.stringify({ meta: {}, objects: [] }));
    expect(missingVersion).toMatchObject({ ok: false, code: "VALIDATION_ERROR" });

    const futureVersion = safeDeserializeBoardSnapshot(
      JSON.stringify({ version: 99, meta: store.getBoardMeta(), objects: [] }),
    );
    expect(futureVersion).toMatchObject({ ok: false, code: "UNSUPPORTED_VERSION" });

    const outdatedVersion = safeDeserializeBoardSnapshot(
      JSON.stringify({ version: 0, meta: store.getBoardMeta(), objects: [] }),
    );
    expect(outdatedVersion).toMatchObject({ ok: false, code: "UNSUPPORTED_VERSION" });

    const note = createStickyNote({ id: "dup-snap", x: 0, y: 0 });
    const duplicateSnap = safeDeserializeBoardSnapshot(
      JSON.stringify({ version: 1, meta: store.getBoardMeta(), objects: [note, note] }),
    );
    expect(duplicateSnap).toMatchObject({ ok: false, code: "VALIDATION_ERROR" });
    if (!duplicateSnap.ok) {
      expect(duplicateSnap.error).toMatch(/duplicate/i);
    }

    const badDimensions = safeDeserializeBoardSnapshot(
      JSON.stringify({
        version: 1,
        meta: store.getBoardMeta(),
        objects: [{ ...note, width: -5 }],
      }),
    );
    expect(badDimensions).toMatchObject({ ok: false, code: "VALIDATION_ERROR" });
  });

  it("supports sequential migrations for outdated schema versions", () => {
    const store = createInMemoryBoardStore({
      meta: {
        id: "board-v0",
        title: "Legacy",
        createdAt: "2026-12-24T10:00:00.000Z",
        updatedAt: "2026-12-24T12:00:00.000Z",
      },
      initialObjects: [],
    });

    const migrated = safeDeserializeBoardSnapshot(
      JSON.stringify({ version: 0, boardMeta: store.getBoardMeta(), items: [] }),
      {
        0: (raw) => ({
          version: 1,
          meta: raw["boardMeta"],
          objects: raw["items"],
        }),
      },
    );
    expect(migrated.ok).toBe(true);
    if (migrated.ok) {
      expect(migrated.migrated).toBe(true);
      expect(migrated.snapshot.meta.title).toBe("Legacy");
      expect(migrated.snapshot.objects).toEqual([]);
    }
  });
});
