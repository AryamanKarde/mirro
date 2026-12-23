import { DEFAULT_VIEWPORT } from "@mirro/canvas-engine";
import { BOARD_DOC_KEYS } from "@mirro/crdt";
import { BOARD_ROLES } from "@mirro/shared";
import { Card, StatusBadge } from "@mirro/ui";
import { useEffect, useState } from "react";

type ApiStatus = "checking" | "online" | "offline";

const apiUrl = import.meta.env.VITE_API_URL ?? "http://localhost:4000";
const realtimeUrl = import.meta.env.VITE_REALTIME_URL ?? "ws://localhost:4001";

export function App() {
  const [apiStatus, setApiStatus] = useState<ApiStatus>("checking");

  useEffect(() => {
    const controller = new AbortController();

    fetch(`${apiUrl}/health`, { signal: controller.signal })
      .then((res) => setApiStatus(res.ok ? "online" : "offline"))
      .catch(() => {
        if (!controller.signal.aborted) {
          setApiStatus("offline");
        }
      });

    return () => controller.abort();
  }, []);

  const badgeTone =
    apiStatus === "online" ? "success" : apiStatus === "offline" ? "warning" : "neutral";
  const badgeLabel =
    apiStatus === "online"
      ? "API online"
      : apiStatus === "offline"
        ? "API unreachable"
        : "Checking API...";

  return (
    <main
      style={{
        maxWidth: "880px",
        margin: "0 auto",
        padding: "56px 24px",
      }}
    >
      <header style={{ marginBottom: "32px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "12px", marginBottom: "10px" }}>
          <h1 style={{ margin: 0, fontSize: "32px", letterSpacing: "-0.02em" }}>Mirro</h1>
          <StatusBadge label="Scaffold" tone="neutral" />
          <StatusBadge label={badgeLabel} tone={badgeTone} />
        </div>
        <p style={{ margin: 0, color: "#475569", fontSize: "16px", lineHeight: 1.6 }}>
          Real-time collaborative infinite whiteboard monorepo foundation. Product features are not
          implemented yet.
        </p>
      </header>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
          gap: "16px",
        }}
      >
        <Card title="Service Endpoints">
          <p style={{ margin: "0 0 8px" }}>
            API: <code>{apiUrl}</code>
          </p>
          <p style={{ margin: 0 }}>
            Realtime: <code>{realtimeUrl}</code>
          </p>
        </Card>

        <Card title="Shared Packages Linked">
          <p style={{ margin: "0 0 8px" }}>
            Roles: <code>{BOARD_ROLES.join(", ")}</code>
          </p>
          <p style={{ margin: "0 0 8px" }}>
            CRDT roots: <code>{Object.values(BOARD_DOC_KEYS).join(", ")}</code>
          </p>
          <p style={{ margin: 0 }}>
            Default zoom: <code>{DEFAULT_VIEWPORT.zoom}x</code>
          </p>
        </Card>

        <Card title="Next Milestones">
          <p style={{ margin: 0 }}>
            Authentication, server-side RBAC enforcement, Yjs persistence, infinite canvas
            interactions, and asynchronous AI jobs will build on top of this foundation.
          </p>
        </Card>
      </div>
    </main>
  );
}
