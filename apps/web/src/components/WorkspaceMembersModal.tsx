import type {
  InvitationSummary,
  WorkspaceMemberSummary,
  WorkspaceRole,
  WorkspaceSummary,
} from "@mirro/shared";
import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { MirroApiClient } from "../api/mirro-api-client.js";
import { CloseIcon } from "./Icons.js";
import { OneTimeTokenBanner } from "./OneTimeTokenBanner.js";

export interface WorkspaceMembersModalProps {
  readonly isOpen: boolean;
  readonly workspace: WorkspaceSummary | null;
  readonly apiClient: MirroApiClient;
  readonly onClose: () => void;
  readonly onNotify: (tone: "info" | "success" | "warning" | "error", text: string) => void;
}

type MembersTab = "members" | "invitations";

const WORKSPACE_ROLES: readonly WorkspaceRole[] = [
  "VIEWER",
  "COMMENTER",
  "EDITOR",
  "ADMIN",
  "OWNER",
];

function buildInviteUrl(token: string): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost:5173";
  return `${origin}/?invite=${encodeURIComponent(token)}`;
}

export function WorkspaceMembersModal({
  isOpen,
  workspace,
  apiClient,
  onClose,
  onNotify,
}: WorkspaceMembersModalProps) {
  const [tab, setTab] = useState<MembersTab>("members");
  const [members, setMembers] = useState<WorkspaceMemberSummary[]>([]);
  const [invitations, setInvitations] = useState<InvitationSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  // Add member form
  const [memberEmail, setMemberEmail] = useState("");
  const [memberRole, setMemberRole] = useState<WorkspaceRole>("EDITOR");

  // Invite form
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<WorkspaceRole>("EDITOR");
  const [inviteExpiryHours, setInviteExpiryHours] = useState(168);
  const [createdInviteUrl, setCreatedInviteUrl] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!isOpen || !workspace || !apiClient.hasAuth()) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const memRes = await apiClient.listWorkspaceMembers(workspace.id);
      setMembers(memRes.members);
      try {
        const invRes = await apiClient.listWorkspaceInvitations(workspace.id);
        setInvitations(invRes.invitations);
      } catch {
        // Non-admin members may not be permitted to list invitations
        setInvitations([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load workspace members.");
    } finally {
      setLoading(false);
    }
  }, [apiClient, isOpen, workspace]);

  const handleClose = () => {
    setCreatedInviteUrl(null);
    setConfirmRemoveId(null);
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

  if (!isOpen || !workspace) {
    return null;
  }

  const handleAddMember = async (event: FormEvent) => {
    event.preventDefault();
    const email = memberEmail.trim();
    if (!email) return;
    setError(null);
    try {
      await apiClient.addWorkspaceMember(workspace.id, { email, roleCodes: [memberRole] });
      setMemberEmail("");
      onNotify("success", `Added ${email} as ${memberRole}`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add member.");
    }
  };

  const handleChangeRole = async (member: WorkspaceMemberSummary, role: WorkspaceRole) => {
    setError(null);
    try {
      await apiClient.updateWorkspaceMemberRoles(workspace.id, member.id, [role]);
      onNotify("success", `Updated ${member.user.displayName} to ${role}`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update member role.");
    }
  };

  const handleRemoveMember = async (member: WorkspaceMemberSummary) => {
    if (confirmRemoveId !== member.id) {
      setConfirmRemoveId(member.id);
      return;
    }
    setError(null);
    try {
      await apiClient.removeWorkspaceMember(workspace.id, member.id);
      setConfirmRemoveId(null);
      onNotify("info", `Removed ${member.user.displayName} from ${workspace.name}`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to remove member.");
    }
  };

  const handleCreateInvite = async (event: FormEvent) => {
    event.preventDefault();
    const email = inviteEmail.trim();
    if (!email) return;
    setError(null);
    try {
      const created = await apiClient.createWorkspaceInvitation(workspace.id, {
        email,
        roleCode: inviteRole,
        expiresInHours: inviteExpiryHours,
      });
      setInviteEmail("");
      setCreatedInviteUrl(buildInviteUrl(created.token));
      onNotify("success", `Invited ${email} to ${workspace.name}`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send workspace invitation.");
    }
  };

  const handleRevokeInvite = async (invitationId: string) => {
    setError(null);
    try {
      await apiClient.revokeWorkspaceInvitation(workspace.id, invitationId);
      onNotify("info", "Invitation revoked");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke invitation.");
    }
  };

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
        aria-labelledby="ws-members-title"
      >
        <div className="shortcuts-modal-header">
          <div>
            <h2 id="ws-members-title" className="shortcuts-modal-title">
              Members — {workspace.name}
            </h2>
            <p className="shortcuts-modal-subtitle">
              Add existing users, manage workspace roles, or send invitation links.
            </p>
          </div>
          <button
            type="button"
            className="minimap-close-btn"
            aria-label="Close workspace members"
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

        <div className="server-tabs" role="tablist" aria-label="Workspace access tabs">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "members"}
            className={`server-tab ${tab === "members" ? "is-active" : ""}`}
            onClick={() => setTab("members")}
          >
            Members ({members.length})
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
        </div>

        {loading && members.length === 0 ? (
          <p className="server-empty-text">Loading members…</p>
        ) : tab === "members" ? (
          <div className="share-modal-body">
            <form className="server-create-row" onSubmit={(e) => void handleAddMember(e)}>
              <input
                type="email"
                className="server-input"
                placeholder="Add existing user by email…"
                value={memberEmail}
                onChange={(e) => setMemberEmail(e.target.value)}
                required
              />
              <select
                className="server-input server-select"
                value={memberRole}
                onChange={(e) => setMemberRole(e.target.value as WorkspaceRole)}
                aria-label="Member role"
              >
                {WORKSPACE_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              <button type="submit" className="server-btn-primary">
                Add member
              </button>
            </form>

            <ul className="server-board-list">
              {members.map((member) => (
                <li key={member.id} className="server-board-row share-member-row">
                  <div className="share-member-info">
                    <span className="server-board-name">
                      {member.user.displayName}{" "}
                      <span className="share-email">({member.user.email})</span>
                    </span>
                    <span className="server-board-meta">
                      Roles: {member.roleCodes.join(", ")}
                    </span>
                  </div>
                  <div className="server-board-actions">
                    <select
                      className="server-input server-move-select"
                      aria-label={`Role for ${member.user.displayName}`}
                      value={member.roleCodes[0] ?? "VIEWER"}
                      onChange={(e) =>
                        void handleChangeRole(member, e.target.value as WorkspaceRole)
                      }
                    >
                      {WORKSPACE_ROLES.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className={`server-btn-secondary ${confirmRemoveId === member.id ? "is-danger-outline" : ""}`}
                      onClick={() => void handleRemoveMember(member)}
                    >
                      {confirmRemoveId === member.id ? "Confirm" : "Remove"}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="share-modal-body">
            {createdInviteUrl && (
              <OneTimeTokenBanner
                label="Workspace invitation link created"
                url={createdInviteUrl}
                onDismiss={() => setCreatedInviteUrl(null)}
              />
            )}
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
                onChange={(e) => setInviteRole(e.target.value as WorkspaceRole)}
                aria-label="Workspace invitation role"
              >
                {WORKSPACE_ROLES.map((r) => (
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
                <option value={24}>24 hours</option>
                <option value={168}>7 days</option>
                <option value={720}>30 days</option>
                <option value={2160}>90 days</option>
              </select>
              <button type="submit" className="server-btn-primary">
                Invite
              </button>
            </form>

            {invitations.length === 0 ? (
              <p className="server-empty-text">No workspace invitations yet.</p>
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
                    {inv.status === "PENDING" && (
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
        )}
      </div>
    </div>
  );
}
