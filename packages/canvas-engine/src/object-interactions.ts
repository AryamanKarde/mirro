import type { BoardObjectUpdateEntry } from "./board-store.js";
import { computeAttachedConnectorUpdates } from "./connector-geometry.js";
import { getRectBounds, rectsIntersect } from "./geometry.js";
import type { Point, Rect, Size } from "./geometry.js";
import {
  DUPLICATE_OFFSET,
  MIN_CONNECTOR_LENGTH,
  MIN_OBJECT_DIMENSIONS,
  OBJECT_LAYER_BASE,
} from "./object-defaults.js";
import { computeConnectorBounds } from "./object-factory.js";
import { getBoardObjectBounds } from "./types.js";
import type { BoardObject, BoardObjectPatch, BoardObjectType, ConnectorObject } from "./types.js";

export type ResizeHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export type ConnectorEndpointHandle = "start" | "end";

export type MarqueeMode = "replace" | "add";

export type SelectionLockState = "none" | "partial" | "all";

export type ObjectLayerBand = "frame" | "connector" | "foreground" | "text";

export interface CloneObjectsOptions {
  offset?: Point;
  idGenerator?: () => string;
  now?: () => string;
  updatedBy?: string;
  existingObjects?: readonly BoardObject[];
}

export interface ConnectorEndpoints {
  start: Point;
  end: Point;
}

let fallbackCloneIdCounter = 0;

function defaultCloneIdGenerator(): string {
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.randomUUID === "function"
  ) {
    return globalThis.crypto.randomUUID();
  }
  fallbackCloneIdCounter += 1;
  return `obj-${Date.now().toString(36)}-${fallbackCloneIdCounter.toString(36)}`;
}

function defaultNow(): string {
  return new Date().toISOString();
}

/**
 * Maps a board object type to its z-ordering layer band.
 */
export function getObjectLayerBand(type: BoardObjectType): ObjectLayerBand {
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
 * Returns the minimum allowed resize dimensions for a board object type.
 */
export function getMinObjectSize(type: BoardObjectType): Size {
  const min = MIN_OBJECT_DIMENSIONS[type];
  return { width: min.width, height: min.height };
}

/**
 * Returns true when an object has valid source and target anchor IDs pointing
 * to existing non-connector objects on the board.
 */
export function isAnchoredConnector(
  object: BoardObject,
  objects: readonly BoardObject[],
): object is ConnectorObject {
  if (object.type !== "connector" || !object.sourceId || !object.targetId) {
    return false;
  }
  let hasSource = false;
  let hasTarget = false;
  for (const candidate of objects) {
    if (candidate.type === "connector") {
      continue;
    }
    if (candidate.id === object.sourceId) hasSource = true;
    if (candidate.id === object.targetId) hasTarget = true;
    if (hasSource && hasTarget) return true;
  }
  return false;
}

/**
 * Returns all board objects whose world-space bounds intersect the given rectangle.
 */
export function getObjectsInRect(rect: Rect, objects: readonly BoardObject[]): BoardObject[] {
  return objects.filter((object) => rectsIntersect(rect, getBoardObjectBounds(object)));
}

/**
 * Toggles a single object ID inside an ordered selection array without mutating input.
 */
export function toggleSelectionId(selectedIds: readonly string[], id: string): string[] {
  if (selectedIds.includes(id)) {
    return selectedIds.filter((existing) => existing !== id);
  }
  return [...selectedIds, id];
}

/**
 * Resolves the next selection list after a marquee drag operation.
 */
export function resolveMarqueeSelection(
  baseIds: readonly string[],
  hitIds: readonly string[],
  mode: MarqueeMode,
): string[] {
  if (mode === "replace") {
    return Array.from(new Set(hitIds));
  }
  const merged = new Set<string>(baseIds);
  for (const id of hitIds) {
    merged.add(id);
  }
  return Array.from(merged);
}

/**
 * Computes the axis-aligned bounding rectangle enclosing all selected objects.
 * Returns null if no selected objects exist in the provided list.
 */
export function getSelectionBounds(
  selectedIds: readonly string[],
  objects: readonly BoardObject[],
): Rect | null {
  if (selectedIds.length === 0) {
    return null;
  }
  const selectedSet = new Set(selectedIds);
  const rects: Rect[] = [];
  for (const object of objects) {
    if (selectedSet.has(object.id)) {
      rects.push(getBoardObjectBounds(object));
    }
  }
  return getRectBounds(rects);
}

/**
 * Filters a selection ID list down to IDs that still exist in objects, preserving order.
 */
export function filterExistingIds(
  selectedIds: readonly string[],
  objects: readonly BoardObject[],
): string[] {
  if (selectedIds.length === 0) {
    return [];
  }
  const existing = new Set<string>();
  for (const object of objects) {
    existing.add(object.id);
  }
  return selectedIds.filter((id) => existing.has(id));
}

/**
 * Returns selected object IDs that are allowed to be deleted (skips locked objects).
 */
export function getDeletableObjectIds(
  objects: readonly BoardObject[],
  selectedIds: readonly string[],
): string[] {
  const selectedSet = new Set(selectedIds);
  const deletable: string[] = [];
  for (const object of objects) {
    if (selectedSet.has(object.id) && !object.locked) {
      deletable.push(object.id);
    }
  }
  return deletable;
}

/**
 * Summarizes lock status across the currently selected objects.
 */
export function getSelectionLockState(
  objects: readonly BoardObject[],
  selectedIds: readonly string[],
): SelectionLockState {
  const selectedSet = new Set(selectedIds);
  let total = 0;
  let lockedCount = 0;
  for (const object of objects) {
    if (!selectedSet.has(object.id)) {
      continue;
    }
    total += 1;
    if (object.locked) {
      lockedCount += 1;
    }
  }
  if (total === 0 || lockedCount === 0) {
    return "none";
  }
  return lockedCount === total ? "all" : "partial";
}

/**
 * Returns true when an object is a connector with at least one valid anchor ID
 * referencing an existing non-connector object on the board.
 */
export function hasConnectorAnchor(
  object: BoardObject,
  objects: readonly BoardObject[],
): object is ConnectorObject {
  if (object.type !== "connector" || (!object.sourceId && !object.targetId)) {
    return false;
  }
  for (const candidate of objects) {
    if (candidate.type === "connector") {
      continue;
    }
    if (candidate.id === object.sourceId || candidate.id === object.targetId) {
      return true;
    }
  }
  return false;
}

/**
 * Computes atomic move updates for all unlocked target objects while preserving
 * relative offsets. Free-floating connectors translate both endpoints; anchored
 * or single-ended connectors dynamically recompute attached endpoints from object
 * geometry (avoiding double translation).
 */
export function computeMoveUpdates(
  objects: readonly BoardObject[],
  targetIds: readonly string[],
  delta: Point,
  now: string = defaultNow(),
): BoardObjectUpdateEntry[] {
  if (targetIds.length === 0 || (delta.x === 0 && delta.y === 0)) {
    return [];
  }

  const targetSet = new Set(targetIds);
  const movedNonConnectorIds = new Set<string>();
  const postMoveObjectsById = new Map<string, BoardObject>();
  const updates: BoardObjectUpdateEntry[] = [];

  for (const object of objects) {
    if (object.type !== "connector" && targetSet.has(object.id) && !object.locked) {
      movedNonConnectorIds.add(object.id);
      const movedObj = {
        ...object,
        x: object.x + delta.x,
        y: object.y + delta.y,
        updatedAt: now,
      };
      postMoveObjectsById.set(object.id, movedObj);
      updates.push({
        id: object.id,
        patch: {
          x: movedObj.x,
          y: movedObj.y,
          updatedAt: now,
        },
      });
    } else {
      postMoveObjectsById.set(object.id, object);
    }
  }

  // Handle free-floating connectors directly, and collect single-ended connectors
  // whose free endpoint should translate with the selection.
  const connectorUpdatesHandled = new Set<string>();
  let hasSingleEndedMove = false;
  for (const object of objects) {
    if (object.type !== "connector") {
      continue;
    }
    const sourceExists = Boolean(object.sourceId && postMoveObjectsById.get(object.sourceId)?.type !== "connector" && postMoveObjectsById.has(object.sourceId));
    const targetExists = Boolean(object.targetId && postMoveObjectsById.get(object.targetId)?.type !== "connector" && postMoveObjectsById.has(object.targetId));

    if (!sourceExists && !targetExists) {
      if (!targetSet.has(object.id) || object.locked) {
        continue;
      }
      const nextStart: Point = { x: object.start.x + delta.x, y: object.start.y + delta.y };
      const nextEnd: Point = { x: object.end.x + delta.x, y: object.end.y + delta.y };
      const bounds = computeConnectorBounds(nextStart, nextEnd);
      connectorUpdatesHandled.add(object.id);
      updates.push({
        id: object.id,
        patch: {
          start: nextStart,
          end: nextEnd,
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          updatedAt: now,
        },
      });
      continue;
    }

    // For single-ended connectors that are directly selected, translate their free end
    // and let computeAttachedConnectorUpdates resolve the anchored end dynamically.
    if (sourceExists !== targetExists && targetSet.has(object.id) && !object.locked) {
      const nextStart: Point = sourceExists
        ? object.start
        : { x: object.start.x + delta.x, y: object.start.y + delta.y };
      const nextEnd: Point = targetExists
        ? object.end
        : { x: object.end.x + delta.x, y: object.end.y + delta.y };
      postMoveObjectsById.set(object.id, { ...object, start: nextStart, end: nextEnd });
      movedNonConnectorIds.add(sourceExists ? object.sourceId! : object.targetId!);
      hasSingleEndedMove = true;
    }
  }

  if (movedNonConnectorIds.size === 0) {
    return updates;
  }

  const objectsForConnectorSync = hasSingleEndedMove
    ? objects.map((object) =>
        object.type === "connector" ? (postMoveObjectsById.get(object.id) ?? object) : object,
      )
    : objects;
  const attachedUpdates = computeAttachedConnectorUpdates(
    objectsForConnectorSync,
    movedNonConnectorIds,
    now,
    postMoveObjectsById,
  );

  for (const entry of attachedUpdates) {
    if (!connectorUpdatesHandled.has(entry.id)) {
      updates.push(entry);
    }
  }

  return updates;
}

/**
 * Computes atomic update entries for resizing a non-connector object along with
 * any connectors anchored to it.
 */
export function computeResizeObjectUpdates(
  objects: readonly BoardObject[],
  objectId: string,
  nextRect: Rect,
  now: string = defaultNow(),
): BoardObjectUpdateEntry[] {
  const target = objects.find((object) => object.id === objectId);
  if (!target || target.type === "connector" || target.locked) {
    return [];
  }

  const resizedObject: BoardObject = {
    ...target,
    x: nextRect.x,
    y: nextRect.y,
    width: nextRect.width,
    height: nextRect.height,
    updatedAt: now,
  };

  const updatedById = new Map<string, BoardObject>();
  for (const object of objects) {
    updatedById.set(object.id, object.id === objectId ? resizedObject : object);
  }

  const connectorUpdates = computeAttachedConnectorUpdates(
    objects,
    new Set([objectId]),
    now,
    updatedById,
  );

  return [
    {
      id: objectId,
      patch: {
        x: nextRect.x,
        y: nextRect.y,
        width: nextRect.width,
        height: nextRect.height,
        updatedAt: now,
      },
    },
    ...connectorUpdates,
  ];
}

/**
 * Computes attached connector updates when geometry-affecting properties (such as
 * shapeKind or rotation) change on a non-connector object.
 */
export function computeObjectChangeConnectorUpdates(
  objects: readonly BoardObject[],
  objectId: string,
  patch: BoardObjectPatch,
  now: string = defaultNow(),
): BoardObjectUpdateEntry[] {
  const target = objects.find((object) => object.id === objectId);
  if (!target || target.type === "connector") {
    return [];
  }
  const hasGeometryChange =
    "shapeKind" in patch ||
    "rotation" in patch ||
    "x" in patch ||
    "y" in patch ||
    "width" in patch ||
    "height" in patch;
  if (!hasGeometryChange) {
    return [];
  }

  const nextObject = { ...target, ...patch, id: target.id, type: target.type } as BoardObject;
  const updatedById = new Map<string, BoardObject>();
  for (const object of objects) {
    updatedById.set(object.id, object.id === objectId ? nextObject : object);
  }

  return computeAttachedConnectorUpdates(objects, new Set([objectId]), now, updatedById);
}

/**
 * Computes a resized rectangle from an initial rect, dragged handle, and world delta.
 * Enforces minimum width and height while keeping the opposite edge/corner anchored.
 */
export function computeResizedRect(
  initialRect: Rect,
  handle: ResizeHandle,
  delta: Point,
  minSize: Size,
): Rect {
  const minWidth = Math.max(1, minSize.width);
  const minHeight = Math.max(1, minSize.height);

  let left = initialRect.x;
  let right = initialRect.x + initialRect.width;
  let top = initialRect.y;
  let bottom = initialRect.y + initialRect.height;

  const movesWest = handle === "nw" || handle === "w" || handle === "sw";
  const movesEast = handle === "ne" || handle === "e" || handle === "se";
  const movesNorth = handle === "nw" || handle === "n" || handle === "ne";
  const movesSouth = handle === "sw" || handle === "s" || handle === "se";

  if (movesWest) {
    left = Math.min(initialRect.x + delta.x, right - minWidth);
  }
  if (movesEast) {
    right = Math.max(initialRect.x + initialRect.width + delta.x, left + minWidth);
  }
  if (movesNorth) {
    top = Math.min(initialRect.y + delta.y, bottom - minHeight);
  }
  if (movesSouth) {
    bottom = Math.max(initialRect.y + initialRect.height + delta.y, top + minHeight);
  }

  return {
    x: left,
    y: top,
    width: Math.max(minWidth, right - left),
    height: Math.max(minHeight, bottom - top),
  };
}

/**
 * Computes updated start/end coordinates when dragging a free-floating connector endpoint handle.
 * Clamps endpoint distance so the connector never collapses below minLength.
 */
export function computeResizedConnectorEndpoints(
  initialStart: Point,
  initialEnd: Point,
  handle: ConnectorEndpointHandle,
  delta: Point,
  minLength: number = MIN_CONNECTOR_LENGTH,
): ConnectorEndpoints {
  const fixed = handle === "start" ? initialEnd : initialStart;
  const movingInitial = handle === "start" ? initialStart : initialEnd;
  const candidate: Point = {
    x: movingInitial.x + delta.x,
    y: movingInitial.y + delta.y,
  };

  const dx = candidate.x - fixed.x;
  const dy = candidate.y - fixed.y;
  const dist = Math.hypot(dx, dy);

  let resolved = candidate;
  if (dist < minLength) {
    if (dist === 0) {
      const origDx = movingInitial.x - fixed.x;
      const origDy = movingInitial.y - fixed.y;
      const origDist = Math.hypot(origDx, origDy);
      const ux = origDist > 0 ? origDx / origDist : handle === "start" ? -1 : 1;
      const uy = origDist > 0 ? origDy / origDist : 0;
      resolved = {
        x: fixed.x + ux * minLength,
        y: fixed.y + uy * minLength,
      };
    } else {
      const scale = minLength / dist;
      resolved = {
        x: fixed.x + dx * scale,
        y: fixed.y + dy * scale,
      };
    }
  }

  return handle === "start"
    ? { start: resolved, end: { x: initialEnd.x, y: initialEnd.y } }
    : { start: { x: initialStart.x, y: initialStart.y }, end: resolved };
}

/**
 * Deep-clones objects for duplicate or paste operations, generating independent unique IDs,
 * applying an offset, remapping internal parent/anchor references, clearing dangling
 * connector anchors, unlocking copies, and preserving relative z-order within each band.
 */
export function cloneObjectsForPaste(
  sourceObjects: readonly BoardObject[],
  options?: CloneObjectsOptions,
): BoardObject[] {
  if (sourceObjects.length === 0) {
    return [];
  }

  const idGenerator = options?.idGenerator ?? defaultCloneIdGenerator;
  const now = (options?.now ?? defaultNow)();
  const updatedBy = options?.updatedBy ?? "local-user";
  const offset = options?.offset ?? DUPLICATE_OFFSET;
  const existingObjects = options?.existingObjects ?? [];

  const originalExistingIds = new Set<string>(existingObjects.map((object) => object.id));
  const allocatedIds = new Set<string>(originalExistingIds);
  const idMap = new Map<string, string>();
  for (const object of sourceObjects) {
    let nextId = idGenerator();
    while (allocatedIds.has(nextId)) {
      nextId = idGenerator();
    }
    allocatedIds.add(nextId);
    idMap.set(object.id, nextId);
  }

  // Track next monotonic zIndex per layer band so cloned groups preserve internal order.
  const nextZByBand = new Map<ObjectLayerBand, number>();
  for (const object of existingObjects) {
    const band = getObjectLayerBand(object.type);
    const current = nextZByBand.get(band);
    if (current === undefined || object.zIndex + 1 > current) {
      nextZByBand.set(band, object.zIndex + 1);
    }
  }

  const sortedSources = [...sourceObjects].sort((a, b) => {
    if (a.zIndex !== b.zIndex) {
      return a.zIndex - b.zIndex;
    }
    return a.id.localeCompare(b.id);
  });

  const clonedByOldId = new Map<string, BoardObject>();
  for (const source of sortedSources) {
    const newId = idMap.get(source.id);
    if (!newId) {
      continue;
    }

    const band = getObjectLayerBand(source.type);
    const zIndex = nextZByBand.get(band) ?? OBJECT_LAYER_BASE[source.type];
    nextZByBand.set(band, zIndex + 1);

    const mappedParentId =
      source.parentId !== undefined
        ? (idMap.get(source.parentId) ??
          (originalExistingIds.has(source.parentId) ? source.parentId : undefined))
        : undefined;

    if (source.type === "connector") {
      const nextStart: Point = { x: source.start.x + offset.x, y: source.start.y + offset.y };
      const nextEnd: Point = { x: source.end.x + offset.x, y: source.end.y + offset.y };
      const bounds = computeConnectorBounds(nextStart, nextEnd);
      const mappedSourceId = source.sourceId ? idMap.get(source.sourceId) : undefined;
      const mappedTargetId = source.targetId ? idMap.get(source.targetId) : undefined;
      const hasMappedAnchors = Boolean(mappedSourceId && mappedTargetId);

      const clone: ConnectorObject = {
        ...source,
        id: newId,
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        start: nextStart,
        end: nextEnd,
        zIndex,
        locked: false,
        updatedAt: now,
        updatedBy,
      };

      if (mappedParentId !== undefined) {
        clone.parentId = mappedParentId;
      } else {
        delete clone.parentId;
      }

      if (hasMappedAnchors && mappedSourceId && mappedTargetId) {
        clone.sourceId = mappedSourceId;
        clone.targetId = mappedTargetId;
        if (source.startAnchor) {
          clone.startAnchor = { ...source.startAnchor };
        }
        if (source.endAnchor) {
          clone.endAnchor = { ...source.endAnchor };
        }
      } else {
        delete clone.sourceId;
        delete clone.targetId;
        delete clone.startAnchor;
        delete clone.endAnchor;
      }

      clonedByOldId.set(source.id, clone);
      continue;
    }

    const clone: BoardObject = {
      ...source,
      id: newId,
      x: source.x + offset.x,
      y: source.y + offset.y,
      zIndex,
      locked: false,
      updatedAt: now,
      updatedBy,
    };

    if (mappedParentId !== undefined) {
      clone.parentId = mappedParentId;
    } else {
      delete clone.parentId;
    }

    clonedByOldId.set(source.id, clone);
  }

  return sourceObjects
    .map((source) => clonedByOldId.get(source.id))
    .filter((item): item is BoardObject => item !== undefined);
}

function computeBandReorderUpdates(
  objects: readonly BoardObject[],
  selectedIds: readonly string[],
  direction: "forward" | "backward",
  now: string,
): BoardObjectUpdateEntry[] {
  if (selectedIds.length === 0) {
    return [];
  }

  const selectedSet = new Set(selectedIds);
  const bands = new Map<ObjectLayerBand, BoardObject[]>();
  for (const object of objects) {
    const band = getObjectLayerBand(object.type);
    const list = bands.get(band);
    if (list) {
      list.push(object);
    } else {
      bands.set(band, [object]);
    }
  }

  const updates: BoardObjectUpdateEntry[] = [];

  for (const [band, bandObjects] of bands.entries()) {
    if (bandObjects.length < 2) {
      continue;
    }

    const hasMovableSelected = bandObjects.some(
      (object) => selectedSet.has(object.id) && !object.locked,
    );
    if (!hasMovableSelected) {
      continue;
    }

    const ordered = [...bandObjects].sort((a, b) => {
      if (a.zIndex !== b.zIndex) {
        return a.zIndex - b.zIndex;
      }
      return a.id.localeCompare(b.id);
    });

    const isMovable = (object: BoardObject) => selectedSet.has(object.id) && !object.locked;
    let moved = false;

    if (direction === "forward") {
      for (let i = ordered.length - 2; i >= 0; i -= 1) {
        const current = ordered[i];
        const next = ordered[i + 1];
        if (current && next && isMovable(current) && !isMovable(next)) {
          ordered[i] = next;
          ordered[i + 1] = current;
          moved = true;
        }
      }
    } else {
      for (let i = 1; i < ordered.length; i += 1) {
        const prev = ordered[i - 1];
        const current = ordered[i];
        if (prev && current && isMovable(current) && !isMovable(prev)) {
          ordered[i - 1] = current;
          ordered[i] = prev;
          moved = true;
        }
      }
    }

    if (!moved) {
      continue;
    }

    const baseZ = Math.min(
      OBJECT_LAYER_BASE[bandObjects[0]?.type ?? (band === "foreground" ? "sticky_note" : band)],
      ...bandObjects.map((object) => object.zIndex),
    );

    ordered.forEach((object, index) => {
      const nextZ = baseZ + index;
      if (object.zIndex !== nextZ) {
        updates.push({
          id: object.id,
          patch: { zIndex: nextZ, updatedAt: now },
        });
      }
    });
  }

  return updates;
}

/**
 * Brings selected unlocked objects one step forward within their layer bands,
 * preserving relative stacking order among multi-selected objects.
 */
export function computeBringForwardUpdates(
  objects: readonly BoardObject[],
  selectedIds: readonly string[],
  now: string = defaultNow(),
): BoardObjectUpdateEntry[] {
  return computeBandReorderUpdates(objects, selectedIds, "forward", now);
}

/**
 * Sends selected unlocked objects one step backward within their layer bands,
 * preserving relative stacking order among multi-selected objects.
 */
export function computeSendBackwardUpdates(
  objects: readonly BoardObject[],
  selectedIds: readonly string[],
  now: string = defaultNow(),
): BoardObjectUpdateEntry[] {
  return computeBandReorderUpdates(objects, selectedIds, "backward", now);
}

function computeBandExtremeReorderUpdates(
  objects: readonly BoardObject[],
  selectedIds: readonly string[],
  destination: "front" | "back",
  now: string,
): BoardObjectUpdateEntry[] {
  if (selectedIds.length === 0) {
    return [];
  }

  const selectedSet = new Set(selectedIds);
  const bands = new Map<ObjectLayerBand, BoardObject[]>();
  for (const object of objects) {
    const band = getObjectLayerBand(object.type);
    const list = bands.get(band);
    if (list) {
      list.push(object);
    } else {
      bands.set(band, [object]);
    }
  }

  const updates: BoardObjectUpdateEntry[] = [];

  for (const [band, bandObjects] of bands.entries()) {
    if (bandObjects.length < 2) {
      continue;
    }

    const ordered = [...bandObjects].sort((a, b) => {
      if (a.zIndex !== b.zIndex) {
        return a.zIndex - b.zIndex;
      }
      return a.id.localeCompare(b.id);
    });

    const movable = ordered.filter((object) => selectedSet.has(object.id) && !object.locked);
    if (movable.length === 0) {
      continue;
    }

    const stationary = ordered.filter((object) => !(selectedSet.has(object.id) && !object.locked));
    const reordered = destination === "front" ? [...stationary, ...movable] : [...movable, ...stationary];

    const unchanged = reordered.every((object, index) => object.id === ordered[index]?.id);
    if (unchanged) {
      continue;
    }

    const baseZ = Math.min(
      OBJECT_LAYER_BASE[bandObjects[0]?.type ?? (band === "foreground" ? "sticky_note" : band)],
      ...bandObjects.map((object) => object.zIndex),
    );

    reordered.forEach((object, index) => {
      const nextZ = baseZ + index;
      if (object.zIndex !== nextZ) {
        updates.push({
          id: object.id,
          patch: { zIndex: nextZ, updatedAt: now },
        });
      }
    });
  }

  return updates;
}

/**
 * Brings selected unlocked objects to the very front of their layer bands,
 * preserving relative stacking order among multi-selected objects.
 */
export function computeBringToFrontUpdates(
  objects: readonly BoardObject[],
  selectedIds: readonly string[],
  now: string = defaultNow(),
): BoardObjectUpdateEntry[] {
  return computeBandExtremeReorderUpdates(objects, selectedIds, "front", now);
}

/**
 * Sends selected unlocked objects to the very back of their layer bands,
 * preserving relative stacking order among multi-selected objects.
 */
export function computeSendToBackUpdates(
  objects: readonly BoardObject[],
  selectedIds: readonly string[],
  now: string = defaultNow(),
): BoardObjectUpdateEntry[] {
  return computeBandExtremeReorderUpdates(objects, selectedIds, "back", now);
}

/**
 * Computes lock/unlock updates for selected objects whose locked flag would change.
 */
export function computeLockUpdates(
  objects: readonly BoardObject[],
  selectedIds: readonly string[],
  locked: boolean,
  now: string = defaultNow(),
): BoardObjectUpdateEntry[] {
  const selectedSet = new Set(selectedIds);
  const updates: BoardObjectUpdateEntry[] = [];
  for (const object of objects) {
    if (!selectedSet.has(object.id)) {
      continue;
    }
    if (Boolean(object.locked) !== locked) {
      updates.push({
        id: object.id,
        patch: { locked, updatedAt: now },
      });
    }
  }
  return updates;
}

const ROTATION_CARDINAL_ANGLES: readonly number[] = [-90, 0, 90, 180];

/**
 * Returns true when a board object supports interactive rotation.
 * Connectors are defined by start/end points and frames contain child coordinates.
 */
export function isRotatableObject(object: BoardObject): boolean {
  return object.type === "sticky_note" || object.type === "shape" || object.type === "text";
}

/**
 * Returns a board object's normalized rotation in degrees, or 0 if unrotated/non-rotatable.
 */
export function getObjectRotationDegrees(object: BoardObject): number {
  if (!isRotatableObject(object)) {
    return 0;
  }
  const value = (object as { rotation?: unknown }).rotation;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 0;
  }
  return normalizeRotationDegrees(value);
}

/**
 * Wraps any finite angle in degrees into the canonical (-180, 180] range,
 * cleaning tiny floating-point residuals near zero and avoiding -0.
 */
export function normalizeRotationDegrees(deg: number): number {
  if (!Number.isFinite(deg)) {
    return 0;
  }
  let normalized = ((deg % 360) + 360) % 360;
  if (normalized > 180) {
    normalized -= 360;
  }
  if (Math.abs(normalized) < 1e-6 || Math.abs(normalized - 360) < 1e-6) {
    return 0;
  }
  if (Math.abs(normalized + 180) < 1e-6) {
    return 180;
  }
  return Math.round(normalized * 100) / 100;
}

/**
 * Snaps a rotation angle in degrees either to a fixed step (e.g. 15° with Shift)
 * or magnetically near cardinal angles (0°, ±90°, 180°) when dragging freely.
 */
export function snapRotationDegrees(
  deg: number,
  options?: { readonly step?: number; readonly magneticThreshold?: number },
): number {
  const normalized = normalizeRotationDegrees(deg);
  const step = options?.step;
  if (typeof step === "number" && Number.isFinite(step) && step > 0) {
    return normalizeRotationDegrees(Math.round(normalized / step) * step);
  }
  const magneticThreshold = options?.magneticThreshold ?? 0;
  if (magneticThreshold > 0) {
    for (const cardinal of ROTATION_CARDINAL_ANGLES) {
      if (Math.abs(normalized - cardinal) <= magneticThreshold) {
        return cardinal;
      }
    }
  }
  return normalizeRotationDegrees(Math.round(normalized * 10) / 10);
}

/**
 * Computes the clockwise angle in degrees from straight up (12 o'clock = 0°)
 * around `center` toward `pointer`.
 */
export function computeRotationAngleDegrees(center: Point, pointer: Point): number {
  const dx = pointer.x - center.x;
  const dy = pointer.y - center.y;
  const rad = Math.atan2(dx, -dy);
  return normalizeRotationDegrees((rad * 180) / Math.PI);
}

/**
 * Rotates a 2D vector clockwise by `rad` radians around the origin.
 */
export function rotatePoint(point: Point, rad: number): Point {
  if (Math.abs(rad) < 1e-9) {
    return { x: point.x, y: point.y };
  }
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: point.x * cos - point.y * sin,
    y: point.x * sin + point.y * cos,
  };
}
