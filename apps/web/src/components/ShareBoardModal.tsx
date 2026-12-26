import type {
  BoardCollaboratorSummary,
  BoardEffectiveAccess,
  BoardGrantSummary,
  BoardRole,
  InvitationSummary,
  ShareLinkSummary,
} from "@mirro/shared";
import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { MirroApiClient } from "../api/mirro-api-client.js";
import { CloseIcon } from "./Icons.js";
import { OneTimeTokenBanner } from "./OneTimeTokenBanner.js";

export interface ShareBoardModalProps {
  readonly isOpen: boolean;
  readonly boardId: string | null;
  readonly boardTitle: string;
  readonly apiClient: MirroApiClient;
  readonly onClose: () => void;
  readonly onNotify: (tone: "info" | "success" | "warning" | "error", text: string) => void;
}

type ShareTab = "access" | "invitations" | "links";

const BOARD_ROLES: readonly BoardRole[] = ["VIEWER", "COMMENTER", "EDITOR"];
const EXPIRY_PRESETS = [
  { label: "24 hours", hours: 24 },
  { label: "7 days", hours: 168 },
  { label: "30 days", hours: 720 },
  { label: "90 days", hours: 2160 },
] as const;

function buildShareUrl(kind: "share" | "invite", token: string): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost:5173";
  return `${origin}/?${kind}=${encodeURIComponent(token)}`;
}

function formatSourceLabel(source: string): string {
  switch (source) {
    case "workspace_admin_override":
      return "Admin override";
    case "workspace_membership":
      return "Workspace";
    case "board_grant":
      return "Board grant";
    default:
      return source;
  }
}

export function ShareBoardModal({
  isOpen,
  boardId,
  boardTitle,
  apiClient,
  onClose,
  onNotify,
}: ShareBoardModalProps) {
  const [tab, setTab] = useState<ShareTab>("access");
  const [access, setAccess] = useState<BoardEffectiveAccess | null>(null);
  const [collaborators, setCollaborators] = useState<BoardCollaboratorSummary[]>([]);
  const [grants, setGrants] = useState<BoardGrantSummary[]>([]);
  const [invitations, setInvitations] = useState<InvitationSummary[]>([]);
  const [shareLinks, setShareLinks] = useState<ShareLinkSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmRestrict, setConfirmRestrict] = useState(false);

  // Grant form
  const [grantEmail, setGrantEmail] = useState("");
  const [grantRole, setGrantRole] = useState<BoardRole>("EDITOR");

  // Invite form
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<BoardRole>("COMMENTER");
  const [inviteExpiryHours, setInviteExpiryHours] = useState<number>(168);
  const [createdInviteUrl, setCreatedInviteUrl] = useState<string | null>(null);

  // Share link form
  const [linkRole, setLinkRole] = useState<BoardRole>("VIEWER");
  const [linkMaxUses, setLinkMaxUses] = useState<string>("");
  const [linkExpiresAt, setLinkExpiresAt] = useState<string>("");
  const [createdShareUrl, setCreatedShareUrl] = useState<string | null>(null);

  const perms = new Set(access?.effectivePermissions ?? []);
  const canShare = perms.has("board.share");
  const canInvite = perms.has("member.invite");
  const canAssignRole = perms.has("member.assign_role");
  const canRemoveMember = perms.has("member.remove");

  const loadData = useCallback(async () => {
    if (!isOpen || !boardId || !apiClient.hasAuth()) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [accessRes, collabRes] = await Promise.all([
        apiClient.getBoardAccess(boardId),
        apiClient.listBoardCollaborators(boardId),
      ]);
      setAccess(accessRes.access);
      setCollaborators(collabRes.collaborators);

      const p = new Set(accessRes.access.effectivePermissions);
      const tasks: Promise<unknown>[] = [];
      if (p.has("board.share") || p.has("member.assign_role")) {
        tasks.push(apiClient.listBoardGrants(boardId).then((r) => setGrants(r.grants)));
      } else {
        setGrants([]);
      }
      if (p.has("member.invite")) {
        tasks.push(
          apiClient.listBoardInvitations(boardId).then((r) => setInvitations(r.invitations)),
        );
      } else {
        setInvitations([]);
      }
      if (p.has("board.share")) {
        tasks.push(apiClient.listShareLinks(boardId).then((r) => setShareLinks(r.shareLinks)));
      } else {
        setShareLinks([]);
      }
      await Promise.all(tasks);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load sharing settings.");
    } finally {
      setLoading(false);
    }
  }, [apiClient, boardId, isOpen]);

  const handleClose = () => {
    setCreatedInviteUrl(null);
    setCreatedShareUrl(null);
    setConfirmRestrict(false);
    setError(null);
    onClose();
  };

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    let active = true;
    queueMicrotask(() => {
      if (active) {
        void loadData();
      }
    });
    return () => {
      active = false;
    };
  }, [isOpen, loadData]);

  if (!isOpen || !boardId) {
    return null;
  }

  const handleSetAccessMode = async (nextMode: "INHERIT" | "RESTRICTED") => {
    if (nextMode === "RESTRICTED" && access?.accessMode === "INHERIT" && !confirmRestrict) {
      setConfirmRestrict(true);
      return;
    }
    setConfirmRestrict(false);
    setError(null);
    try {
      await apiClient.updateBoardAccessMode(boardId, nextMode);
      onNotify(
        "info",
        nextMode === "RESTRICTED"
          ? "Board set to RESTRICTED. Active share links were revoked."
          : "Board set to INHERIT workspace access.",
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to change access mode.");
    }
  };

  const handleAddGrant = async (event: FormEvent) => {
    event.preventDefault();
    const email = grantEmail.trim();
    if (!email) return;
    setError(null);
    try {
      await apiClient.createBoardGrant(boardId, { email, roleCodes: [grantRole] });
      setGrantEmail("");
      onNotify("success", `Granted ${grantRole} access to ${email}`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to grant board access.");
    }
  };

  const handleUpdateGrantRole = async (grant: BoardGrantSummary, nextRole: BoardRole) => {
    setError(null);
    try {
      await apiClient.updateBoardGrantRoles(boardId, grant.id, [nextRole]);
      onNotify("success", `Updated ${grant.user.displayName} to ${nextRole}`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update grant role.");
    }
  };

  const handleRevokeGrant = async (grant: BoardGrantSummary) => {
    setError(null);
    try {
      await apiClient.revokeBoardGrant(boardId, grant.id);
      onNotify("info", `Revoked board grant for ${grant.user.displayName}`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke grant.");
    }
  };

  const handleCreateInvite = async (event: FormEvent) => {
    event.preventDefault();
    const email = inviteEmail.trim();
    if (!email) return;
    setError(null);
    try {
      const created = await apiClient.createBoardInvitation(boardId, {
        email,
        roleCode: inviteRole,
        expiresInHours: inviteExpiryHours,
      });
      setInviteEmail("");
      setCreatedInviteUrl(buildShareUrl("invite", created.token));
      onNotify("success", `Created invitation for ${email}`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create invitation.");
    }
  };

  const handleRevokeInvite = async (invitationId: string) => {
    setError(null);
    try {
      await apiClient.revokeBoardInvitation(boardId, invitationId);
      onNotify("info", "Invitation revoked");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke invitation.");
    }
  };

  const handleCreateShareLink = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      const parsedMaxUses = linkMaxUses.trim() ? Number(linkMaxUses.trim()) : null;
      if (parsedMaxUses !== null && (!Number.isInteger(parsedMaxUses) || parsedMaxUses <= 0)) {
        setError("Max uses must be a positive whole number.");
        return;
      }
      const isoExpiry = linkExpiresAt.trim() ? new Date(linkExpiresAt).toISOString() : null;
      const created = await apiClient.createShareLink(boardId, {
        roleCode: linkRole,
        expiresAt: isoExpiry,
        maxUses: parsedMaxUses,
      });
      setLinkMaxUses("");
      setLinkExpiresAt("");
      setCreatedShareUrl(buildShareUrl("share", created.token));
      onNotify("success", `Created ${linkRole} share link`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create share link.");
    }
  };

  const handleRevokeShareLink = async (shareLinkId: string) => {
    setError(null);
    try {
      await apiClient.revokeShareLink(boardId, shareLinkId);
      onNotify("info", "Share link revoked");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke share link.");
    }
  };

  const isRestricted = access?.accessMode === "RESTRICTED";

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          handleClose();
        }
      }}
    >
      <div
        className="shortcuts-modal server-boards-modal is-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="share-board-title"
      >
        <div className="shortcuts-modal-header">
          <div>
            <h2 id="share-board-title" className="shortcuts-modal-title">
              Share “{boardTitle}”
            </h2>
            <p className="shortcuts-modal-subtitle">
              Manage access visibility, explicit grants, email invitations, and share links.
            </p>
          </div>
          <button
            type="button"
            className="minimap-close-btn"
            aria-label="Close share dialog"
            onClick={handleClose}
          >
            <CloseIcon />
          </button>
        </div>

        {error && (
          <div className="server-error-banner" role="alert">
            {error}
          </div>
        )}

        <div className="server-tabs" role="tablist" aria-label="Share settings">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "access"}
            className={`server-tab ${tab === "access" ? "is-active" : ""}`}
            onClick={() => setTab("access")}
          >
            Access & Grants
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "invitations"}
            className={`server-tab ${tab === "invitations" ? "is-active" : ""}`}
            onClick={() => setTab("invitations")}
          >
            Invitations ({invitations.filter((i) => i.status === "PENDING").length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "links"}
            className={`server-tab ${tab === "links" ? "is-active" : ""}`}
            onClick={() => setTab("links")}
          >
            Share Links ({shareLinks.filter((l) => !l.revokedAt).length})
          </button>
        </div>

        {loading && !access ? (
          <p className="server-empty-text">Loading sharing settings…</p>
        ) : tab === "access" ? (
          <div className="share-modal-body">
            <div className="share-visibility-card">
              <div>
                <strong>Board visibility: {access?.accessMode ?? "—"}</strong>
                <p className="side-drawer-muted">
                  {isRestricted
                    ? "Only workspace owners/admins and explicitly granted users can access this board. Share links are disabled."
                    : "All workspace members inherit access and share links are allowed."}
                </p>
              </div>
              {canShare && (
                <div className="server-actions-row">
                  <button
                    type="button"
                    className={`server-btn-secondary ${!isRestricted ? "is-active-chip" : ""}`}
                    onClick={() => void handleSetAccessMode("INHERIT")}
                  >
                    Inherit
                  </button>
                  <button
                    type="button"
                    className={`server-btn-secondary ${isRestricted ? "is-active-chip" : ""} ${confirmRestrict ? "is-danger-outline" : ""}`}
                    onClick={() => void handleSetAccessMode("RESTRICTED")}
                  >
                    {confirmRestrict ? "Confirm revoke links & restrict?" : "Restricted"}
                  </button>
                </div>
              )}
            </div>

            {canInvite && (
              <form className="server-create-row" onSubmit={(e) => void handleAddGrant(e)}>
                <input
                  type="email"
                  className="server-input"
                  placeholder="Grant existing user by email…"
                  value={grantEmail}
                  onChange={(e) => setGrantEmail(e.target.value)}
                  required
                />
                <select
                  className="server-input server-select"
                  value={grantRole}
                  onChange={(e) => setGrantRole(e.target.value as BoardRole)}
                  aria-label="Grant role"
                >
                  {BOARD_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
                <button type="submit" className="server-btn-primary">
                  Grant access
                </button>
              </form>
            )}

            <div className="share-section-label">Collaborators ({collaborators.length})</div>
            <ul className="server-board-list">
              {collaborators.map((collab) => {
                const grantObj = collab.boardGrantId
                  ? grants.find((g) => g.id === collab.boardGrantId)
                  : undefined;
                return (
                  <li key={collab.user.id} className="server-board-row share-member-row">
                    <div className="share-member-info">
                      <span className="server-board-name">
                        {collab.user.displayName}{" "}
                        <span className="share-email">({collab.user.email})</span>
                      </span>
                      <span className="server-board-meta">
                        {collab.matchedSources.length > 0
                          ? collab.matchedSources.map(formatSourceLabel).join(" · ")
                          : "No active access"}
                        {collab.workspaceRoles.length > 0
                          ? ` · WS: ${collab.workspaceRoles.join(", ")}`
                          : ""}
                      </span>
                    </div>
                    <div className="server-board-actions">
                      {grantObj && canAssignRole ? (
                        <select
                          className="server-input server-move-select"
                          aria-label={`Role for ${collab.user.displayName}`}
                          value={grantObj.roleCodes[0] ?? "VIEWER"}
                          onChange={(e) =>
                            void handleUpdateGrantRole(grantObj, e.target.value as BoardRole)
                          }
                        >
                          {BOARD_ROLES.map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                      ) : collab.boardGrantRoles.length > 0 ? (
                        <span className="template-category-pill">
                          {collab.boardGrantRoles.join(", ")}
                        </span>
                      ) : null}
                      {grantObj && canRemoveMember && (
                        <button
                          type="button"
                          className="server-btn-secondary is-danger-outline"
                          onClick={() => void handleRevokeGrant(grantObj)}
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : tab === "invitations" ? (
          <div className="share-modal-body">
            {createdInviteUrl && (
              <OneTimeTokenBanner
                label="Board invitation link created"
                url={createdInviteUrl}
                onDismiss={() => setCreatedInviteUrl(null)}
              />
            )}
            {canInvite ? (
              <form className="server-create-row" onSubmit={(e) => void handleCreateInvite(e)}>
                <input
                  type="email"
                  className="server-input"
                  placeholder="Invitee email address…"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  required
                />
                <select
                  className="server-input server-select"
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as BoardRole)}
                  aria-label="Invitation role"
                >
                  {BOARD_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
                <select
                  className="server-input server-select"
                  value={inviteExpiryHours}
                  onChange={(e) => setInviteExpiryHours(Number(e.target.value))}
                  aria-label="Invitation expiry"
                >
                  {EXPIRY_PRESETS.map((p) => (
                    <option key={p.hours} value={p.hours}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <button type="submit" className="server-btn-primary">
                  Invite
                </button>
              </form>
            ) : (
              <p className="side-drawer-muted">You do not have permission to invite collaborators.</p>
            )}

            {invitations.length === 0 ? (
              <p className="server-empty-text">No board invitations yet.</p>
            ) : (
              <ul className="server-board-list">
                {invitations.map((inv) => (
                  <li key={inv.id} className="server-board-row share-member-row">
                    <div className="share-member-info">
                      <span className="server-board-name">{inv.email}</span>
                      <span className="server-board-meta">
                        {inv.roleCode} · {inv.status} · Expires{" "}
                        {new Date(inv.expiresAt).toLocaleDateString()}
                      </span>
                    </div>
                    {canInvite && inv.status === "PENDING" && (
                      <button
                        type="button"
                        className="server-btn-secondary is-danger-outline"
                        onClick={() => void handleRevokeInvite(inv.id)}
                      >
                        Revoke
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <div className="share-modal-body">
            {createdShareUrl && (
              <OneTimeTokenBanner
                label="Shareable board link created"
                url={createdShareUrl}
                onDismiss={() => setCreatedShareUrl(null)}
              />
            )}
            {isRestricted ? (
              <div className="server-migration-banner">
                <span>
                  Share links are disabled while this board is <strong>RESTRICTED</strong>.
                </span>
                {canShare && (
                  <button
                    type="button"
                    className="server-btn-primary"
                    onClick={() => void handleSetAccessMode("INHERIT")}
                  >
                    Switch to Inherit
                  </button>
                )}
              </div>
            ) : !canShare ? (
              <p className="side-drawer-muted">
                You need workspace Owner or Admin permissions to manage share links.
              </p>
            ) : (
              <form className="server-create-row share-link-form" onSubmit={(e) => void handleCreateShareLink(e)}>
                <select
                  className="server-input server-select"
                  value={linkRole}
                  onChange={(e) => setLinkRole(e.target.value as BoardRole)}
                  aria-label="Share link role"
                >
                  {BOARD_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {r === "VIEWER" ? "Viewer (read-only)" : r}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={1}
                  className="server-input server-max-uses-input"
                  placeholder="Max uses (optional)"
                  value={linkMaxUses}
                  onChange={(e) => setLinkMaxUses(e.target.value)}
                />
                <input
                  type="datetime-local"
                  className="server-input"
                  aria-label="Expiry date (optional)"
                  value={linkExpiresAt}
                  onChange={(e) => setLinkExpiresAt(e.target.value)}
                />
                <button type="submit" className="server-btn-primary">
                  Create link
                </button>
              </form>
            )}

            {shareLinks.length === 0 ? (
              <p className="server-empty-text">No share links created yet.</p>
            ) : (
              <ul className="server-board-list">
                {shareLinks.map((link) => (
                  <li key={link.id} className="server-board-row share-member-row">
                    <div className="share-member-info">
                      <span className="server-board-name">
                        {link.roleCode} link{" "}
                        <span className="template-category-pill">
                          {link.revokedAt ? "Revoked" : "Active"}
                        </span>
                      </span>
                      <span className="server-board-meta">
                        Uses: {link.useCount}
                        {link.maxUses ? ` / ${link.maxUses}` : " (unlimited)"} ·{" "}
                        {link.expiresAt
                          ? `Expires ${new Date(link.expiresAt).toLocaleString()}`
                          : "No expiry"}
                      </span>
                    </div>
                    {canShare && !link.revokedAt && (
                      <button
                        type="button"
                        className="server-btn-secondary is-danger-outline"
                        onClick={() => void handleRevokeShareLink(link.id)}
                      >
                        Revoke
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
