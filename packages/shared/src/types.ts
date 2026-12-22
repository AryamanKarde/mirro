export const BOARD_ROLES = ["owner", "editor", "commenter", "viewer"] as const;
export type BoardRole = (typeof BOARD_ROLES)[number];

export const MUTATION_SOURCES = ["browser", "api", "ai"] as const;
export type MutationSource = (typeof MUTATION_SOURCES)[number];

export type EntityId = string;

export interface ApiHealthResponse {
  status: "ok";
  service: string;
  timestamp: string;
  uptimeSeconds: number;
}

export interface BoardSummary {
  id: EntityId;
  workspaceId: EntityId;
  title: string;
  createdAt: string;
  updatedAt: string;
}
