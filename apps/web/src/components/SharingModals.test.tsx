import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createMirroApiClient } from "../api/mirro-api-client.js";
import { AcceptInviteDialog } from "./AcceptInviteDialog.js";
import { OneTimeTokenBanner } from "./OneTimeTokenBanner.js";
import { ShareBoardModal } from "./ShareBoardModal.js";
import { WorkspaceMembersModal } from "./WorkspaceMembersModal.js";

describe("Sharing, invitations, and member management UI", () => {
  it("isolates board-scoped guest share tokens without overwriting user access tokens and skips refresh", async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    const client = createMirroApiClient({
      baseUrl: "http://example.test",
      tokenStorage: null,
      fetchImpl: async (input, init) => {
        const headers = new Headers(init?.headers);
        calls.push({ url: String(input), auth: headers.get("Authorization") });
        return new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "No" } }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      },
    });

    client.setAccessToken("user-jwt-token");
    client.setShareToken("shared-board-1", "guest-board-jwt");

    expect(client.getAccessToken()).toBe("user-jwt-token");
    expect(client.hasShareTokenForBoard("shared-board-1")).toBe(true);
    expect(client.hasShareTokenForBoard("other-board")).toBe(false);

    await expect(client.getBoardDocument("shared-board-1")).rejects.toThrow();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.auth).toBe("Bearer guest-board-jwt");
    // Must not attempt /api/auth/refresh when using guest share token
    expect(calls.some((c) => c.url.includes("/api/auth/refresh"))).toBe(false);
    // User token stays intact
    expect(client.getAccessToken()).toBe("user-jwt-token");
  });

  it("renders OneTimeTokenBanner, ShareBoardModal, WorkspaceMembersModal, and AcceptInviteDialog", () => {
    const mockClient = createMirroApiClient({ tokenStorage: null });

    const bannerHtml = renderToStaticMarkup(
      <OneTimeTokenBanner
        label="Shareable board link created"
        url="http://localhost:5173/?share=secret-token"
        onDismiss={vi.fn()}
      />,
    );
    expect(bannerHtml).toContain("shown only once");
    expect(bannerHtml).toContain("secret-token");
    expect(bannerHtml).toContain("Copy link");

    const shareHtml = renderToStaticMarkup(
      <ShareBoardModal
        isOpen
        boardId="board-1"
        boardTitle="Product Roadmap"
        apiClient={mockClient}
        onClose={vi.fn()}
        onNotify={vi.fn()}
      />,
    );
    expect(shareHtml).toContain("Access &amp; Grants");
    expect(shareHtml).toContain("Invitations");
    expect(shareHtml).toContain("Share Links");

    const wsHtml = renderToStaticMarkup(
      <WorkspaceMembersModal
        isOpen
        workspace={{
          id: "ws-1",
          name: "Core Team",
          slug: "core-team",
          createdAt: "2026-12-25T00:00:00.000Z",
          updatedAt: "2026-12-25T00:00:00.000Z",
        }}
        apiClient={mockClient}
        onClose={vi.fn()}
        onNotify={vi.fn()}
      />,
    );
    expect(wsHtml).toContain("Members — Core Team");
    expect(wsHtml).toContain("Invitations");

    const acceptHtml = renderToStaticMarkup(
      <AcceptInviteDialog
        token="invite-tok"
        apiClient={mockClient}
        onClose={vi.fn()}
        onAccepted={vi.fn()}
        onNotify={vi.fn()}
      />,
    );
    expect(acceptHtml).toContain("Accept invitation");
  });
});
