import type { NotificationSummary } from "@mirro/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MirroApiClient } from "../api/mirro-api-client.js";

export type NotificationFilter = "all" | "unread";

export interface UseNotificationsOptions {
  readonly apiClient: MirroApiClient;
  /** True when the user has an active `/ws` board collaboration connection. */
  readonly realtimeConnected: boolean;
  /** Fires only when new unread notifications arrive after the initial load. */
  readonly onNewUnreadNotification?: (notification: NotificationSummary) => void;
}

const PAGE_LIMIT = 20;
const FALLBACK_POLL_INTERVAL_MS = 30_000;
const SILENT_REFRESH_DEBOUNCE_MS = 120;

export function useNotifications({
  apiClient,
  realtimeConnected,
  onNewUnreadNotification,
}: UseNotificationsOptions) {
  const [isAuthenticated, setIsAuthenticated] = useState(() => apiClient.hasAuth());
  const [notifications, setNotifications] = useState<NotificationSummary[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [filter, setFilter] = useState<NotificationFilter>("all");
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requestIdRef = useRef(0);
  const filterRef = useRef<NotificationFilter>(filter);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const hasLoadedBaselineRef = useRef(false);
  const silentTimerRef = useRef<number | null>(null);
  const onNewUnreadRef = useRef(onNewUnreadNotification);

  useEffect(() => {
    filterRef.current = filter;
  }, [filter]);

  useEffect(() => {
    onNewUnreadRef.current = onNewUnreadNotification;
  }, [onNewUnreadNotification]);

  useEffect(() => {
    return apiClient.subscribeAuth(() => {
      const authed = apiClient.hasAuth();
      setIsAuthenticated(authed);
      if (!authed) {
        requestIdRef.current += 1;
        seenIdsRef.current.clear();
        hasLoadedBaselineRef.current = false;
        setNotifications([]);
        setUnreadCount(0);
        setPage(1);
        setTotalPages(1);
        setError(null);
      }
    });
  }, [apiClient]);

  useEffect(() => {
    return () => {
      if (silentTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(silentTimerRef.current);
        silentTimerRef.current = null;
      }
    };
  }, []);

  const announceNewUnread = useCallback((rows: readonly NotificationSummary[]) => {
    if (!hasLoadedBaselineRef.current) {
      for (const row of rows) {
        seenIdsRef.current.add(row.id);
      }
      hasLoadedBaselineRef.current = true;
      return;
    }

    const newlyArrivedUnread = rows.filter(
      (row) => !row.readAt && !seenIdsRef.current.has(row.id),
    );
    for (const row of rows) {
      seenIdsRef.current.add(row.id);
    }
    const newest = newlyArrivedUnread[0];
    if (newest) {
      onNewUnreadRef.current?.(newest);
    }
  }, []);

  const fetchFirstPage = useCallback(
    async (options?: { silent?: boolean; overrideFilter?: NotificationFilter }) => {
      if (!apiClient.hasAuth()) {
        return;
      }
      const reqId = ++requestIdRef.current;
      const silent = options?.silent ?? false;
      const activeFilter = options?.overrideFilter ?? filterRef.current;
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const res = await apiClient.listNotifications({
          page: 1,
          limit: PAGE_LIMIT,
          unreadOnly: activeFilter === "unread" ? "true" : "false",
        });
        if (reqId !== requestIdRef.current) {
          return;
        }
        setNotifications(res.notifications);
        setUnreadCount(res.unreadCount);
        setPage(res.pagination.page);
        setTotalPages(res.pagination.totalPages);
        announceNewUnread(res.notifications);
      } catch (err) {
        if (!silent && reqId === requestIdRef.current) {
          setError(err instanceof Error ? err.message : "Failed to load notifications.");
        }
      } finally {
        if (!silent && reqId === requestIdRef.current) {
          setLoading(false);
        }
      }
    },
    [announceNewUnread, apiClient],
  );

  const refresh = useCallback(
    async (overrideFilter?: NotificationFilter) => {
      await fetchFirstPage({ silent: false, overrideFilter });
    },
    [fetchFirstPage],
  );

  const refreshSilent = useCallback(() => {
    if (!apiClient.hasAuth()) {
      return;
    }
    if (typeof window === "undefined") {
      void fetchFirstPage({ silent: true });
      return;
    }
    if (silentTimerRef.current !== null) {
      window.clearTimeout(silentTimerRef.current);
    }
    silentTimerRef.current = window.setTimeout(() => {
      silentTimerRef.current = null;
      void fetchFirstPage({ silent: true });
    }, SILENT_REFRESH_DEBOUNCE_MS);
  }, [apiClient, fetchFirstPage]);

  // Load notifications when auth becomes active or filter changes.
  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }
    let active = true;
    queueMicrotask(() => {
      if (active) {
        void fetchFirstPage({ silent: false });
      }
    });
    return () => {
      active = false;
    };
  }, [fetchFirstPage, filter, isAuthenticated]);

  // Refresh when the window regains focus / tab becomes visible.
  useEffect(() => {
    if (!isAuthenticated || typeof window === "undefined") {
      return;
    }
    const handleFocus = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      void fetchFirstPage({ silent: true });
    };
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleFocus);
    return () => {
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleFocus);
    };
  }, [fetchFirstPage, isAuthenticated]);

  // Fallback 30s poll ONLY when signed in and not connected to a board WebSocket.
  useEffect(() => {
    if (!isAuthenticated || realtimeConnected || typeof window === "undefined") {
      return;
    }
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      void fetchFirstPage({ silent: true });
    }, FALLBACK_POLL_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [fetchFirstPage, isAuthenticated, realtimeConnected]);

  const loadMore = useCallback(async () => {
    if (!apiClient.hasAuth() || loadingMore || page >= totalPages) {
      return;
    }
    const nextPage = page + 1;
    const reqId = requestIdRef.current;
    setLoadingMore(true);
    setError(null);
    try {
      const res = await apiClient.listNotifications({
        page: nextPage,
        limit: PAGE_LIMIT,
        unreadOnly: filterRef.current === "unread" ? "true" : "false",
      });
      if (reqId !== requestIdRef.current) {
        return;
      }
      setNotifications((prev) => {
        const existingIds = new Set(prev.map((item) => item.id));
        const appended = res.notifications.filter((item) => !existingIds.has(item.id));
        return [...prev, ...appended];
      });
      for (const row of res.notifications) {
        seenIdsRef.current.add(row.id);
      }
      setUnreadCount(res.unreadCount);
      setPage(res.pagination.page);
      setTotalPages(res.pagination.totalPages);
    } catch (err) {
      if (reqId === requestIdRef.current) {
        setError(err instanceof Error ? err.message : "Failed to load more notifications.");
      }
    } finally {
      setLoadingMore(false);
    }
  }, [apiClient, loadingMore, page, totalPages]);

  const markRead = useCallback(
    async (notificationId: string): Promise<NotificationSummary | null> => {
      if (!apiClient.hasAuth()) {
        return null;
      }
      setError(null);
      try {
        const res = await apiClient.markNotificationRead(notificationId);
        let wasUnread = false;
        setNotifications((prev) => {
          const found = prev.find((n) => n.id === notificationId);
          wasUnread = Boolean(found && !found.readAt);
          if (filterRef.current === "unread") {
            return prev.filter((n) => n.id !== notificationId);
          }
          return prev.map((n) => (n.id === notificationId ? res.notification : n));
        });
        if (wasUnread) {
          setUnreadCount((count) => Math.max(0, count - 1));
        }
        return res.notification;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to mark notification as read.");
        return null;
      }
    },
    [apiClient],
  );

  const markAllRead = useCallback(async (): Promise<boolean> => {
    if (!apiClient.hasAuth() || unreadCount === 0) {
      return false;
    }
    setError(null);
    try {
      await apiClient.markAllNotificationsRead();
      const nowIso = new Date().toISOString();
      setNotifications((prev) =>
        filterRef.current === "unread"
          ? []
          : prev.map((n) => (n.readAt ? n : { ...n, readAt: nowIso })),
      );
      setUnreadCount(0);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to mark all notifications as read.");
      return false;
    }
  }, [apiClient, unreadCount]);

  return {
    isAuthenticated,
    notifications,
    unreadCount,
    filter,
    setFilter,
    loading,
    loadingMore,
    error,
    hasMore: page < totalPages,
    refresh,
    refreshSilent,
    loadMore,
    markRead,
    markAllRead,
  };
}

export type NotificationsController = ReturnType<typeof useNotifications>;
