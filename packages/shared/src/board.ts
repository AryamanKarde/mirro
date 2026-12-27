import { z } from "zod";

export const PointSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});
export type Point2D = z.infer<typeof PointSchema>;

export const BoardObjectTypeSchema = z.enum(["sticky_note", "shape", "text", "connector", "frame"]);
export type BoardObjectType = z.infer<typeof BoardObjectTypeSchema>;

export const ShapeKindSchema = z.enum(["rectangle", "rounded_rectangle", "ellipse", "diamond"]);
export type ShapeKind = z.infer<typeof ShapeKindSchema>;

export const TextAlignSchema = z.enum(["left", "center", "right"]);
export type TextAlign = z.infer<typeof TextAlignSchema>;

export const FontWeightSchema = z.enum(["normal", "bold"]);
export type FontWeight = z.infer<typeof FontWeightSchema>;

export const FontStyleSchema = z.enum(["normal", "italic"]);
export type FontStyle = z.infer<typeof FontStyleSchema>;

export const ConnectorArrowStyleSchema = z.enum(["none", "arrow", "open_arrow"]);
export type ConnectorArrowStyle = z.infer<typeof ConnectorArrowStyleSchema>;

export const ConnectorLineStyleSchema = z.enum(["solid", "dashed"]);
export type ConnectorLineStyle = z.infer<typeof ConnectorLineStyleSchema>;

export const ConnectorAnchorSideSchema = z.enum(["top", "right", "bottom", "left"]);
export type ConnectorAnchorSide = z.infer<typeof ConnectorAnchorSideSchema>;

export const ConnectorAnchorSchema = z.object({
  mode: z.enum(["auto", "fixed"]),
  /** Normalized coordinates (0..1) in the target object's unrotated local frame. */
  rx: z.number().finite().min(0).max(1),
  ry: z.number().finite().min(0).max(1),
  side: ConnectorAnchorSideSchema.optional(),
});
export type ConnectorAnchor = z.infer<typeof ConnectorAnchorSchema>;

export const ConnectorRouteTypeSchema = z.enum(["straight", "orthogonal", "curved"]);
export type ConnectorRouteType = z.infer<typeof ConnectorRouteTypeSchema>;

export const BaseBoardObjectSchema = z.object({
  id: z.string().min(1),
  type: BoardObjectTypeSchema,
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
  zIndex: z.number().finite().int(),
  parentId: z.string().min(1).optional(),
  locked: z.boolean().optional(),
  updatedAt: z.string().datetime(),
  updatedBy: z.string().min(1),
});
export type BaseBoardObject = z.infer<typeof BaseBoardObjectSchema>;

export const StickyNoteObjectSchema = BaseBoardObjectSchema.extend({
  type: z.literal("sticky_note"),
  text: z.string(),
  backgroundColor: z.string().min(1),
  textColor: z.string().min(1),
  rotation: z.number().finite().optional(),
  fontSize: z.number().finite().positive().optional(),
  fontWeight: FontWeightSchema.optional(),
  fontStyle: FontStyleSchema.optional(),
  underline: z.boolean().optional(),
  strikethrough: z.boolean().optional(),
  align: TextAlignSchema.optional(),
});
export type StickyNoteObject = z.infer<typeof StickyNoteObjectSchema>;

export const ShapeObjectSchema = BaseBoardObjectSchema.extend({
  type: z.literal("shape"),
  shapeKind: ShapeKindSchema,
  fillColor: z.string().min(1),
  strokeColor: z.string().min(1),
  strokeWidth: z.number().finite().nonnegative(),
  text: z.string().optional(),
  textColor: z.string().min(1).optional(),
  fontSize: z.number().finite().positive().optional(),
  fontWeight: FontWeightSchema.optional(),
  fontStyle: FontStyleSchema.optional(),
  underline: z.boolean().optional(),
  strikethrough: z.boolean().optional(),
  align: TextAlignSchema.optional(),
  rotation: z.number().finite().optional(),
});
export type ShapeObject = z.infer<typeof ShapeObjectSchema>;

export const TextObjectSchema = BaseBoardObjectSchema.extend({
  type: z.literal("text"),
  text: z.string(),
  fontSize: z.number().finite().positive(),
  color: z.string().min(1),
  align: TextAlignSchema,
  fontWeight: FontWeightSchema.optional(),
  fontStyle: FontStyleSchema.optional(),
  underline: z.boolean().optional(),
  strikethrough: z.boolean().optional(),
  rotation: z.number().finite().optional(),
});
export type TextObject = z.infer<typeof TextObjectSchema>;

export const ConnectorObjectSchema = BaseBoardObjectSchema.extend({
  type: z.literal("connector"),
  start: PointSchema,
  end: PointSchema,
  strokeColor: z.string().min(1),
  strokeWidth: z.number().finite().positive(),
  lineStyle: ConnectorLineStyleSchema,
  startArrow: ConnectorArrowStyleSchema,
  endArrow: ConnectorArrowStyleSchema,
  sourceId: z.string().min(1).optional(),
  targetId: z.string().min(1).optional(),
  startAnchor: ConnectorAnchorSchema.optional(),
  endAnchor: ConnectorAnchorSchema.optional(),
  routeType: ConnectorRouteTypeSchema.optional(),
  label: z.string().optional(),
});
export type ConnectorObject = z.infer<typeof ConnectorObjectSchema>;

export const FrameObjectSchema = BaseBoardObjectSchema.extend({
  type: z.literal("frame"),
  title: z.string(),
  backgroundColor: z.string().min(1),
  borderColor: z.string().min(1),
});
export type FrameObject = z.infer<typeof FrameObjectSchema>;

export const BoardObjectSchema = z.discriminatedUnion("type", [
  StickyNoteObjectSchema,
  ShapeObjectSchema,
  TextObjectSchema,
  ConnectorObjectSchema,
  FrameObjectSchema,
]);
export type BoardObject = z.infer<typeof BoardObjectSchema>;

export const BoardMetaSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type BoardMeta = z.infer<typeof BoardMetaSchema>;

export const SerializedBoardSchema = z.object({
  version: z.literal(1),
  meta: BoardMetaSchema,
  objects: z.array(BoardObjectSchema),
});
export type SerializedBoard = z.infer<typeof SerializedBoardSchema>;

export const HealthResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.string().min(1),
  timestamp: z.string().datetime(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
