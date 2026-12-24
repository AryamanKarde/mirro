import type { BaseBoardObject } from "@mirro/shared";
import type { Point, Rect } from "./geometry.js";

export type { BaseBoardObject, BoardObjectType } from "@mirro/shared";

export type ShapeKind = "rectangle" | "rounded_rectangle" | "ellipse" | "diamond";
export type TextAlign = "left" | "center" | "right";

export interface StickyNoteObject extends BaseBoardObject {
  type: "sticky_note";
  text: string;
  backgroundColor: string;
  textColor: string;
  rotation?: number;
}

export interface ShapeObject extends BaseBoardObject {
  type: "shape";
  shapeKind: ShapeKind;
  fillColor: string;
  strokeColor: string;
  strokeWidth: number;
  text?: string;
  textColor?: string;
}

export interface TextObject extends BaseBoardObject {
  type: "text";
  text: string;
  fontSize: number;
  color: string;
  align: TextAlign;
}

export interface ConnectorObject extends BaseBoardObject {
  type: "connector";
  start: Point;
  end: Point;
  strokeColor: string;
  strokeWidth: number;
  arrowEnd?: boolean;
  sourceId?: string;
  targetId?: string;
}

export interface FrameObject extends BaseBoardObject {
  type: "frame";
  title: string;
  backgroundColor: string;
  borderColor: string;
}

export type BoardObject =
  StickyNoteObject | ShapeObject | TextObject | ConnectorObject | FrameObject;

export type BoardObjectPatchFor<T extends BoardObject> = Partial<Omit<T, "id" | "type">>;

export type BoardObjectPatch =
  | BoardObjectPatchFor<StickyNoteObject>
  | BoardObjectPatchFor<ShapeObject>
  | BoardObjectPatchFor<TextObject>
  | BoardObjectPatchFor<ConnectorObject>
  | BoardObjectPatchFor<FrameObject>;

export interface BoardMeta {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface BoardSnapshot {
  readonly meta: BoardMeta;
  readonly objects: readonly BoardObject[];
  readonly version: number;
}

export type BoardChangeEvent =
  | { type: "object_added"; object: BoardObject }
  | { type: "object_updated"; object: BoardObject }
  | { type: "object_deleted"; id: string }
  | { type: "objects_replaced"; count: number }
  | { type: "board_cleared" }
  | { type: "meta_updated"; meta: BoardMeta };

/**
 * Returns the world-space axis-aligned bounding rectangle of a board object.
 * Connectors compute bounds from their start/end points so free-floating lines stay accurate.
 */
export function getBoardObjectBounds(object: BoardObject): Rect {
  if (object.type === "connector") {
    const minX = Math.min(object.start.x, object.end.x);
    const minY = Math.min(object.start.y, object.end.y);
    const maxX = Math.max(object.start.x, object.end.x);
    const maxY = Math.max(object.start.y, object.end.y);
    return {
      x: minX,
      y: minY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    };
  }
  return {
    x: object.x,
    y: object.y,
    width: object.width,
    height: object.height,
  };
}
