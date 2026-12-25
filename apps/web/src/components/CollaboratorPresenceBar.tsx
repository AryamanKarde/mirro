import type { CollaboratorState } from "@mirro/shared";
import { memo } from "react";

export interface CollaboratorPresenceBarProps {
  readonly collaborators: readonly CollaboratorState[];
  readonly maxVisible?: number;
}

function getInitials(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return "?";
  }
  if (parts.length === 1) {
    return parts[0]!.slice(0, 2).toUpperCase();
  }
  return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
}

/**
 * Compact avatar stack rendered inside TopToolbar showing live collaborators
 * currently connected to the board via Yjs Awareness.
 */
function CollaboratorPresenceBarComponent({
  collaborators,
  maxVisible = 4,
}: CollaboratorPresenceBarProps) {
  if (collaborators.length === 0) {
    return null;
  }

  // Deduplicate by user id in case one user has multiple tabs open.
  const uniqueUsers = new Map<string, CollaboratorState["user"]>();
  for (const entry of collaborators) {
    uniqueUsers.set(entry.user.id, entry.user);
  }
  const users = Array.from(uniqueUsers.values());
  const visible = users.slice(0, maxVisible);
  const overflow = users.length - visible.length;

  return (
    <div
      className="presence-bar"
      role="group"
      aria-label={`${users.length} ${users.length === 1 ? "collaborator" : "collaborators"} online`}
    >
      {visible.map((user) => (
        <span
          key={user.id}
          className="presence-avatar"
          style={{ backgroundColor: user.color }}
          title={user.displayName}
          aria-label={user.displayName}
        >
          {getInitials(user.displayName)}
        </span>
      ))}
      {overflow > 0 && (
        <span
          className="presence-avatar presence-avatar-overflow"
          title={`${overflow} more online`}
        >
          +{overflow}
        </span>
      )}
    </div>
  );
}

export const CollaboratorPresenceBar = memo(CollaboratorPresenceBarComponent);
