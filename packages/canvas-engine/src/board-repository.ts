import type { BoardDeserializationErrorCode } from "./serialization.js";
import type { SerializedBoard } from "./types.js";

export type BoardPersistenceErrorCode =
  | "STORAGE_UNAVAILABLE"
  | "QUOTA_EXCEEDED"
  | "WRITE_FAILED"
  | "READ_FAILED"
  | BoardDeserializationErrorCode;

export type BoardRepositoryLoadResult =
  | { status: "found"; board: SerializedBoard; migrated: boolean }
  | { status: "not_found" }
  | { status: "corrupted"; code: BoardDeserializationErrorCode; error: string }
  | { status: "error"; code: BoardPersistenceErrorCode; error: string };

export type BoardRepositorySaveResult =
  | { ok: true; savedAt: string }
  | { ok: false; code: BoardPersistenceErrorCode; error: string };

export type BoardRepositoryRemoveResult =
  | { ok: true }
  | { ok: false; code: BoardPersistenceErrorCode; error: string };

/**
 * Storage-agnostic persistence contract for loading, saving, and removing
 * versioned board documents. Designed so LocalBoardRepository can be swapped
 * for a server-backed REST/PostgreSQL implementation without changing callers.
 */
export interface BoardRepository {
  load(boardId: string): Promise<BoardRepositoryLoadResult>;
  save(board: SerializedBoard): Promise<BoardRepositorySaveResult>;
  remove(boardId: string): Promise<BoardRepositoryRemoveResult>;
}
