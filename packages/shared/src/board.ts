import { z } from "zod";

export const BoardObjectTypeSchema = z.enum(["sticky_note", "shape", "text", "connector", "frame"]);
export type BoardObjectType = z.infer<typeof BoardObjectTypeSchema>;

export const BaseBoardObjectSchema = z.object({
  id: z.string().min(1),
  type: BoardObjectTypeSchema,
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
  updatedAt: z.string().datetime(),
  updatedBy: z.string().min(1),
});
export type BaseBoardObject = z.infer<typeof BaseBoardObjectSchema>;

export const HealthResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.string().min(1),
  timestamp: z.string().datetime(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
