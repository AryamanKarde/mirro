import { SERIALIZED_BOARD_VERSION } from "@mirro/canvas-engine";
import type { BoardRepository, BoardSnapshot, BoardStore, SerializedBoard } from "@mirro/canvas-engine";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LocalBoardRepository } from "./local-board-repository.js";

export type PersistenceStatus = "idle" | "loading" | "saving" | "saved" | "offline" | "error";

export interface UseBoardPersistenceOptions {
  store: BoardStore;
  repository: BoardRepository;
  debounceMs?: number;
  disabled?: boolean;
  initialStatus?: PersistenceStatus;
  initialSavedAt?: string | null;
  initialError?: string | null;
}

export interface BoardPersistenceState {
  readonly status: PersistenceStatus;
  readonly lastSavedAt: string | null;
  readonly error: string | null;
  readonly flush: () => void;
  readonly retrySave: () => void;
  readonly dismissError: () => void;
  readonly markSynced: (version: number, savedAt?: string | null) => void;
  readonly setExternalStatus: (status: PersistenceStatus, error?: string | null) => void;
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

function isOfflineErrorMessage(message: string): boolean {
  return /offline|reach the server|network/i.test(message);
}

/**
 * Automatically persists BoardStore changes through a BoardRepository with
 * debouncing, version deduplication, serialized in-flight async save queuing
 * (preventing out-of-order overwrites), and synchronous flush on page hide/unload
 * when supported by the repository.
 */
export function useBoardPersistence({
  store,
  repository,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  disabled = false,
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
  const inFlightRef = useRef(false);
  const pendingRef = useRef(false);
  const disabledRef = useRef(disabled);

  useEffect(() => {
    disabledRef.current = disabled;
  }, [disabled]);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const persistSnapshotRef = useRef<(snapshot: BoardSnapshot, synchronous: boolean) => void>(
    () => {},
  );

  const persistSnapshot = useCallback(
    (snapshot: BoardSnapshot, synchronous: boolean) => {
      if (disabledRef.current) {
        return;
      }
      if (snapshot.version === lastSavedVersionRef.current) {
        return;
      }

      const payload = toSerializedBoard(snapshot);

      if (synchronous && hasSaveSync(repository)) {
        const result = repository.saveSync(payload);
        if (result.ok) {
          lastSavedVersionRef.current = Math.max(lastSavedVersionRef.current, snapshot.version);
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

      // Serialize async saves so overlapping PUTs cannot arrive out of order.
      if (inFlightRef.current) {
        pendingRef.current = true;
        return;
      }

      inFlightRef.current = true;
      pendingRef.current = false;

      if (isMountedRef.current) {
        setStatus("saving");
      }

      void repository.save(payload).then(
        (result) => {
          inFlightRef.current = false;
          if (!isMountedRef.current) {
            return;
          }
          if (result.ok) {
            lastSavedVersionRef.current = Math.max(lastSavedVersionRef.current, snapshot.version);
            setLastSavedAt(result.savedAt);
            setError(null);
            if (pendingRef.current || store.getSnapshot().version > lastSavedVersionRef.current) {
              pendingRef.current = false;
              persistSnapshotRef.current(store.getSnapshot(), false);
              return;
            }
            setStatus("saved");
          } else {
            pendingRef.current = false;
            setStatus(isOfflineErrorMessage(result.error) ? "offline" : "error");
            setError(result.error);
          }
        },
        (err: unknown) => {
          inFlightRef.current = false;
          if (!isMountedRef.current) {
            return;
          }
          pendingRef.current = false;
          const message = err instanceof Error ? err.message : "Failed to save board.";
          setStatus(isOfflineErrorMessage(message) ? "offline" : "error");
          setError(message);
        },
      );
    },
    [repository, store],
  );

  useEffect(() => {
    persistSnapshotRef.current = persistSnapshot;
  }, [persistSnapshot]);

  const flush = useCallback(() => {
    clearTimer();
    persistSnapshot(store.getSnapshot(), true);
  }, [clearTimer, persistSnapshot, store]);

  const retrySave = useCallback(() => {
    clearTimer();
    pendingRef.current = false;
    persistSnapshot(store.getSnapshot(), false);
  }, [clearTimer, persistSnapshot, store]);

  const dismissError = useCallback(() => {
    setError(null);
    setStatus((current) => (current === "error" || current === "offline" ? "idle" : current));
  }, []);

  const markSynced = useCallback((version: number, savedAt?: string | null) => {
    clearTimer();
    lastSavedVersionRef.current = version;
    pendingRef.current = false;
    if (isMountedRef.current) {
      setStatus("saved");
      setError(null);
      if (savedAt !== undefined) {
        setLastSavedAt(savedAt);
      }
    }
  }, [clearTimer]);

  const setExternalStatus = useCallback((nextStatus: PersistenceStatus, nextError?: string | null) => {
    if (isMountedRef.current) {
      setStatus(nextStatus);
      setError(nextError ?? null);
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    const unsubscribe = store.subscribe(() => {
      if (disabledRef.current) {
        return;
      }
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

  return {
    status,
    lastSavedAt,
    error,
    flush,
    retrySave,
    dismissError,
    markSynced,
    setExternalStatus,
  };
}
