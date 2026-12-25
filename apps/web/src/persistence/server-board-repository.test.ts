import { SERIALIZED_BOARD_VERSION } from "@mirro/canvas-engine";
import type { SerializedBoard } from "@mirro/canvas-engine";
import { describe, expect, it, vi } from "vitest";
import { createMirroApiClient } from "../api/mirro-api-client.js";
import { createLocalBoardRepository, type KeyValueStorage } from "./local-board-repository.js";
import {
  getMigrationMarker,
  hasPendingLocalBoardMigration,
  migrateLocalBoardToServer,
} from "./local-migration.js";
import { createServerBoardRepository } from "./server-board-repository.js";

function createMemoryStorage(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function makeBoard(id: string, title = "Board"): SerializedBoard {
  return {
    version: SERIALIZED_BOARD_VERSION,
    meta: {
      id,
      title,
      createdAt: "2026-12-25T00:00:00.000Z",
      updatedAt: "2026-12-25T00:00:00.000Z",
    },
    objects: [
      {
        id: "n1",
        type: "sticky_note",
        x: 10,
        y: 20,
        width: 150,
        height: 120,
        zIndex: 0,
        text: "Hello",
        backgroundColor: "#fef08a",
        textColor: "#1e293b",
        updatedAt: "2026-12-25T00:00:00.000Z",
        updatedBy: "u1",
      },
    ],
  };
}

describe("ServerBoardRepository & local migration", () => {
  it("loads, tracks documentVersion, saves, and clears recovery draft on success", async () => {
    const draftStorage = createMemoryStorage();
    const fetchMock = vi
      .fn<typeof fetch>()
      // load
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            boardId: "b1",
            version: 3,
            schemaVersion: 1,
            meta: makeBoard("b1").meta,
            objects: makeBoard("b1").objects,
            archivedAt: null,
            updatedAt: "2026-12-25T00:00:00.000Z",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      // save fails offline
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      // retry succeeds
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            boardId: "b1",
            version: 4,
            savedAt: "2026-12-25T00:05:00.000Z",
            meta: makeBoard("b1").meta,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    const apiClient = createMirroApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchMock,
      tokenStorage: createMemoryStorage(),
    });
    apiClient.setAccessToken("tok-1");

    const repo = createServerBoardRepository({ apiClient, draftStorage });
    const loaded = await repo.load("b1");
    expect(loaded.status).toBe("found");
    expect(repo.getDocumentVersion("b1")).toBe(3);

    const offlineSave = await repo.save(makeBoard("b1", "Offline Edit"));
    expect(offlineSave.ok).toBe(false);
    expect(repo.loadUnsavedDraft("b1")?.meta.title).toBe("Offline Edit");

    const retrySave = await repo.save(makeBoard("b1", "Offline Edit"));
    expect(retrySave.ok).toBe(true);
    expect(repo.getDocumentVersion("b1")).toBe(4);
    expect(repo.loadUnsavedDraft("b1")).toBeNull();

    // Verify expectedVersion was sent on save
    const lastBody = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body));
    expect(lastBody.expectedVersion).toBe(3);
  });

  it("preserves recovery draft on 409 version conflict", async () => {
    const draftStorage = createMemoryStorage();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { code: "VERSION_CONFLICT", message: "Conflict" },
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      ),
    );

    const apiClient = createMirroApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchMock,
      tokenStorage: createMemoryStorage(),
    });
    const repo = createServerBoardRepository({ apiClient, draftStorage });
    const res = await repo.save(makeBoard("b2", "Conflicted"));
    expect(res.ok).toBe(false);
    expect(repo.loadUnsavedDraft("b2")?.meta.title).toBe("Conflicted");
  });

  it("never marks local board migrated if server upload fails", async () => {
    const storage = createMemoryStorage();
    const localRepo = createLocalBoardRepository({ storage });
    await localRepo.save(makeBoard("local-1", "Legacy Board"));
    expect(hasPendingLocalBoardMigration(localRepo, "local-1", storage)).toBe(true);

    const failFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            board: {
              id: "srv-1",
              workspaceId: "ws-1",
              title: "Legacy Board",
              accessMode: "INHERIT",
              createdAt: "2026-12-25T00:00:00.000Z",
              updatedAt: "2026-12-25T00:00:00.000Z",
            },
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockRejectedValueOnce(new TypeError("Network down"));

    const apiClient = createMirroApiClient({
      baseUrl: "http://api.test",
      fetchImpl: failFetch,
      tokenStorage: createMemoryStorage(),
    });

    const failed = await migrateLocalBoardToServer({
      localRepository: localRepo,
      localBoardId: "local-1",
      apiClient,
      workspaceId: "ws-1",
      storage,
    });
    expect(failed.ok).toBe(false);
    expect(getMigrationMarker("local-1", storage)).toBeNull();
    expect(hasPendingLocalBoardMigration(localRepo, "local-1", storage)).toBe(true);

    // Succeed on second attempt
    const okFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            board: {
              id: "srv-2",
              workspaceId: "ws-1",
              title: "Legacy Board",
              accessMode: "INHERIT",
              createdAt: "2026-12-25T00:00:00.000Z",
              updatedAt: "2026-12-25T00:00:00.000Z",
            },
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            boardId: "srv-2",
            version: 2,
            savedAt: "2026-12-25T00:01:00.000Z",
            meta: makeBoard("srv-2", "Legacy Board").meta,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    const okClient = createMirroApiClient({
      baseUrl: "http://api.test",
      fetchImpl: okFetch,
      tokenStorage: createMemoryStorage(),
    });

    const succeeded = await migrateLocalBoardToServer({
      localRepository: localRepo,
      localBoardId: "local-1",
      apiClient: okClient,
      workspaceId: "ws-1",
      storage,
    });
    expect(succeeded.ok).toBe(true);
    expect(getMigrationMarker("local-1", storage)?.serverBoardId).toBe("srv-2");
    expect(hasPendingLocalBoardMigration(localRepo, "local-1", storage)).toBe(false);
  });
});
