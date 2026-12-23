import { z } from "zod";

export const BoardRoleSchema = z.enum(["OWNER", "EDITOR", "COMMENTER", "VIEWER"]);
export type BoardRole = z.infer<typeof BoardRoleSchema>;

export const BOARD_ROLES = BoardRoleSchema.options;
