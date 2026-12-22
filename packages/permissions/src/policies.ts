import type { BoardRole } from "@mirro/shared";

export const BOARD_ACTIONS = [
  "board:read",
  "board:comment",
  "board:edit",
  "board:share",
  "board:delete",
] as const;

export type BoardAction = (typeof BOARD_ACTIONS)[number];

/**
 * Centralized RBAC policy matrix shared between the HTTP API and Realtime service.
 */
const ROLE_PERMISSIONS: Record<BoardRole, readonly BoardAction[]> = {
  owner: ["board:read", "board:comment", "board:edit", "board:share", "board:delete"],
  editor: ["board:read", "board:comment", "board:edit"],
  commenter: ["board:read", "board:comment"],
  viewer: ["board:read"],
};

export function canPerformBoardAction(role: BoardRole, action: BoardAction): boolean {
  return ROLE_PERMISSIONS[role].includes(action);
}

export function getAllowedBoardActions(role: BoardRole): readonly BoardAction[] {
  return ROLE_PERMISSIONS[role];
}
