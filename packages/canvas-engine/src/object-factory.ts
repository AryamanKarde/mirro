import {
  buildObjectsByIdMap,
  findBestAttachmentTarget,
  getObjectRectOrUndefined,
  resolveAnchorFromTarget,
  resolveConnectorEndpoints,
} from "./connector-geometry.js";
import { routeConnector } from "./connector-routing.js";
import { isPointInRect } from "./geometry.js";
import type { Point, Rect } from "./geometry.js";
import {
  DEFAULT_CONNECTOR,
  DEFAULT_FRAME,
  DEFAULT_SHAPE_DIMENSIONS,
  DEFAULT_SHAPE_STYLES,
  DEFAULT_STICKY_NOTE,
  DEFAULT_TEXT,
  MIN_CONNECTOR_LENGTH,
  MIN_DRAG_CREATE_SIZE,
  OBJECT_LAYER_BASE,
} from "./object-defaults.js";
import { getBoardObjectBounds } from "./types.js";
import type {
  BoardObject,
  BoardObjectType,
  ConnectorAnchor,
  ConnectorArrowStyle,
  ConnectorLineStyle,
  ConnectorObject,
  ConnectorRouteType,
  FrameObject,
  ShapeKind,
  ShapeObject,
  StickyNoteObject,
  TextAlign,
  TextObject,
} from "./types.js";

export type CreateToolType =
  | "sticky_note"
  | "rectangle"
  | "ellipse"
  | "text"
  | "connector"
  | "frame";

export interface ObjectCreationContext {
  idGenerator?: () => string;
  now?: () => string;
  updatedBy?: string;
  existingObjects?: readonly BoardObject[];
}

export interface StickyNoteInput {
  id?: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  zIndex?: number;
  parentId?: string;
  text?: string;
  backgroundColor?: string;
  textColor?: string;
  rotation?: number;
}

export interface ShapeInput {
  id?: string;
  shapeKind: ShapeKind;
  x: number;
  y: number;
  width?: number;
  height?: number;
  zIndex?: number;
  parentId?: string;
  fillColor?: string;
  strokeColor?: string;
  strokeWidth?: number;
  text?: string;
  textColor?: string;
}

export interface TextInput {
  id?: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  zIndex?: number;
  parentId?: string;
  text?: string;
  fontSize?: number;
  color?: string;
  align?: TextAlign;
}

export interface ConnectorInput {
  id?: string;
  start: Point;
  end: Point;
  zIndex?: number;
  parentId?: string;
  strokeColor?: string;
  strokeWidth?: number;
  lineStyle?: ConnectorLineStyle;
  startArrow?: ConnectorArrowStyle;
  endArrow?: ConnectorArrowStyle;
  sourceId?: string;
  targetId?: string;
  startAnchor?: ConnectorAnchor;
  endAnchor?: ConnectorAnchor;
  routeType?: ConnectorRouteType;
}

export interface FrameInput {
  id?: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  zIndex?: number;
  parentId?: string;
  title?: string;
  backgroundColor?: string;
  borderColor?: string;
}

export interface ToolPlacementInput {
  /** World-space pointer down coordinate (or click coordinate). */
  start: Point;
  /** Optional world-space pointer up coordinate when dragging to size or draw a connector. */
  end?: Point;
  /** Optional explicit connector endpoints/anchors overriding hit-testing. */
  sourceId?: string;
  targetId?: string;
  startAnchor?: ConnectorAnchor;
  endAnchor?: ConnectorAnchor;
  routeType?: ConnectorRouteType;
  /** Optional zoom-aware snap radii in world units for connector creation. */
  snapThresholdWorld?: number;
  cardinalSnapWorld?: number;
}

let fallbackIdCounter = 0;

function defaultIdGenerator(): string {
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  fallbackIdCounter += 1;
  return `obj-${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}`;
}

function defaultNow(): string {
  return new Date().toISOString();
}

function getLayerBand(type: BoardObjectType): "frame" | "connector" | "foreground" | "text" {
  switch (type) {
    case "frame":
      return "frame";
    case "connector":
      return "connector";
    case "text":
      return "text";
    case "sticky_note":
    case "shape":
      return "foreground";
  }
}

/**
 * Returns the next monotonic zIndex inside the object type's layer band.
 */
export function getNextZIndex(objects: readonly BoardObject[], type: BoardObjectType): number {
  const targetBand = getLayerBand(type);
  let maxInBand: number | null = null;
  for (const object of objects) {
    if (getLayerBand(object.type) === targetBand) {
      if (maxInBand === null || object.zIndex > maxInBand) {
        maxInBand = object.zIndex;
      }
    }
  }
  return maxInBand === null ? OBJECT_LAYER_BASE[type] : maxInBand + 1;
}

/**
 * Computes a valid axis-aligned positive bounding rect for a connector from its endpoints.
 */
export function computeConnectorBounds(start: Point, end: Point): Rect {
  const minX = Math.min(start.x, end.x);
  const minY = Math.min(start.y, end.y);
  const maxX = Math.max(start.x, end.x);
  const maxY = Math.max(start.y, end.y);
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

/**
 * Normalizes any two corner points into a positive-dimension axis-aligned rectangle.
 */
export function normalizeDragRect(start: Point, end: Point): Rect {
  const minX = Math.min(start.x, end.x);
  const minY = Math.min(start.y, end.y);
  const maxX = Math.max(start.x, end.x);
  const maxY = Math.max(start.y, end.y);
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

/**
 * Returns the topmost frame (highest zIndex) whose world bounds contain the given point.
 */
export function findContainingFrame(
  point: Point,
  objects: readonly BoardObject[],
): FrameObject | undefined {
  let best: FrameObject | undefined;
  for (const object of objects) {
    if (object.type !== "frame") {
      continue;
    }
    if (isPointInRect(point, getBoardObjectBounds(object))) {
      if (!best || object.zIndex > best.zIndex) {
        best = object;
      }
    }
  }
  return best;
}

export interface HitTestOptions {
  excludeTypes?: readonly BoardObjectType[];
  excludeIds?: readonly string[];
}

/**
 * Returns the topmost object (highest zIndex) whose world bounds contain the given point.
 */
export function findObjectAtPoint(
  point: Point,
  objects: readonly BoardObject[],
  options?: HitTestOptions,
): BoardObject | undefined {
  const excludedTypes = options?.excludeTypes ? new Set(options.excludeTypes) : null;
  const excludedIds = options?.excludeIds ? new Set(options.excludeIds) : null;

  let best: BoardObject | undefined;
  for (const object of objects) {
    if (excludedTypes?.has(object.type)) {
      continue;
    }
    if (excludedIds?.has(object.id)) {
      continue;
    }
    if (isPointInRect(point, getBoardObjectBounds(object))) {
      if (!best || object.zIndex > best.zIndex) {
        best = object;
      }
    }
  }
  return best;
}

/**
 * Returns non-frame objects logically grouped inside a frame via parentId or
 * geometrically contained within the frame's world bounds when parentId is unset.
 */
export function getFrameChildObjects(
  frameId: string,
  objects: readonly BoardObject[],
): BoardObject[] {
  const frame = objects.find((obj): obj is FrameObject => obj.id === frameId && obj.type === "frame");
  if (!frame) {
    return [];
  }
  const frameBounds = getBoardObjectBounds(frame);
  return objects.filter((object) => {
    if (object.id === frameId || object.type === "frame") {
      return false;
    }
    if (object.parentId !== undefined) {
      return object.parentId === frameId;
    }
    const bounds = getBoardObjectBounds(object);
    const center: Point = {
      x: bounds.x + bounds.width / 2,
      y: bounds.y + bounds.height / 2,
    };
    return isPointInRect(center, frameBounds);
  });
}

function resolveBaseMetadata(
  type: BoardObjectType,
  id: string | undefined,
  zIndex: number | undefined,
  parentId: string | undefined,
  context?: ObjectCreationContext,
) {
  const idGenerator = context?.idGenerator ?? defaultIdGenerator;
  const now = context?.now ?? defaultNow;
  const existingObjects = context?.existingObjects ?? [];

  return {
    id: id ?? idGenerator(),
    zIndex: zIndex ?? getNextZIndex(existingObjects, type),
    ...(parentId !== undefined ? { parentId } : {}),
    updatedAt: now(),
    updatedBy: context?.updatedBy ?? "local-user",
  };
}

/**
 * Creates a sticky note object with default styling and explicit zIndex.
 */
export function createStickyNote(
  input: StickyNoteInput,
  context?: ObjectCreationContext,
): StickyNoteObject {
  const meta = resolveBaseMetadata("sticky_note", input.id, input.zIndex, input.parentId, context);
  return {
    ...meta,
    type: "sticky_note",
    x: input.x,
    y: input.y,
    width: input.width ?? DEFAULT_STICKY_NOTE.width,
    height: input.height ?? DEFAULT_STICKY_NOTE.height,
    text: input.text ?? DEFAULT_STICKY_NOTE.text,
    backgroundColor: input.backgroundColor ?? DEFAULT_STICKY_NOTE.backgroundColor,
    textColor: input.textColor ?? DEFAULT_STICKY_NOTE.textColor,
    rotation: input.rotation ?? DEFAULT_STICKY_NOTE.rotation,
  };
}

/**
 * Creates a shape object (rectangle, rounded_rectangle, ellipse, diamond) with default styling.
 */
export function createShape(input: ShapeInput, context?: ObjectCreationContext): ShapeObject {
  const defaults = DEFAULT_SHAPE_STYLES[input.shapeKind];
  const size = DEFAULT_SHAPE_DIMENSIONS[input.shapeKind];
  const meta = resolveBaseMetadata("shape", input.id, input.zIndex, input.parentId, context);

  return {
    ...meta,
    type: "shape",
    shapeKind: input.shapeKind,
    x: input.x,
    y: input.y,
    width: input.width ?? size.width,
    height: input.height ?? size.height,
    fillColor: input.fillColor ?? defaults.fillColor,
    strokeColor: input.strokeColor ?? defaults.strokeColor,
    strokeWidth: input.strokeWidth ?? defaults.strokeWidth,
    ...(input.text !== undefined ? { text: input.text } : {}),
    textColor: input.textColor ?? defaults.textColor,
  };
}

/**
 * Creates a rectangle shape object with default styling.
 */
export function createRectangle(
  input: Omit<ShapeInput, "shapeKind">,
  context?: ObjectCreationContext,
): ShapeObject {
  return createShape({ ...input, shapeKind: "rectangle" }, context);
}

/**
 * Creates an ellipse shape object with default styling.
 */
export function createEllipse(
  input: Omit<ShapeInput, "shapeKind">,
  context?: ObjectCreationContext,
): ShapeObject {
  return createShape({ ...input, shapeKind: "ellipse" }, context);
}

/**
 * Creates a text object with default typography and explicit zIndex.
 */
export function createTextObject(
  input: TextInput,
  context?: ObjectCreationContext,
): TextObject {
  const meta = resolveBaseMetadata("text", input.id, input.zIndex, input.parentId, context);
  return {
    ...meta,
    type: "text",
    x: input.x,
    y: input.y,
    width: input.width ?? DEFAULT_TEXT.width,
    height: input.height ?? DEFAULT_TEXT.height,
    text: input.text ?? DEFAULT_TEXT.text,
    fontSize: input.fontSize ?? DEFAULT_TEXT.fontSize,
    color: input.color ?? DEFAULT_TEXT.color,
    align: input.align ?? DEFAULT_TEXT.align,
  };
}

/**
 * Creates a connector object with computed bounds, arrow styles, and optional anchor IDs.
 */
export function createConnector(
  input: ConnectorInput,
  context?: ObjectCreationContext,
): ConnectorObject {
  const bounds = computeConnectorBounds(input.start, input.end);
  const meta = resolveBaseMetadata("connector", input.id, input.zIndex, input.parentId, context);
  return {
    ...meta,
    type: "connector",
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    start: { x: input.start.x, y: input.start.y },
    end: { x: input.end.x, y: input.end.y },
    strokeColor: input.strokeColor ?? DEFAULT_CONNECTOR.strokeColor,
    strokeWidth: input.strokeWidth ?? DEFAULT_CONNECTOR.strokeWidth,
    lineStyle: input.lineStyle ?? DEFAULT_CONNECTOR.lineStyle,
    startArrow: input.startArrow ?? DEFAULT_CONNECTOR.startArrow,
    endArrow: input.endArrow ?? DEFAULT_CONNECTOR.endArrow,
    ...(input.sourceId !== undefined ? { sourceId: input.sourceId } : {}),
    ...(input.targetId !== undefined ? { targetId: input.targetId } : {}),
    ...(input.startAnchor !== undefined ? { startAnchor: { ...input.startAnchor } } : {}),
    ...(input.endAnchor !== undefined ? { endAnchor: { ...input.endAnchor } } : {}),
    ...(input.routeType !== undefined ? { routeType: input.routeType } : {}),
  };
}

/**
 * Creates a frame container object with default styling and lower-layer zIndex.
 */
export function createFrame(input: FrameInput, context?: ObjectCreationContext): FrameObject {
  const meta = resolveBaseMetadata("frame", input.id, input.zIndex, input.parentId, context);
  return {
    ...meta,
    type: "frame",
    x: input.x,
    y: input.y,
    width: input.width ?? DEFAULT_FRAME.width,
    height: input.height ?? DEFAULT_FRAME.height,
    title: input.title ?? DEFAULT_FRAME.title,
    backgroundColor: input.backgroundColor ?? DEFAULT_FRAME.backgroundColor,
    borderColor: input.borderColor ?? DEFAULT_FRAME.borderColor,
  };
}

function resolveClickOrDragRect(
  start: Point,
  end: Point | undefined,
  defaultWidth: number,
  defaultHeight: number,
  anchor: "center" | "top-left",
): Rect {
  if (end) {
    const dragged = normalizeDragRect(start, end);
    if (dragged.width >= MIN_DRAG_CREATE_SIZE || dragged.height >= MIN_DRAG_CREATE_SIZE) {
      return {
        x: dragged.x,
        y: dragged.y,
        width: Math.max(MIN_DRAG_CREATE_SIZE, dragged.width),
        height: Math.max(MIN_DRAG_CREATE_SIZE, dragged.height),
      };
    }
  }

  if (anchor === "top-left") {
    return { x: start.x, y: start.y, width: defaultWidth, height: defaultHeight };
  }

  return {
    x: start.x - defaultWidth / 2,
    y: start.y - defaultHeight / 2,
    width: defaultWidth,
    height: defaultHeight,
  };
}

/**
 * Unified object creation entry point for all canvas creation tools.
 * Handles click-to-place defaults, drag-to-size normalization, connector endpoint
 * snapping to existing objects, and automatic parentId assignment inside frames.
 */
export function createBoardObjectForTool(
  tool: CreateToolType,
  input: ToolPlacementInput,
  context?: ObjectCreationContext,
): BoardObject {
  const existing = context?.existingObjects ?? [];

  if (tool === "connector") {
    const rawEnd = input.end;
    const dx = rawEnd ? rawEnd.x - input.start.x : 0;
    const dy = rawEnd ? rawEnd.y - input.start.y : 0;
    const distance = Math.hypot(dx, dy);

    const hasDraggedEnd = Boolean(rawEnd && distance >= MIN_CONNECTOR_LENGTH);
    const resolvedRawEnd: Point = hasDraggedEnd && rawEnd
      ? { x: rawEnd.x, y: rawEnd.y }
      : { x: input.start.x + DEFAULT_CONNECTOR.length, y: input.start.y };

    const snapThresholdWorld = input.snapThresholdWorld ?? 0;
    const cardinalSnapWorld = input.cardinalSnapWorld ?? 0;

    const sourceHit =
      input.sourceId === undefined
        ? findBestAttachmentTarget(input.start, existing, {
            thresholdWorld: snapThresholdWorld,
            cardinalSnapWorld,
          })
        : null;

    const sourceId = input.sourceId ?? sourceHit?.objectId;
    const startAnchor =
      input.startAnchor ??
      (sourceHit ? resolveAnchorFromTarget(sourceHit, cardinalSnapWorld) : undefined);

    const targetHit =
      input.targetId === undefined && hasDraggedEnd
        ? findBestAttachmentTarget(resolvedRawEnd, existing, {
            thresholdWorld: snapThresholdWorld,
            cardinalSnapWorld,
            excludeIds: sourceId ? [sourceId] : undefined,
          })
        : null;

    const rawTargetId = input.targetId ?? targetHit?.objectId;
    const targetId = rawTargetId && rawTargetId !== sourceId ? rawTargetId : undefined;
    const endAnchor =
      targetId !== undefined
        ? (input.endAnchor ??
          (targetHit && targetHit.objectId === targetId
            ? resolveAnchorFromTarget(targetHit, cardinalSnapWorld)
            : undefined))
        : undefined;

    const initialConnector = createConnector(
      {
        start: sourceHit ? sourceHit.point : input.start,
        end: targetHit && targetId ? targetHit.point : resolvedRawEnd,
        ...(sourceId !== undefined ? { sourceId } : {}),
        ...(targetId !== undefined ? { targetId } : {}),
        ...(sourceId !== undefined && startAnchor !== undefined ? { startAnchor } : {}),
        ...(targetId !== undefined && endAnchor !== undefined ? { endAnchor } : {}),
        ...(input.routeType !== undefined ? { routeType: input.routeType } : {}),
      },
      context,
    );

    const objectsById = buildObjectsByIdMap(existing);
    const resolvedEndpoints = resolveConnectorEndpoints(initialConnector, objectsById);
    const routed = routeConnector(resolvedEndpoints, {
      routeType: initialConnector.routeType ?? DEFAULT_CONNECTOR.routeType,
      sourceBounds: getObjectRectOrUndefined(resolvedEndpoints.sourceObject),
      targetBounds: getObjectRectOrUndefined(resolvedEndpoints.targetObject),
    });

    const midPoint: Point = {
      x: (resolvedEndpoints.start.x + resolvedEndpoints.end.x) / 2,
      y: (resolvedEndpoints.start.y + resolvedEndpoints.end.y) / 2,
    };
    const parentFrame = findContainingFrame(midPoint, existing);

    return {
      ...initialConnector,
      start: resolvedEndpoints.start,
      end: resolvedEndpoints.end,
      x: routed.bounds.x,
      y: routed.bounds.y,
      width: routed.bounds.width,
      height: routed.bounds.height,
      ...(parentFrame ? { parentId: parentFrame.id } : {}),
    };
  }

  switch (tool) {
    case "sticky_note": {
      const rect = resolveClickOrDragRect(
        input.start,
        input.end,
        DEFAULT_STICKY_NOTE.width,
        DEFAULT_STICKY_NOTE.height,
        "center",
      );
      const center = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      const parentFrame = findContainingFrame(center, existing);
      return createStickyNote(
        {
          ...rect,
          ...(parentFrame ? { parentId: parentFrame.id } : {}),
        },
        context,
      );
    }

    case "rectangle": {
      const defaults = DEFAULT_SHAPE_DIMENSIONS.rectangle;
      const rect = resolveClickOrDragRect(
        input.start,
        input.end,
        defaults.width,
        defaults.height,
        "center",
      );
      const center = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      const parentFrame = findContainingFrame(center, existing);
      return createRectangle(
        {
          ...rect,
          ...(parentFrame ? { parentId: parentFrame.id } : {}),
        },
        context,
      );
    }

    case "ellipse": {
      const defaults = DEFAULT_SHAPE_DIMENSIONS.ellipse;
      const rect = resolveClickOrDragRect(
        input.start,
        input.end,
        defaults.width,
        defaults.height,
        "center",
      );
      const center = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      const parentFrame = findContainingFrame(center, existing);
      return createEllipse(
        {
          ...rect,
          ...(parentFrame ? { parentId: parentFrame.id } : {}),
        },
        context,
      );
    }

    case "text": {
      const rect = resolveClickOrDragRect(
        input.start,
        input.end,
        DEFAULT_TEXT.width,
        DEFAULT_TEXT.height,
        "top-left",
      );
      const center = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      const parentFrame = findContainingFrame(center, existing);
      return createTextObject(
        {
          ...rect,
          ...(parentFrame ? { parentId: parentFrame.id } : {}),
        },
        context,
      );
    }

    case "frame": {
      const rect = resolveClickOrDragRect(
        input.start,
        input.end,
        DEFAULT_FRAME.width,
        DEFAULT_FRAME.height,
        "center",
      );
      return createFrame(rect, context);
    }
  }
}
