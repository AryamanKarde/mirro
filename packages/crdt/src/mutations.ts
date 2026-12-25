import { computeConnectorBounds, type BoardObjectPatch } from "@mirro/canvas-engine";
import type { BoardObject, ConnectorAnchor, Point2D } from "@mirro/shared";
import * as Y from "yjs";
import {
  BOARD_DOC_KEYS,
  BOARD_META_KEYS,
  ensureObjectYMap,
  isYMapEntry,
  patchBoardObjectEntry,
  readBoardObjectFromEntry,
  writeBoardObjectToMap,
  type BoardObjectMapEntry,
} from "./object-encoding.js";
import type { BoardTransactionOrigin } from "./origins.js";

export const STYLE_PATCH_KEYS = new Set([
  "backgroundColor",
  "textColor",
  "fillColor",
  "strokeColor",
  "strokeWidth",
  "borderColor",
  "color",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "underline",
  "strikethrough",
  "align",
  "rotation",
  "lineStyle",
  "startArrow",
  "endArrow",
  "routeType",
]);

export interface ObjectMoveTarget {
  readonly id: string;
  readonly x: number;
  readonly y: number;
}

export interface ObjectMoveDeltaInput {
  readonly ids: readonly string[];
  readonly delta: Point2D;
}

export type MoveObjectsInput = readonly ObjectMoveTarget[] | ObjectMoveDeltaInput;

export interface ObjectResizeTarget {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly start?: Point2D;
  readonly end?: Point2D;
  readonly startAnchor?: ConnectorAnchor | undefined;
  readonly endAnchor?: ConnectorAnchor | undefined;
}

export interface ObjectStyleUpdate {
  readonly id: string;
  readonly style: Readonly<Record<string, unknown>>;
}

export interface ObjectReorderUpdate {
  readonly id: string;
  readonly zIndex: number;
}

export interface ReplaceObjectsResult {
  readonly update: Uint8Array;
  readonly added: number;
  readonly updated: number;
  readonly deleted: number;
  readonly titleChanged: boolean;
}

function getObjectsMap(doc: Y.Doc): Y.Map<BoardObjectMapEntry> {
  return doc.getMap<BoardObjectMapEntry>(BOARD_DOC_KEYS.objects);
}

function getMetaMap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap<unknown>(BOARD_DOC_KEYS.meta);
}

function runMutationTransaction(
  doc: Y.Doc,
  origin: BoardTransactionOrigin,
  mutate: (objects: Y.Map<BoardObjectMapEntry>, meta: Y.Map<unknown>) => void,
): Uint8Array {
  const beforeVector = Y.encodeStateVector(doc);
  doc.transact(() => {
    mutate(getObjectsMap(doc), getMetaMap(doc));
  }, origin);
  return Y.encodeStateAsUpdate(doc, beforeVector);
}

function stampMeta(patch: Record<string, unknown>, actorId?: string, now?: string): Record<string, unknown> {
  const out: Record<string, unknown> = { ...patch };
  if (now !== undefined && out["updatedAt"] === undefined) {
    out["updatedAt"] = now;
  }
  if (actorId !== undefined && out["updatedBy"] === undefined) {
    out["updatedBy"] = actorId;
  }
  return out;
}

function isDeltaMoveInput(input: MoveObjectsInput): input is ObjectMoveDeltaInput {
  return !Array.isArray(input) && "ids" in input && "delta" in input;
}

function ensureConnectorBounds(
  current: BoardObject,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  if (current.type !== "connector") {
    return patch;
  }
  const hasExplicitBounds =
    typeof patch["x"] === "number" &&
    typeof patch["y"] === "number" &&
    typeof patch["width"] === "number" &&
    typeof patch["height"] === "number";
  if (!hasExplicitBounds && ("start" in patch || "end" in patch)) {
    const start = (patch["start"] as Point2D | undefined) ?? current.start;
    const end = (patch["end"] as Point2D | undefined) ?? current.end;
    const bounds = computeConnectorBounds(start, end);
    return {
      ...patch,
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    };
  }
  return patch;
}

/**
 * Inserts a new board object into the Y.Doc using field-level nested Y.Map + Y.Text.
 * Throws if an object with the same id already exists.
 */
export function createObject(
  doc: Y.Doc,
  object: BoardObject,
  origin: BoardTransactionOrigin,
): Uint8Array {
  const objectsMap = getObjectsMap(doc);
  if (objectsMap.has(object.id)) {
    throw new Error(`Board object with id "${object.id}" already exists`);
  }
  return runMutationTransaction(doc, origin, (objects) => {
    writeBoardObjectToMap(objects, object);
  });
}

/**
 * Atomically inserts multiple board objects inside a single Yjs transaction.
 */
export function createObjects(
  doc: Y.Doc,
  objectsToCreate: readonly BoardObject[],
  origin: BoardTransactionOrigin,
): Uint8Array {
  if (objectsToCreate.length === 0) {
    return new Uint8Array(0);
  }
  const objectsMap = getObjectsMap(doc);
  const seen = new Set<string>();
  for (const object of objectsToCreate) {
    if (objectsMap.has(object.id) || seen.has(object.id)) {
      throw new Error(`Board object with id "${object.id}" already exists`);
    }
    seen.add(object.id);
  }
  return runMutationTransaction(doc, origin, (objects) => {
    for (const object of objectsToCreate) {
      writeBoardObjectToMap(objects, object);
    }
  });
}

/**
 * Applies a field-level partial update to an existing board object.
 * Collaborative text fields (`text`, `title`) are updated using minimal Y.Text diffs.
 * Returns null if the object does not exist.
 */
export function updateObject(
  doc: Y.Doc,
  id: string,
  patch: BoardObjectPatch | Record<string, unknown>,
  origin: BoardTransactionOrigin,
): { object: BoardObject; update: Uint8Array } | null {
  const objectsMap = getObjectsMap(doc);
  const current = readBoardObjectFromEntry(objectsMap.get(id));
  if (!current) {
    return null;
  }

  const normalizedPatch = ensureConnectorBounds(current, patch as Record<string, unknown>);
  const update = runMutationTransaction(doc, origin, (objects) => {
    patchBoardObjectEntry(objects, id, normalizedPatch);
  });

  const next = readBoardObjectFromEntry(objectsMap.get(id));
  if (!next) {
    return null;
  }
  return { object: next, update };
}

/**
 * Applies a batch of partial object updates atomically inside one Yjs transaction.
 */
export function updateObjects(
  doc: Y.Doc,
  updates: readonly { id: string; patch: BoardObjectPatch | Record<string, unknown> }[],
  origin: BoardTransactionOrigin,
): { objects: BoardObject[]; update: Uint8Array } {
  if (updates.length === 0) {
    return { objects: [], update: new Uint8Array(0) };
  }
  const objectsMap = getObjectsMap(doc);
  const prepared: { id: string; patch: Record<string, unknown> }[] = [];
  for (const entry of updates) {
    const current = readBoardObjectFromEntry(objectsMap.get(entry.id));
    if (!current) {
      throw new Error(`Board object with id "${entry.id}" was not found`);
    }
    prepared.push({
      id: entry.id,
      patch: ensureConnectorBounds(current, entry.patch as Record<string, unknown>),
    });
  }

  const update = runMutationTransaction(doc, origin, (objects) => {
    for (const entry of prepared) {
      patchBoardObjectEntry(objects, entry.id, entry.patch);
    }
  });

  const resultObjects: BoardObject[] = [];
  for (const entry of prepared) {
    const updated = readBoardObjectFromEntry(objectsMap.get(entry.id));
    if (updated) {
      resultObjects.push(updated);
    }
  }
  return { objects: resultObjects, update };
}

/**
 * Deletes a single board object by id from the Y.Doc.
 * Returns null if the object does not exist.
 */
export function deleteObject(
  doc: Y.Doc,
  id: string,
  origin: BoardTransactionOrigin,
): Uint8Array | null {
  const objectsMap = getObjectsMap(doc);
  if (!objectsMap.has(id)) {
    return null;
  }
  return runMutationTransaction(doc, origin, (objects) => {
    objects.delete(id);
  });
}

/**
 * Atomically deletes multiple board objects inside one Yjs transaction.
 */
export function deleteObjects(
  doc: Y.Doc,
  ids: readonly string[],
  origin: BoardTransactionOrigin,
): { deletedCount: number; update: Uint8Array } {
  if (ids.length === 0) {
    return { deletedCount: 0, update: new Uint8Array(0) };
  }
  const objectsMap = getObjectsMap(doc);
  const toDelete = Array.from(new Set(ids)).filter((id) => objectsMap.has(id));
  if (toDelete.length === 0) {
    return { deletedCount: 0, update: new Uint8Array(0) };
  }
  const update = runMutationTransaction(doc, origin, (objects) => {
    for (const id of toDelete) {
      objects.delete(id);
    }
  });
  return { deletedCount: toDelete.length, update };
}

/**
 * Moves one or more board objects either by a shared relative delta or to
 * explicit absolute coordinates. Connectors automatically shift both endpoints.
 */
export function moveObjects(
  doc: Y.Doc,
  input: MoveObjectsInput,
  origin: BoardTransactionOrigin,
  options?: { actorId?: string; now?: string },
): { objects: BoardObject[]; update: Uint8Array } {
  const objectsMap = getObjectsMap(doc);
  const patches: { id: string; patch: Record<string, unknown> }[] = [];

  if (isDeltaMoveInput(input)) {
    const dx = input.delta.x;
    const dy = input.delta.y;
    if (dx === 0 && dy === 0) {
      return { objects: [], update: new Uint8Array(0) };
    }
    const uniqueIds = Array.from(new Set(input.ids));
    for (const id of uniqueIds) {
      const current = readBoardObjectFromEntry(objectsMap.get(id));
      if (!current) {
        continue;
      }
      const nextPatch: Record<string, unknown> = {
        x: current.x + dx,
        y: current.y + dy,
      };
      if (current.type === "connector") {
        nextPatch["start"] = { x: current.start.x + dx, y: current.start.y + dy };
        nextPatch["end"] = { x: current.end.x + dx, y: current.end.y + dy };
      }
      patches.push({ id, patch: stampMeta(nextPatch, options?.actorId, options?.now) });
    }
  } else {
    for (const target of input) {
      const current = readBoardObjectFromEntry(objectsMap.get(target.id));
      if (!current) {
        continue;
      }
      const dx = target.x - current.x;
      const dy = target.y - current.y;
      const nextPatch: Record<string, unknown> = { x: target.x, y: target.y };
      if (current.type === "connector") {
        nextPatch["start"] = { x: current.start.x + dx, y: current.start.y + dy };
        nextPatch["end"] = { x: current.end.x + dx, y: current.end.y + dy };
      }
      patches.push({ id: target.id, patch: stampMeta(nextPatch, options?.actorId, options?.now) });
    }
  }

  if (patches.length === 0) {
    return { objects: [], update: new Uint8Array(0) };
  }

  const update = runMutationTransaction(doc, origin, (objects) => {
    for (const item of patches) {
      patchBoardObjectEntry(objects, item.id, item.patch);
    }
  });

  const resultObjects: BoardObject[] = [];
  for (const item of patches) {
    const obj = readBoardObjectFromEntry(objectsMap.get(item.id));
    if (obj) {
      resultObjects.push(obj);
    }
  }
  return { objects: resultObjects, update };
}

/**
 * Resizes one or more board objects atomically inside a single Yjs transaction.
 */
export function resizeObjects(
  doc: Y.Doc,
  resizes: readonly ObjectResizeTarget[],
  origin: BoardTransactionOrigin,
  options?: { actorId?: string; now?: string },
): { objects: BoardObject[]; update: Uint8Array } {
  if (resizes.length === 0) {
    return { objects: [], update: new Uint8Array(0) };
  }
  const objectsMap = getObjectsMap(doc);
  const patches: { id: string; patch: Record<string, unknown> }[] = [];

  for (const target of resizes) {
    if (!Number.isFinite(target.width) || target.width <= 0 || !Number.isFinite(target.height) || target.height <= 0) {
      throw new Error(`Invalid resize dimensions for object "${target.id}"`);
    }
    const current = readBoardObjectFromEntry(objectsMap.get(target.id));
    if (!current) {
      continue;
    }
    const nextPatch: Record<string, unknown> = {
      x: target.x,
      y: target.y,
      width: target.width,
      height: target.height,
    };
    if (current.type === "connector") {
      if (target.start) nextPatch["start"] = target.start;
      if (target.end) nextPatch["end"] = target.end;
      if ("startAnchor" in target) nextPatch["startAnchor"] = target.startAnchor;
      if ("endAnchor" in target) nextPatch["endAnchor"] = target.endAnchor;
    }
    patches.push({ id: target.id, patch: stampMeta(nextPatch, options?.actorId, options?.now) });
  }

  if (patches.length === 0) {
    return { objects: [], update: new Uint8Array(0) };
  }

  const update = runMutationTransaction(doc, origin, (objects) => {
    for (const item of patches) {
      patchBoardObjectEntry(objects, item.id, item.patch);
    }
  });

  const resultObjects: BoardObject[] = [];
  for (const item of patches) {
    const obj = readBoardObjectFromEntry(objectsMap.get(item.id));
    if (obj) {
      resultObjects.push(obj);
    }
  }
  return { objects: resultObjects, update };
}

/**
 * Updates style-only properties on one or more board objects.
 * Rejects non-style keys so layout/identity changes stay explicit.
 */
export function updateObjectStyle(
  doc: Y.Doc,
  updates: readonly ObjectStyleUpdate[],
  origin: BoardTransactionOrigin,
  options?: { actorId?: string; now?: string },
): { objects: BoardObject[]; update: Uint8Array } {
  if (updates.length === 0) {
    return { objects: [], update: new Uint8Array(0) };
  }
  const objectsMap = getObjectsMap(doc);
  const patches: { id: string; patch: Record<string, unknown> }[] = [];

  for (const entry of updates) {
    for (const key of Object.keys(entry.style)) {
      if (!STYLE_PATCH_KEYS.has(key)) {
        throw new Error(`Property "${key}" is not a valid style field`);
      }
    }
    if (!objectsMap.has(entry.id)) {
      continue;
    }
    patches.push({
      id: entry.id,
      patch: stampMeta(entry.style, options?.actorId, options?.now),
    });
  }

  if (patches.length === 0) {
    return { objects: [], update: new Uint8Array(0) };
  }

  const update = runMutationTransaction(doc, origin, (objects) => {
    for (const item of patches) {
      patchBoardObjectEntry(objects, item.id, item.patch);
    }
  });

  const resultObjects: BoardObject[] = [];
  for (const item of patches) {
    const obj = readBoardObjectFromEntry(objectsMap.get(item.id));
    if (obj) {
      resultObjects.push(obj);
    }
  }
  return { objects: resultObjects, update };
}

/**
 * Reorders one or more board objects by updating their deterministic `zIndex`.
 */
export function reorderObjects(
  doc: Y.Doc,
  updates: readonly ObjectReorderUpdate[],
  origin: BoardTransactionOrigin,
  options?: { actorId?: string; now?: string },
): { objects: BoardObject[]; update: Uint8Array } {
  if (updates.length === 0) {
    return { objects: [], update: new Uint8Array(0) };
  }
  const objectsMap = getObjectsMap(doc);
  const patches: { id: string; patch: Record<string, unknown> }[] = [];

  for (const entry of updates) {
    if (!Number.isInteger(entry.zIndex)) {
      throw new Error(`Invalid zIndex for object "${entry.id}": must be an integer`);
    }
    if (!objectsMap.has(entry.id)) {
      continue;
    }
    patches.push({
      id: entry.id,
      patch: stampMeta({ zIndex: entry.zIndex }, options?.actorId, options?.now),
    });
  }

  if (patches.length === 0) {
    return { objects: [], update: new Uint8Array(0) };
  }

  const update = runMutationTransaction(doc, origin, (objects) => {
    for (const item of patches) {
      patchBoardObjectEntry(objects, item.id, item.patch);
    }
  });

  const resultObjects: BoardObject[] = [];
  for (const item of patches) {
    const obj = readBoardObjectFromEntry(objectsMap.get(item.id));
    if (obj) {
      resultObjects.push(obj);
    }
  }
  return { objects: resultObjects, update };
}

/**
 * Updates board-level metadata fields (e.g., title) inside the Y.Doc meta map.
 */
export function updateBoardMeta(
  doc: Y.Doc,
  patch: { title?: string; updatedAt?: string },
  origin: BoardTransactionOrigin,
): Uint8Array {
  return runMutationTransaction(doc, origin, (_objects, meta) => {
    if (patch.title !== undefined) {
      meta.set(BOARD_META_KEYS.title, patch.title);
    }
    if (patch.updatedAt !== undefined) {
      meta.set("updatedAt", patch.updatedAt);
    }
  });
}

function stableJsonEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Reconciles the Y.Doc objects map (and optional title metadata) to match the
 * provided object list using field-level updates, returning accurate change
 * counts for permission enforcement and the minimal incremental Yjs update.
 */
export function replaceObjects(
  doc: Y.Doc,
  nextObjects: readonly BoardObject[],
  nextTitle: string | undefined,
  origin: BoardTransactionOrigin,
): ReplaceObjectsResult {
  const existingMap = getObjectsMap(doc);
  const nextById = new Map<string, BoardObject>();
  for (const object of nextObjects) {
    nextById.set(object.id, object);
  }

  let added = 0;
  let updated = 0;
  let deleted = 0;

  const toDelete: string[] = [];
  existingMap.forEach((raw, id) => {
    const current = readBoardObjectFromEntry(raw);
    const incoming = nextById.get(id);
    if (!incoming) {
      toDelete.push(id);
      deleted += 1;
    } else if (!current || !stableJsonEqual(current, incoming)) {
      updated += 1;
    }
  });

  const toWrite: BoardObject[] = [];
  for (const object of nextObjects) {
    const raw = existingMap.get(object.id);
    const current = readBoardObjectFromEntry(raw);
    if (!current) {
      added += 1;
      toWrite.push(object);
    } else if (!stableJsonEqual(current, object) || !isYMapEntry(raw)) {
      toWrite.push(object);
    }
  }

  const metaMap = getMetaMap(doc);
  const currentTitle = metaMap.get(BOARD_META_KEYS.title);
  const titleChanged = nextTitle !== undefined && nextTitle !== currentTitle;

  const update = runMutationTransaction(doc, origin, (objects, meta) => {
    for (const id of toDelete) {
      objects.delete(id);
    }
    for (const object of toWrite) {
      writeBoardObjectToMap(objects, object);
    }
    if (titleChanged && nextTitle !== undefined) {
      meta.set(BOARD_META_KEYS.title, nextTitle);
    }
  });

  return { update, added, updated, deleted, titleChanged };
}

/**
 * Ensures any legacy v1 plain object entry in the Y.Doc is converted to v2 nested Y.Map.
 */
export function upgradeLegacyObjectsInDoc(
  doc: Y.Doc,
  origin: BoardTransactionOrigin,
): Uint8Array {
  const objectsMap = getObjectsMap(doc);
  const legacyIds: string[] = [];
  objectsMap.forEach((value, key) => {
    if (!isYMapEntry(value)) {
      legacyIds.push(key);
    }
  });
  if (legacyIds.length === 0) {
    return new Uint8Array(0);
  }
  return runMutationTransaction(doc, origin, (objects) => {
    for (const id of legacyIds) {
      ensureObjectYMap(objects, id);
    }
  });
}
