import { safeDeserializeBoardSnapshot, serializeBoardSnapshot } from "@mirro/canvas-engine";
import type {
  BoardPersistenceErrorCode,
  BoardRepository,
  BoardRepositoryLoadResult,
  BoardRepositoryRemoveResult,
  BoardRepositorySaveResult,
  SerializedBoard,
} from "@mirro/canvas-engine";

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface LocalBoardRepositoryOptions {
  storage?: KeyValueStorage | null;
  resolveStorage?: () => KeyValueStorage | null;
  keyPrefix?: string;
}

const DEFAULT_KEY_PREFIX = "mirro:board";

function defaultResolveStorage(): KeyValueStorage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function classifyStorageError(error: unknown, fallback: BoardPersistenceErrorCode): {
  code: BoardPersistenceErrorCode;
  error: string;
} {
  if (error && typeof error === "object") {
    const err = error as { name?: string; message?: string; code?: number };
    const name = err.name ?? "";
    if (
      name === "QuotaExceededError" ||
      name === "NS_ERROR_DOM_QUOTA_REACHED" ||
      err.code === 22 ||
      err.code === 1014
    ) {
      return {
        code: "QUOTA_EXCEEDED",
        error: "Browser storage quota exceeded. Changes could not be saved locally.",
      };
    }
    if (name === "SecurityError") {
      return {
        code: "STORAGE_UNAVAILABLE",
        error: "Browser storage is blocked or unavailable in this context.",
      };
    }
    if (typeof err.message === "string" && err.message.length > 0) {
      return { code: fallback, error: err.message };
    }
  }
  return {
    code: fallback,
    error:
      fallback === "READ_FAILED"
        ? "Failed to read board from local storage."
        : "Failed to save board to local storage.",
  };
}

/**
 * Browser localStorage implementation of the async BoardRepository contract.
 * Exposes `loadSync`/`saveSync` helpers exclusively for zero-flash initial
 * hydration and synchronous flush on page unload without coupling UI components
 * to localStorage directly.
 */
export class LocalBoardRepository implements BoardRepository {
  private readonly keyPrefix: string;
  private readonly resolveStorage: () => KeyValueStorage | null;

  constructor(options?: LocalBoardRepositoryOptions) {
    this.keyPrefix = options?.keyPrefix ?? DEFAULT_KEY_PREFIX;
    if (options && "storage" in options) {
      const injected = options.storage ?? null;
      this.resolveStorage = () => injected;
    } else {
      this.resolveStorage = options?.resolveStorage ?? defaultResolveStorage;
    }
  }

  private getKey(boardId: string): string {
    return `${this.keyPrefix}:${boardId}`;
  }

  private getStorage(): KeyValueStorage | null {
    try {
      return this.resolveStorage();
    } catch {
      return null;
    }
  }

  loadSync(boardId: string): BoardRepositoryLoadResult {
    const storage = this.getStorage();
    if (!storage) {
      return {
        status: "error",
        code: "STORAGE_UNAVAILABLE",
        error: "Local storage is unavailable in this environment.",
      };
    }

    let raw: string | null;
    try {
      raw = storage.getItem(this.getKey(boardId));
    } catch (error) {
      const classified = classifyStorageError(error, "READ_FAILED");
      return { status: "error", ...classified };
    }

    if (raw === null) {
      return { status: "not_found" };
    }

    const parsed = safeDeserializeBoardSnapshot(raw);
    if (!parsed.ok) {
      return {
        status: "corrupted",
        code: parsed.code,
        error: parsed.error,
      };
    }

    return {
      status: "found",
      board: parsed.snapshot,
      migrated: parsed.migrated,
    };
  }

  saveSync(board: SerializedBoard): BoardRepositorySaveResult {
    const storage = this.getStorage();
    if (!storage) {
      return {
        ok: false,
        code: "STORAGE_UNAVAILABLE",
        error: "Local storage is unavailable in this environment.",
      };
    }

    let payload: string;
    try {
      payload = serializeBoardSnapshot({
        meta: board.meta,
        objects: board.objects,
        version: 0,
      });
    } catch (error) {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        error: error instanceof Error ? error.message : "Board data failed validation.",
      };
    }

    try {
      storage.setItem(this.getKey(board.meta.id), payload);
      return { ok: true, savedAt: new Date().toISOString() };
    } catch (error) {
      const classified = classifyStorageError(error, "WRITE_FAILED");
      return { ok: false, ...classified };
    }
  }

  removeSync(boardId: string): BoardRepositoryRemoveResult {
    const storage = this.getStorage();
    if (!storage) {
      return {
        ok: false,
        code: "STORAGE_UNAVAILABLE",
        error: "Local storage is unavailable in this environment.",
      };
    }

    try {
      storage.removeItem(this.getKey(boardId));
      return { ok: true };
    } catch (error) {
      const classified = classifyStorageError(error, "WRITE_FAILED");
      return { ok: false, ...classified };
    }
  }

  load(boardId: string): Promise<BoardRepositoryLoadResult> {
    return Promise.resolve(this.loadSync(boardId));
  }

  save(board: SerializedBoard): Promise<BoardRepositorySaveResult> {
    return Promise.resolve(this.saveSync(board));
  }

  remove(boardId: string): Promise<BoardRepositoryRemoveResult> {
    return Promise.resolve(this.removeSync(boardId));
  }
}

export function createLocalBoardRepository(
  options?: LocalBoardRepositoryOptions,
): LocalBoardRepository {
  return new LocalBoardRepository(options);
}
