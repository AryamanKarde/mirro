import type { SerializedBoard } from "@mirro/canvas-engine";
import { serializeBoardSnapshot } from "@mirro/canvas-engine";
import type { BoardSummary } from "@mirro/shared";
import type { MirroApiClient } from "../api/mirro-api-client.js";
import type { KeyValueStorage, LocalBoardRepository } from "./local-board-repository.js";
import { ServerBoardRepository } from "./server-board-repository.js";

const MIGRATION_MARKER_PREFIX = "mirro:board-migrated";
const BACKUP_KEY_PREFIX = "mirro:board-backup";

export interface MigrationMarker {
  serverBoardId: string;
  migratedAt: string;
}

export interface MigrateLocalBoardOptions {
  localRepository: LocalBoardRepository;
  localBoardId: string;
  apiClient: MirroApiClient;
  workspaceId: string;
  targetBoardId?: string;
  storage?: KeyValueStorage | null;
}

export type MigrateLocalBoardResult =
  | { ok: true; board: BoardSummary; objectCount: number; alreadyMigrated?: boolean }
  | { ok: false; error: string };

function getDefaultStorage(): KeyValueStorage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function getMigrationMarker(
  localBoardId: string,
  storage: KeyValueStorage | null = getDefaultStorage(),
): MigrationMarker | null {
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(`${MIGRATION_MARKER_PREFIX}:${localBoardId}`);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<MigrationMarker>;
    if (typeof parsed.serverBoardId === "string" && typeof parsed.migratedAt === "string") {
      return { serverBoardId: parsed.serverBoardId, migratedAt: parsed.migratedAt };
    }
    return null;
  } catch {
    return null;
  }
}

export function hasPendingLocalBoardMigration(
  localRepository: LocalBoardRepository,
  localBoardId: string,
  storage: KeyValueStorage | null = getDefaultStorage(),
): boolean {
  if (getMigrationMarker(localBoardId, storage)) {
    return false;
  }
  const result = localRepository.loadSync(localBoardId);
  return result.status === "found" && result.board.objects.length > 0;
}

/**
 * Safely migrates a legacy browser-local board snapshot to a server-backed board.
 *
 * Guarantees:
 * - Never deletes or overwrites local data if any network/API call fails.
 * - Records a non-destructive backup key and migration marker ONLY after the
 *   server confirms both board creation and document persistence.
 */
export async function migrateLocalBoardToServer(
  options: MigrateLocalBoardOptions,
): Promise<MigrateLocalBoardResult> {
  const storage =
    "storage" in options ? (options.storage ?? null) : getDefaultStorage();

  const existingMarker = getMigrationMarker(options.localBoardId, storage);
  if (existingMarker && !options.targetBoardId) {
    return {
      ok: false,
      error: `This local board was already migrated to server board "${existingMarker.serverBoardId}".`,
    };
  }

  const localLoad = await options.localRepository.load(options.localBoardId);
  if (localLoad.status === "not_found") {
    return { ok: false, error: "No local board data found to migrate." };
  }
  if (localLoad.status !== "found") {
    return { ok: false, error: localLoad.error };
  }

  const localBoard: SerializedBoard = localLoad.board;
  let targetBoard: BoardSummary;
  try {
    if (options.targetBoardId) {
      const doc = await options.apiClient.getBoardDocument(options.targetBoardId);
      targetBoard = {
        id: doc.boardId,
        workspaceId: options.workspaceId,
        title: localBoard.meta.title,
        accessMode: "INHERIT",
        createdAt: doc.meta.createdAt,
        updatedAt: doc.meta.updatedAt,
      };
    } else {
      const created = await options.apiClient.createBoard(options.workspaceId, {
        title: localBoard.meta.title || "Migrated Board",
        accessMode: "INHERIT",
      });
      targetBoard = created.board;
    }
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? `Could not create server board for migration: ${error.message}`
          : "Could not create server board for migration.",
    };
  }

  const serverRepo = new ServerBoardRepository({
    apiClient: options.apiClient,
    draftStorage: null,
  });
  const saveResult = await serverRepo.save({
    ...localBoard,
    meta: {
      ...localBoard.meta,
      id: targetBoard.id,
    },
  });

  if (!saveResult.ok) {
    return {
      ok: false,
      error: `Upload failed — your local board was kept untouched. ${saveResult.error}`,
    };
  }

  // Only after confirmed 2xx save: store backup copy and migration marker.
  if (storage) {
    try {
      const backupPayload = serializeBoardSnapshot({
        meta: localBoard.meta,
        objects: localBoard.objects,
        version: 0,
      });
      storage.setItem(`${BACKUP_KEY_PREFIX}:${options.localBoardId}`, backupPayload);
      const marker: MigrationMarker = {
        serverBoardId: targetBoard.id,
        migratedAt: new Date().toISOString(),
      };
      storage.setItem(
        `${MIGRATION_MARKER_PREFIX}:${options.localBoardId}`,
        JSON.stringify(marker),
      );
    } catch {
      // Server save already succeeded; ignore backup quota warnings.
    }
  }

  return {
    ok: true,
    board: targetBoard,
    objectCount: localBoard.objects.length,
  };
}
