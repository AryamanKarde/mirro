import { z } from "zod";

/**
 * Automated evaluation & simplified board-object REST API contracts.
 * Shapes must stay exact — do not add extra internal metadata properties.
 */
export const EvalObjectTypeSchema = z.enum([
  "sticky",
  "rect",
  "ellipse",
  "text",
  "connector",
  "frame",
]);
export type EvalObjectType = z.infer<typeof EvalObjectTypeSchema>;

export const EvalObjectSchema = z
  .object({
    id: z.string().min(1),
    type: EvalObjectTypeSchema,
    x: z.number().finite(),
    y: z.number().finite(),
    w: z.number().finite().positive(),
    h: z.number().finite().positive(),
    text: z.string(),
  })
  .strict();
export type EvalObject = z.infer<typeof EvalObjectSchema>;

export const EvalObjectsResponseSchema = z
  .object({
    objects: z.array(EvalObjectSchema),
  })
  .strict();
export type EvalObjectsResponse = z.infer<typeof EvalObjectsResponseSchema>;

export const CreateEvalObjectRequestSchema = z
  .object({
    type: EvalObjectTypeSchema,
    x: z.number().finite(),
    y: z.number().finite(),
    w: z.number().finite().positive(),
    h: z.number().finite().positive(),
    text: z.string().optional().default(""),
  })
  .strict();
export type CreateEvalObjectRequest = z.infer<typeof CreateEvalObjectRequestSchema>;

export const CreateEvalObjectResponseSchema = z
  .object({
    id: z.string().min(1),
  })
  .strict();
export type CreateEvalObjectResponse = z.infer<typeof CreateEvalObjectResponseSchema>;

export const UpdateEvalObjectRequestSchema = z
  .object({
    type: EvalObjectTypeSchema.optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    w: z.number().finite().positive().optional(),
    h: z.number().finite().positive().optional(),
    text: z.string().optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.type !== undefined ||
      data.x !== undefined ||
      data.y !== undefined ||
      data.w !== undefined ||
      data.h !== undefined ||
      data.text !== undefined,
    { message: "Provide at least one object field to update" },
  );
export type UpdateEvalObjectRequest = z.infer<typeof UpdateEvalObjectRequestSchema>;

export const EvalSessionResponseSchema = z
  .object({
    board_id: z.string().min(1),
    owner_token: z.string().min(1),
    editor_token: z.string().min(1),
    commenter_token: z.string().min(1),
    viewer_token: z.string().min(1),
  })
  .strict();
export type EvalSessionResponse = z.infer<typeof EvalSessionResponseSchema>;
