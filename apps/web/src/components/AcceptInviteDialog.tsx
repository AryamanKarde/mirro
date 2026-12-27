import type { InvitationSummary } from "@mirro/shared";
import { useState } from "react";
import type { MirroApiClient } from "../api/mirro-api-client.js";
import { CloseIcon } from "./Icons.js";

export interface AcceptInviteDialogProps {
  readonly token: string | null;
  readonly apiClient: MirroApiClient;
  readonly onClose: () => void;
  readonly onAccepted: (invitation: InvitationSummary) => void;
  readonly onNotify: (tone: "info" | "success" | "warning" | "error", text: string) => void;
}

export function AcceptInviteDialog({
  token,
  apiClient,
  onClose,
  onAccepted,
  onNotify,
}: AcceptInviteDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!token) {
    return null;
  }

  const handleAccept = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.acceptInvitationByToken(token);
      onNotify(
        "success",
        res.invitation.targetType === "BOARD"
          ? `Joined board "${res.invitation.boardTitle ?? "board"}"`
          : `Joined workspace "${res.invitation.workspaceName ?? "workspace"}"`,
      );
      onAccepted(res.invitation);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not accept invitation. Verify you are signed in with the invited email.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="shortcuts-modal accept-invite-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="accept-invite-title"
      >
        <div className="shortcuts-modal-header">
          <div>
            <h2 id="accept-invite-title" className="shortcuts-modal-title">
              Accept invitation
            </h2>
            <p className="shortcuts-modal-subtitle">
              You opened a Mirro invitation link. Accept it to join with your signed-in account.
            </p>
          </div>
          <button
            type="button"
            className="minimap-close-btn"
            aria-label="Close invitation dialog"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        {error && (
          <div className="server-error-banner" role="alert">
            {error}
          </div>
        )}

        <div className="server-actions-row accept-invite-actions">
          <button
            type="button"
            className="server-btn-primary"
            disabled={busy}
            onClick={() => void handleAccept()}
          >
            {busy ? "Accepting…" : "Accept invitation"}
          </button>
          <button type="button" className="server-btn-secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
