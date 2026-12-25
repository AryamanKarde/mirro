import type {
  BoardObject,
  CreateEvalObjectRequest,
  EvalObject,
  EvalObjectType,
  UpdateEvalObjectRequest,
} from "@mirro/shared";
import { randomUUID } from "node:crypto";

const LAYER_BASE: Readonly<Record<BoardObject["type"], number>> = {
  frame: -1000,
  connector: -100,
  sticky_note: 0,
  shape: 0,
  text: 100,
};

function getNextZIndex(objects: readonly BoardObject[], type: BoardObject["type"]): number {
  let max: number | null = null;
  const targetLayer =
    type === "sticky_note" || type === "shape" ? "foreground" : type;
  for (const object of objects) {
    const layer =
      object.type === "sticky_note" || object.type === "shape" ? "foreground" : object.type;
    if (layer === targetLayer) {
      if (max === null || object.zIndex > max) {
        max = object.zIndex;
      }
    }
  }
  return max === null ? LAYER_BASE[type] : max + 1;
}

/**
 * Maps an internal canonical BoardObject into the exact external REST/Eval object shape:
 * `{ id, type, x, y, w, h, text }`.
 */
export function toEvalObject(object: BoardObject): EvalObject {
  switch (object.type) {
    case "sticky_note":
      return {
        id: object.id,
        type: "sticky",
        x: object.x,
        y: object.y,
        w: object.width,
        h: object.height,
        text: object.text,
      };
    case "shape":
      return {
        id: object.id,
        type: object.shapeKind === "ellipse" ? "ellipse" : "rect",
        x: object.x,
        y: object.y,
        w: object.width,
        h: object.height,
        text: object.text ?? "",
      };
    case "text":
      return {
        id: object.id,
        type: "text",
        x: object.x,
        y: object.y,
        w: object.width,
        h: object.height,
        text: object.text,
      };
    case "connector":
      return {
        id: object.id,
        type: "connector",
        x: object.x,
        y: object.y,
        w: object.width,
        h: object.height,
        text: "",
      };
    case "frame":
      return {
        id: object.id,
        type: "frame",
        x: object.x,
        y: object.y,
        w: object.width,
        h: object.height,
        text: object.title,
      };
  }
}

function defaultInternalType(evalType: EvalObjectType): BoardObject["type"] {
  switch (evalType) {
    case "sticky":
      return "sticky_note";
    case "rect":
    case "ellipse":
      return "shape";
    case "text":
      return "text";
    case "connector":
      return "connector";
    case "frame":
      return "frame";
  }
}

/**
 * Constructs a valid canonical BoardObject from an external REST/Eval creation payload,
 * applying Mirro's default styling so the object renders seamlessly on the canvas.
 */
export function fromCreateEvalObjectRequest(
  input: CreateEvalObjectRequest,
  context: {
    actorId: string;
    existingObjects: readonly BoardObject[];
    id?: string;
    now?: string;
  },
): BoardObject {
  const id = context.id ?? randomUUID();
  const updatedAt = context.now ?? new Date().toISOString();
  const internalType = defaultInternalType(input.type);
  const zIndex = getNextZIndex(context.existingObjects, internalType);

  switch (input.type) {
    case "sticky":
      return {
        id,
        type: "sticky_note",
        x: input.x,
        y: input.y,
        width: input.w,
        height: input.h,
        zIndex,
        text: input.text,
        backgroundColor: "#fef08a",
        textColor: "#1e293b",
        rotation: 0,
        updatedAt,
        updatedBy: context.actorId,
      };
    case "rect":
      return {
        id,
        type: "shape",
        shapeKind: "rectangle",
        x: input.x,
        y: input.y,
        width: input.w,
        height: input.h,
        zIndex,
        fillColor: "#eef2ff",
        strokeColor: "#6366f1",
        strokeWidth: 2,
        text: input.text,
        textColor: "#1e293b",
        updatedAt,
        updatedBy: context.actorId,
      };
    case "ellipse":
      return {
        id,
        type: "shape",
        shapeKind: "ellipse",
        x: input.x,
        y: input.y,
        width: input.w,
        height: input.h,
        zIndex,
        fillColor: "#f0fdf4",
        strokeColor: "#16a34a",
        strokeWidth: 2,
        text: input.text,
        textColor: "#14532d",
        updatedAt,
        updatedBy: context.actorId,
      };
    case "text":
      return {
        id,
        type: "text",
        x: input.x,
        y: input.y,
        width: input.w,
        height: input.h,
        zIndex,
        text: input.text,
        fontSize: 18,
        color: "#0f172a",
        align: "left",
        updatedAt,
        updatedBy: context.actorId,
      };
    case "connector":
      return {
        id,
        type: "connector",
        x: input.x,
        y: input.y,
        width: input.w,
        height: input.h,
        zIndex,
        start: { x: input.x, y: input.y },
        end: { x: input.x + input.w, y: input.y + input.h },
        strokeColor: "#475569",
        strokeWidth: 2,
        lineStyle: "solid",
        startArrow: "none",
        endArrow: "arrow",
        routeType: "straight",
        updatedAt,
        updatedBy: context.actorId,
      };
    case "frame":
      return {
        id,
        type: "frame",
        x: input.x,
        y: input.y,
        width: input.w,
        height: input.h,
        zIndex,
        title: input.text || "Frame",
        backgroundColor: "rgba(255, 255, 255, 0.72)",
        borderColor: "#cbd5e1",
        updatedAt,
        updatedBy: context.actorId,
      };
  }
}

/**
 * Applies a partial REST/Eval object update onto an existing canonical BoardObject.
 * Preserves existing styling, anchoring, and zIndex.
 */
export function applyEvalObjectPatch(
  current: BoardObject,
  patch: UpdateEvalObjectRequest,
  actorId: string,
  now = new Date().toISOString(),
): BoardObject {
  const nextX = patch.x ?? current.x;
  const nextY = patch.y ?? current.y;
  const nextWidth = patch.w ?? current.width;
  const nextHeight = patch.h ?? current.height;

  // If the caller specifies a type change between rect <-> ellipse, keep shape styles.
  if (patch.type && patch.type !== toEvalObject(current).type) {
    if (current.type === "shape" && (patch.type === "rect" || patch.type === "ellipse")) {
      return {
        ...current,
        shapeKind: patch.type === "ellipse" ? "ellipse" : "rectangle",
        x: nextX,
        y: nextY,
        width: nextWidth,
        height: nextHeight,
        ...(patch.text !== undefined ? { text: patch.text } : {}),
        updatedAt: now,
        updatedBy: actorId,
      };
    }

    return fromCreateEvalObjectRequest(
      {
        type: patch.type,
        x: nextX,
        y: nextY,
        w: nextWidth,
        h: nextHeight,
        text: patch.text ?? toEvalObject(current).text,
      },
      { actorId, existingObjects: [current], id: current.id, now },
    );
  }

  switch (current.type) {
    case "sticky_note":
      return {
        ...current,
        x: nextX,
        y: nextY,
        width: nextWidth,
        height: nextHeight,
        ...(patch.text !== undefined ? { text: patch.text } : {}),
        updatedAt: now,
        updatedBy: actorId,
      };
    case "shape":
      return {
        ...current,
        x: nextX,
        y: nextY,
        width: nextWidth,
        height: nextHeight,
        ...(patch.text !== undefined ? { text: patch.text } : {}),
        updatedAt: now,
        updatedBy: actorId,
      };
    case "text":
      return {
        ...current,
        x: nextX,
        y: nextY,
        width: nextWidth,
        height: nextHeight,
        ...(patch.text !== undefined ? { text: patch.text } : {}),
        updatedAt: now,
        updatedBy: actorId,
      };
    case "connector": {
      const dx = nextX - current.x;
      const dy = nextY - current.y;
      const sizeChanged = patch.w !== undefined || patch.h !== undefined;
      return {
        ...current,
        x: nextX,
        y: nextY,
        width: nextWidth,
        height: nextHeight,
        start: sizeChanged ? { x: nextX, y: nextY } : { x: current.start.x + dx, y: current.start.y + dy },
        end: sizeChanged
          ? { x: nextX + nextWidth, y: nextY + nextHeight }
          : { x: current.end.x + dx, y: current.end.y + dy },
        updatedAt: now,
        updatedBy: actorId,
      };
    }
    case "frame":
      return {
        ...current,
        x: nextX,
        y: nextY,
        width: nextWidth,
        height: nextHeight,
        ...(patch.text !== undefined ? { title: patch.text } : {}),
        updatedAt: now,
        updatedBy: actorId,
      };
  }
}
