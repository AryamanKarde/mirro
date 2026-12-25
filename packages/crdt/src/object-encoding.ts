import type { BoardObject, ConnectorAnchor, Point2D } from "@mirro/shared";
import * as Y from "yjs";

/**
 * Canonical Yjs root keys for a Mirro board document.
 *
 * Schema v2 stores each board object as a nested `Y.Map<unknown>` keyed by
 * `object.id` inside the root `objects` `Y.Map`, with collaborative text fields
 * (`text` on sticky_note/shape/text, `title` on frame) stored as `Y.Text`.
 *
 * Reads transparently fall back to legacy v1 plain-object entries so existing
 * PostgreSQL snapshots remain fully compatible and upgrade lazily on write.
 */
export const BOARD_DOC_KEYS = {
  objects: "objects",
  meta: "meta",
} as const;

export const BOARD_META_KEYS = {
  title: "title",
  schemaVersion: "schemaVersion",
} as const;

export const BOARD_DOC_SCHEMA_VERSION = 2;

export type BoardObjectMapEntry = Y.Map<unknown> | BoardObject;

const TEXT_FIELDS_BY_TYPE: Readonly<Partial<Record<BoardObject["type"], ReadonlySet<string>>>> = {
  sticky_note: new Set(["text"]),
  shape: new Set(["text"]),
  text: new Set(["text"]),
  frame: new Set(["title"]),
};

function isTextField(objectType: BoardObject["type"], key: string): boolean {
  return TEXT_FIELDS_BY_TYPE[objectType]?.has(key) ?? false;
}

function clonePoint(point: Point2D): Point2D {
  return { x: point.x, y: point.y };
}

function cloneAnchor(anchor: ConnectorAnchor): ConnectorAnchor {
  return {
    mode: anchor.mode,
    rx: anchor.rx,
    ry: anchor.ry,
    ...(anchor.side !== undefined ? { side: anchor.side } : {}),
  };
}

function cloneValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(cloneValue);
  }
  const obj = value as Record<string, unknown>;
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      copy[k] = cloneValue(v);
    }
  }
  return copy;
}

/**
 * Checks whether a value in the `objects` Y.Map is a nested Y.Map entry (v2).
 */
export function isYMapEntry(value: unknown): value is Y.Map<unknown> {
  return value instanceof Y.Map;
}

/**
 * Computes the minimal prefix/suffix diff between the current Y.Text content
 * and `nextText`, applying delete+insert inside the caller's active Yjs
 * transaction so concurrent character-level edits merge cleanly.
 */
export function applyMinimalTextDiff(yText: Y.Text, nextText: string): boolean {
  const current = yText.toString();
  if (current === nextText) {
    return false;
  }

  let start = 0;
  const minLen = Math.min(current.length, nextText.length);
  while (start < minLen && current.charCodeAt(start) === nextText.charCodeAt(start)) {
    start += 1;
  }

  let currentEnd = current.length;
  let nextEnd = nextText.length;
  while (
    currentEnd > start &&
    nextEnd > start &&
    current.charCodeAt(currentEnd - 1) === nextText.charCodeAt(nextEnd - 1)
  ) {
    currentEnd -= 1;
    nextEnd -= 1;
  }

  const deleteLen = currentEnd - start;
  const insertText = nextText.slice(start, nextEnd);
  if (deleteLen > 0) {
    yText.delete(start, deleteLen);
  }
  if (insertText.length > 0) {
    yText.insert(start, insertText);
  }
  return true;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return false;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Sets a single property inside a nested object `Y.Map`, using `Y.Text` for
 * collaborative text keys and defensive clones for nested value objects.
 */
function setFieldInObjectMap(
  yMap: Y.Map<unknown>,
  objectType: BoardObject["type"],
  key: string,
  value: unknown,
): boolean {
  if (value === undefined) {
    if (yMap.has(key)) {
      yMap.delete(key);
      return true;
    }
    return false;
  }

  if (isTextField(objectType, key) && typeof value === "string") {
    const existing = yMap.get(key);
    if (existing instanceof Y.Text) {
      return applyMinimalTextDiff(existing, value);
    }
    const yText = new Y.Text(value);
    yMap.set(key, yText);
    return true;
  }

  const nextValue = cloneValue(value);
  const existing = yMap.get(key);
  if (existing !== undefined && !(existing instanceof Y.AbstractType) && valuesEqual(existing, nextValue)) {
    return false;
  }
  yMap.set(key, nextValue);
  return true;
}

/**
 * Writes a full `BoardObject` into the root `objects` Y.Map as a nested `Y.Map`
 * with `Y.Text` for collaborative text fields. Reuses an existing `Y.Map` if
 * present so concurrent updates on untouched fields are preserved.
 */
export function writeBoardObjectToMap(
  objectsMap: Y.Map<BoardObjectMapEntry>,
  object: BoardObject,
): boolean {
  const existing = objectsMap.get(object.id);
  let yMap: Y.Map<unknown>;

  if (isYMapEntry(existing) && existing.get("type") === object.type) {
    yMap = existing;
  } else {
    yMap = new Y.Map<unknown>();
    // Attach to the Y.Doc BEFORE reading/writing nested fields to avoid Yjs detached-type warnings.
    objectsMap.set(object.id, yMap);
    for (const [key, value] of Object.entries(object)) {
      if (value !== undefined) {
        setFieldInObjectMap(yMap, object.type, key, value);
      }
    }
    return true;
  }

  let changed = false;
  const record = object as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(record)) {
    if (key === "id" || key === "type") {
      continue;
    }
    if (setFieldInObjectMap(yMap, object.type, key, value)) {
      changed = true;
    }
  }

  const keysToDelete: string[] = [];
  yMap.forEach((_val, key) => {
    if (key !== "id" && key !== "type" && !(key in record)) {
      keysToDelete.push(key);
    }
  });
  for (const key of keysToDelete) {
    yMap.delete(key);
    changed = true;
  }

  return changed;
}

/**
 * Ensures the entry at `id` is a nested `Y.Map` (lazily upgrading legacy v1
 * flat objects inside the caller's active transaction).
 */
export function ensureObjectYMap(
  objectsMap: Y.Map<BoardObjectMapEntry>,
  id: string,
): Y.Map<unknown> | null {
  const existing = objectsMap.get(id);
  if (!existing) {
    return null;
  }
  if (isYMapEntry(existing)) {
    return existing;
  }
  const yMap = new Y.Map<unknown>();
  // Attach to the Y.Doc BEFORE populating fields.
  objectsMap.set(id, yMap);
  for (const [key, value] of Object.entries(existing)) {
    if (value !== undefined) {
      setFieldInObjectMap(yMap, existing.type, key, value);
    }
  }
  return yMap;
}

/**
 * Applies a partial field-level patch directly onto an object's nested `Y.Map`
 * so concurrent edits to disjoint fields (or disjoint ranges of `Y.Text`) merge
 * cleanly without overwriting each other.
 */
export function patchBoardObjectEntry(
  objectsMap: Y.Map<BoardObjectMapEntry>,
  id: string,
  patch: Record<string, unknown>,
): boolean {
  const yMap = ensureObjectYMap(objectsMap, id);
  if (!yMap) {
    return false;
  }
  const objectType = yMap.get("type") as BoardObject["type"] | undefined;
  if (!objectType) {
    return false;
  }

  let changed = false;
  for (const [key, value] of Object.entries(patch)) {
    if (key === "id" || key === "type") {
      continue;
    }
    if (setFieldInObjectMap(yMap, objectType, key, value)) {
      changed = true;
    }
  }
  return changed;
}

/**
 * Decodes either a v2 nested `Y.Map` (with `Y.Text` fields) or a legacy v1
 * plain `BoardObject` into a plain immutable `BoardObject`.
 */
export function readBoardObjectFromEntry(raw: BoardObjectMapEntry | undefined): BoardObject | undefined {
  if (!raw) {
    return undefined;
  }

  if (!isYMapEntry(raw)) {
    return cloneBoardObjectPlain(raw);
  }

  const record: Record<string, unknown> = {};
  raw.forEach((value, key) => {
    if (value instanceof Y.Text) {
      record[key] = value.toString();
    } else if (value instanceof Y.Map) {
      record[key] = value.toJSON();
    } else if (value instanceof Y.Array) {
      record[key] = value.toJSON();
    } else {
      record[key] = cloneValue(value);
    }
  });

  if (typeof record["id"] !== "string" || typeof record["type"] !== "string") {
    return undefined;
  }
  return record as unknown as BoardObject;
}

export function cloneBoardObjectPlain<T extends BoardObject>(object: T): T {
  if (object.type === "connector") {
    return {
      ...object,
      start: clonePoint(object.start),
      end: clonePoint(object.end),
      ...(object.startAnchor ? { startAnchor: cloneAnchor(object.startAnchor) } : {}),
      ...(object.endAnchor ? { endAnchor: cloneAnchor(object.endAnchor) } : {}),
    };
  }
  return { ...object };
}

/**
 * Checks if two BoardObjects are deeply identical (ignoring no fields).
 */
export function areBoardObjectsEqual(a: BoardObject, b: BoardObject): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
