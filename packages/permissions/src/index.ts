import type { BoardRole } from "@mirro/shared";

export type BoardAction =
  "board:read" | "board:comment" | "board:write" | "board:delete" | "board:manage_members";

const ROLE_ACTIONS: Readonly<Record<BoardRole, ReadonlySet<BoardAction>>> = {
  OWNER: new Set([
    "board:read",
    "board:comment",
    "board:write",
    "board:delete",
    "board:manage_members",
  ]),
  EDITOR: new Set(["board:read", "board:comment", "board:write"]),
  COMMENTER: new Set(["board:read", "board:comment"]),
  VIEWER: new Set(["board:read"]),
};

/**
 * Shared authorization check used by both API and realtime services.
 * Always enforce server-side; never rely on client-provided roles.
 */
export function canPerformBoardAction(role: BoardRole, action: BoardAction): boolean {
  return ROLE_ACTIONS[role].has(action);
}

export function getAllowedActions(role: BoardRole): readonly BoardAction[] {
  return Array.from(ROLE_ACTIONS[role]);
}
