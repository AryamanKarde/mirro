import type {
  BoardMeta,
  BoardObject,
  ConnectorObject,
  FrameObject,
  ShapeObject,
  StickyNoteObject,
  TextObject,
} from "@mirro/shared";
import type { Rect } from "./geometry.js";

export type {
  BaseBoardObject,
  BoardMeta,
  BoardObject,
  BoardObjectType,
  ConnectorAnchor,
  ConnectorAnchorSide,
  ConnectorArrowStyle,
  ConnectorLineStyle,
  ConnectorObject,
  ConnectorRouteType,
  FontStyle,
  FontWeight,
  FrameObject,
  SerializedBoard,
  ShapeKind,
  ShapeObject,
  StickyNoteObject,
  TextAlign,
  TextObject,
} from "@mirro/shared";

export type BoardObjectPatchFor<T extends BoardObject> = Partial<Omit<T, "id" | "type">>;

export type BoardObjectPatch =
  | BoardObjectPatchFor<StickyNoteObject>
  | BoardObjectPatchFor<ShapeObject>
  | BoardObjectPatchFor<TextObject>
  | BoardObjectPatchFor<ConnectorObject>
  | BoardObjectPatchFor<FrameObject>;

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
    const startEndMinX = Math.min(object.start.x, object.end.x);
    const startEndMinY = Math.min(object.start.y, object.end.y);
    const startEndMaxX = Math.max(object.start.x, object.end.x);
    const startEndMaxY = Math.max(object.start.y, object.end.y);
    if (object.routeType && object.routeType !== "straight") {
      const minX = Math.min(startEndMinX, object.x);
      const minY = Math.min(startEndMinY, object.y);
      const maxX = Math.max(startEndMaxX, object.x + object.width);
      const maxY = Math.max(startEndMaxY, object.y + object.height);
      return {
        x: minX,
        y: minY,
        width: Math.max(1, maxX - minX),
        height: Math.max(1, maxY - minY),
      };
    }
    return {
      x: startEndMinX,
      y: startEndMinY,
      width: Math.max(1, startEndMaxX - startEndMinX),
      height: Math.max(1, startEndMaxY - startEndMinY),
    };
  }
  return {
    x: object.x,
    y: object.y,
    width: object.width,
    height: object.height,
  };
}
