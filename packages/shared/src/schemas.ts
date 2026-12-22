import { z } from "zod";
import { BOARD_ROLES, MUTATION_SOURCES } from "./types.js";

export const entityIdSchema = z.string().min(1).max(128);

export const boardRoleSchema = z.enum(BOARD_ROLES);

export const mutationSourceSchema = z.enum(MUTATION_SOURCES);

export const boardTitleSchema = z.string().trim().min(1).max(120);

export const createBoardInputSchema = z.object({
  workspaceId: entityIdSchema,
  title: boardTitleSchema,
});

export type CreateBoardInput = z.infer<typeof createBoardInputSchema>;
