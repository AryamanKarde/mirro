import type { RealtimeConnectionStatus } from "@mirro/shared";
import { useEffect, useState } from "react";

export type ConnectivityFlag = "online" | "reconnecting" | "offline";

export interface NetworkStatusResult {
  readonly browserOnline: boolean;
  readonly status: ConnectivityFlag;
  readonly label: string;
  readonly detail: string;
}

/**
 * Tracks browser online/offline state via `navigator.onLine` and window
 * `online`/`offline` events, combined with the live WebSocket collaboration
 * status when editing a server board.
 */
export function useNetworkStatus(
  isServerBoard: boolean,
  realtimeStatus: RealtimeConnectionStatus,
): NetworkStatusResult {
  const [browserOnline, setBrowserOnline] = useState<boolean>(() =>
    typeof navigator === "undefined" ? true : navigator.onLine,
  );

  useEffect(() => {
    const handleOnline = () => setBrowserOnline(true);
    const handleOffline = () => setBrowserOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  if (!browserOnline) {
    return {
      browserOnline: false,
      status: "offline",
      label: "Offline",
      detail: isServerBoard
        ? "No internet connection. Edits are saved locally and will sync when you reconnect."
        : "Browser is offline. Local board edits are still saved in this browser.",
    };
  }

  if (isServerBoard) {
    if (realtimeStatus === "offline" || realtimeStatus === "error") {
      return {
        browserOnline: true,
        status: "offline",
        label: "Offline",
        detail: "Disconnected from collaboration server. Edits are queued locally.",
      };
    }
    if (realtimeStatus === "reconnecting" || realtimeStatus === "connecting") {
      return {
        browserOnline: true,
        status: "reconnecting",
        label: "Reconnecting…",
        detail: "Reconnecting to the live collaboration server…",
      };
    }
  }

  return {
    browserOnline: true,
    status: "online",
    label: "Online",
    detail: isServerBoard
      ? "Connected to the live collaboration server."
      : "Online — editing local board.",
  };
}
