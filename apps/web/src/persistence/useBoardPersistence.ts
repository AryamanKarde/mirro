import { SERIALIZED_BOARD_VERSION } from "@mirro/canvas-engine";
import type { BoardRepository, BoardSnapshot, BoardStore, SerializedBoard } from "@mirro/canvas-engine";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LocalBoardRepository } from "./local-board-repository.js";

export type PersistenceStatus = "idle" | "saving" | "saved" | "error";

export interface UseBoardPersistenceOptions {
  store: BoardStore;
  repository: BoardRepository;
  debounceMs?: number;
  initialStatus?: PersistenceStatus;
  initialSavedAt?: string | null;
  initialError?: string | null;
}

export interface BoardPersistenceState {
  readonly status: PersistenceStatus;
  readonly lastSavedAt: string | null;
  readonly error: string | null;
  readonly flush: () => void;
  readonly dismissError: () => void;
}

const DEFAULT_DEBOUNCE_MS = 300;

function hasSaveSync(repository: BoardRepository): repository is LocalBoardRepository {
  return "saveSync" in repository && typeof (repository as LocalBoardRepository).saveSync === "function";
}

function toSerializedBoard(snapshot: BoardSnapshot): SerializedBoard {
  return {
    version: SERIALIZED_BOARD_VERSION,
    meta: snapshot.meta,
    objects: [...snapshot.objects],
  };
}

/**
 * Automatically persists BoardStore changes through a BoardRepository with
 * debouncing, version deduplication, and synchronous flush on page hide/unload.
 * Transient UI state is never persisted here.
 */
export function useBoardPersistence({
  store,
  repository,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  initialStatus = "idle",
  initialSavedAt = null,
  initialError = null,
}: UseBoardPersistenceOptions): BoardPersistenceState {
  const [status, setStatus] = useState<PersistenceStatus>(initialStatus);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(initialSavedAt);
  const [error, setError] = useState<string | null>(initialError);

  const lastSavedVersionRef = useRef<number>(store.getSnapshot().version);
  const timerRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const persistSnapshot = useCallback(
    (snapshot: BoardSnapshot, synchronous: boolean) => {
      if (snapshot.version === lastSavedVersionRef.current) {
        return;
      }

      const payload = toSerializedBoard(snapshot);

      if (synchronous && hasSaveSync(repository)) {
        const result = repository.saveSync(payload);
        if (result.ok) {
          lastSavedVersionRef.current = snapshot.version;
          if (isMountedRef.current) {
            setStatus("saved");
            setLastSavedAt(result.savedAt);
            setError(null);
          }
        } else if (isMountedRef.current) {
          setStatus("error");
          setError(result.error);
        }
        return;
      }

      if (isMountedRef.current) {
        setStatus("saving");
      }

      void repository.save(payload).then(
        (result) => {
          if (!isMountedRef.current) {
            return;
          }
          if (result.ok) {
            lastSavedVersionRef.current = Math.max(lastSavedVersionRef.current, snapshot.version);
            if (store.getSnapshot().version === lastSavedVersionRef.current) {
              setStatus("saved");
            }
            setLastSavedAt(result.savedAt);
            setError(null);
          } else {
            setStatus("error");
            setError(result.error);
          }
        },
        (err: unknown) => {
          if (!isMountedRef.current) {
            return;
          }
          setStatus("error");
          setError(err instanceof Error ? err.message : "Failed to save board.");
        },
      );
    },
    [repository, store],
  );

  const flush = useCallback(() => {
    clearTimer();
    persistSnapshot(store.getSnapshot(), true);
  }, [clearTimer, persistSnapshot, store]);

  const dismissError = useCallback(() => {
    setError(null);
    setStatus((current) => (current === "error" ? "idle" : current));
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    const unsubscribe = store.subscribe(() => {
      const currentVersion = store.getSnapshot().version;
      if (currentVersion === lastSavedVersionRef.current) {
        return;
      }
      setStatus((current) => (current === "saving" ? current : "saving"));
      clearTimer();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        persistSnapshot(store.getSnapshot(), false);
      }, debounceMs);
    });

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flush();
      }
    };

    const handlePageHide = () => {
      flush();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("beforeunload", handlePageHide);

    return () => {
      isMountedRef.current = false;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("beforeunload", handlePageHide);
      unsubscribe();
      clearTimer();
    };
  }, [clearTimer, debounceMs, flush, persistSnapshot, store]);

  return { status, lastSavedAt, error, flush, dismissError };
}
