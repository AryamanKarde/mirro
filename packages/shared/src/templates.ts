import { z } from "zod";

export const BoardTemplateIdSchema = z.enum([
  "retrospective",
  "brainstorming",
  "mind_map",
  "user_journey",
  "system_design",
  "kanban",
]);
export type BoardTemplateId = z.infer<typeof BoardTemplateIdSchema>;
export const BOARD_TEMPLATE_IDS = BoardTemplateIdSchema.options;

export const BoardTemplateCategorySchema = z.enum([
  "Agile",
  "Ideation",
  "Strategy",
  "Architecture",
]);
export type BoardTemplateCategory = z.infer<typeof BoardTemplateCategorySchema>;

export const BoardTemplateSummarySchema = z.object({
  id: BoardTemplateIdSchema,
  name: z.string().min(1),
  description: z.string().min(1),
  category: BoardTemplateCategorySchema,
  defaultTitle: z.string().min(1),
  objectCount: z.number().int().positive(),
  accentColor: z.string().min(1),
});
export type BoardTemplateSummary = z.infer<typeof BoardTemplateSummarySchema>;

export const ApplyTemplateRequestSchema = z.object({
  templateId: BoardTemplateIdSchema,
  mode: z.enum(["append", "replace"]).default("append"),
  offsetX: z.number().finite().default(0),
  offsetY: z.number().finite().default(0),
});
export type ApplyTemplateRequest = z.infer<typeof ApplyTemplateRequestSchema>;
