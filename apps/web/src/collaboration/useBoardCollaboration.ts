import type { YjsBoardStore } from "@mirro/crdt";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { MirroApiClient } from "../api/mirro-api-client.js";
import type { BoardTransientStore } from "../canvas/transient-store.js";
import {
  YjsWsClient,
  type CollaborationSnapshot,
} from "./yjs-ws-client.js";

const LOCAL_SNAPSHOT: CollaborationSnapshot = {
  status: "local",
  canEdit: true,
  canComment: true,
  readOnlyReason: null,
  selfUser: null,
  collaborators: [],
  syncedVersion: null,
  lastSyncedAt: null,
  error: null,
};

const NOOP_SUBSCRIBE = () => () => {};
const GET_LOCAL_SNAPSHOT = () => LOCAL_SNAPSHOT;

export interface UseBoardCollaborationOptions {
  readonly boardId: string | null;
  readonly store: YjsBoardStore;
  readonly apiClient: MirroApiClient;
  readonly transientStore: BoardTransientStore;
  readonly selectedObjectIds: readonly string[];
  readonly onVersionRestored?: (version: number, restoredFromVersion?: number) => void;
}

export interface BoardCollaborationHandle {
  readonly snapshot: CollaborationSnapshot;
  readonly reconnect: () => void;
}

/**
 * React hook binding a `YjsBoardStore` to Mirro's single-port `/ws` Yjs
 * collaboration endpoint when editing a server-backed board.
 */
export function useBoardCollaboration({
  boardId,
  store,
  apiClient,
  transientStore,
  selectedObjectIds,
  onVersionRestored,
}: UseBoardCollaborationOptions): BoardCollaborationHandle {
  const client = useMemo(() => {
    if (!boardId) {
      return null;
    }
    return new YjsWsClient({
      boardId,
      store,
      ticketProvider: apiClient,
      ...(onVersionRestored ? { onVersionRestored } : {}),
    });
    // onVersionRestored is expected to be memoized; boardId uniquely scopes the client.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiClient, boardId, store]);

  useEffect(() => {
    if (!client) {
      return;
    }
    void client.connect();
    const unsubscribeCursor = transientStore.subscribeCursor(() => {
      client.setCursorWorld(transientStore.getCursorWorld());
    });
    return () => {
      unsubscribeCursor();
      client.dispose();
    };
  }, [client, transientStore]);

  useEffect(() => {
    client?.setSelectedIds(selectedObjectIds);
  }, [client, selectedObjectIds]);

  const snapshot = useSyncExternalStore(
    client ? client.subscribe : NOOP_SUBSCRIBE,
    client ? client.getSnapshot : GET_LOCAL_SNAPSHOT,
    GET_LOCAL_SNAPSHOT,
  );

  return {
    snapshot,
    reconnect: () => client?.reconnectNow(),
  };
}
