import {
  SERIALIZED_BOARD_VERSION,
  safeDeserializeBoardSnapshot,
  serializeBoardSnapshot,
} from "@mirro/canvas-engine";
import type {
  BoardRepository,
  BoardRepositoryLoadResult,
  BoardRepositoryRemoveResult,
  BoardRepositorySaveResult,
  SerializedBoard,
} from "@mirro/canvas-engine";
import { ApiClientError, type MirroApiClient } from "../api/mirro-api-client.js";
import type { KeyValueStorage } from "./local-board-repository.js";

const UNSAVED_DRAFT_PREFIX = "mirro:unsaved-draft";

export interface ServerBoardRepositoryOptions {
  apiClient: MirroApiClient;
  draftStorage?: KeyValueStorage | null;
}

function getDefaultDraftStorage(): KeyValueStorage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function getDraftKey(boardId: string): string {
  return `${UNSAVED_DRAFT_PREFIX}:${boardId}`;
}

/**
 * Server-backed implementation of `BoardRepository`.
 *
 * The server is the single authoritative source of truth for board state.
 * A separate recovery-only draft key (`mirro:unsaved-draft:<boardId>`) is
 * written ONLY when a save fails due to network/5xx/offline issues and is
 * cleared immediately once the server confirms a subsequent save.
 */
export class ServerBoardRepository implements BoardRepository {
  private readonly apiClient: MirroApiClient;
  private readonly draftStorage: KeyValueStorage | null;
  private readonly versionByBoardId = new Map<string, number>();

  constructor(options: ServerBoardRepositoryOptions) {
    this.apiClient = options.apiClient;
    this.draftStorage =
      "draftStorage" in options ? (options.draftStorage ?? null) : getDefaultDraftStorage();
  }

  getDocumentVersion(boardId: string): number | undefined {
    return this.versionByBoardId.get(boardId);
  }

  setDocumentVersion(boardId: string, version: number): void {
    this.versionByBoardId.set(boardId, version);
  }

  private saveRecoveryDraft(board: SerializedBoard): void {
    if (!this.draftStorage) {
      return;
    }
    try {
      const payload = serializeBoardSnapshot({
        meta: board.meta,
        objects: board.objects,
        version: 0,
      });
      this.draftStorage.setItem(getDraftKey(board.meta.id), payload);
    } catch {
      // Never throw while attempting best-effort recovery caching.
    }
  }

  loadUnsavedDraft(boardId: string): SerializedBoard | null {
    if (!this.draftStorage) {
      return null;
    }
    try {
      const raw = this.draftStorage.getItem(getDraftKey(boardId));
      if (!raw) {
        return null;
      }
      const parsed = safeDeserializeBoardSnapshot(raw);
      return parsed.ok ? parsed.snapshot : null;
    } catch {
      return null;
    }
  }

  clearUnsavedDraft(boardId: string): void {
    if (!this.draftStorage) {
      return;
    }
    try {
      this.draftStorage.removeItem(getDraftKey(boardId));
    } catch {
      // Ignore storage cleanup errors.
    }
  }

  async load(boardId: string): Promise<BoardRepositoryLoadResult> {
    try {
      const doc = await this.apiClient.getBoardDocument(boardId);
      this.versionByBoardId.set(boardId, doc.version);
      return {
        status: "found",
        board: {
          version: SERIALIZED_BOARD_VERSION,
          meta: doc.meta,
          objects: doc.objects,
        },
        migrated: false,
      };
    } catch (error) {
      if (error instanceof ApiClientError) {
        if (error.status === 404) {
          return { status: "not_found" };
        }
        return {
          status: "error",
          code: "READ_FAILED",
          error: error.isNetworkError
            ? "Could not reach the server. Check your connection and try again."
            : error.message,
        };
      }
      return {
        status: "error",
        code: "READ_FAILED",
        error: error instanceof Error ? error.message : "Failed to load board from server.",
      };
    }
  }

  async save(board: SerializedBoard): Promise<BoardRepositorySaveResult> {
    const expectedVersion = this.versionByBoardId.get(board.meta.id);
    try {
      const saved = await this.apiClient.saveBoardDocument(board.meta.id, {
        meta: { title: board.meta.title },
        objects: board.objects,
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      });
      this.versionByBoardId.set(board.meta.id, saved.version);
      this.clearUnsavedDraft(board.meta.id);
      return { ok: true, savedAt: saved.savedAt };
    } catch (error) {
      if (error instanceof ApiClientError) {
        // Always cache unsaved work as a recovery draft on transient failures.
        if (error.isNetworkError || error.status >= 500 || error.status === 409) {
          this.saveRecoveryDraft(board);
        }
        return {
          ok: false,
          code: "WRITE_FAILED",
          error: error.isNetworkError
            ? "Offline — changes kept in a recovery draft until reconnected."
            : error.code === "VERSION_CONFLICT"
              ? "This board was updated elsewhere. Reload or retry carefully — your draft is saved."
              : error.message,
        };
      }
      this.saveRecoveryDraft(board);
      return {
        ok: false,
        code: "WRITE_FAILED",
        error: error instanceof Error ? error.message : "Failed to save board to server.",
      };
    }
  }

  async remove(boardId: string): Promise<BoardRepositoryRemoveResult> {
    try {
      await this.apiClient.deleteBoard(boardId);
      this.versionByBoardId.delete(boardId);
      this.clearUnsavedDraft(boardId);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        code: "WRITE_FAILED",
        error:
          error instanceof Error ? error.message : "Failed to delete board on server.",
      };
    }
  }
}

export function createServerBoardRepository(
  options: ServerBoardRepositoryOptions,
): ServerBoardRepository {
  return new ServerBoardRepository(options);
}
