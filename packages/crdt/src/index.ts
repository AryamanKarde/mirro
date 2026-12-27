import type { BoardObject } from "@mirro/shared";
import * as Y from "yjs";
import {
  deleteObject,
  replaceObjects,
  updateObject,
  type ReplaceObjectsResult,
} from "./mutations.js";
import {
  BOARD_DOC_KEYS,
  BOARD_DOC_SCHEMA_VERSION,
  BOARD_META_KEYS,
  cloneBoardObjectPlain,
  readBoardObjectFromEntry,
  writeBoardObjectToMap,
  type BoardObjectMapEntry,
} from "./object-encoding.js";
import {
  TRANSACTION_ORIGINS,
  type BoardTransactionOrigin,
  type MutationSource,
} from "./origins.js";

export * from "./origins.js";
export * from "./object-encoding.js";
export * from "./mutations.js";
export * from "./yjs-board-store.js";
export * from "./yjs-board-history.js";

/**
 * Shared Yjs board document primitives.
 * Yjs is the authoritative source of truth for collaborative board state.
 * Keep this package free of React, Express, Prisma, ws, and browser-specific APIs.
 */
export interface BoardMutationEnvelope {
  boardId: string;
  actorId: string;
  source: MutationSource;
  timestamp: string;
}

export interface EncodedBoardDocState {
  snapshot: Uint8Array;
  stateVector: Uint8Array;
}

export type { ReplaceObjectsResult };

/**
 * Creates a fresh Yjs board document with the canonical root collections initialized.
 */
export function createBoardDoc(): Y.Doc {
  const doc = new Y.Doc();
  doc.getMap<BoardObjectMapEntry>(BOARD_DOC_KEYS.objects);
  doc.getMap<unknown>(BOARD_DOC_KEYS.meta);
  return doc;
}

/**
 * Returns the canonical Yjs objects map for a board document.
 */
export function getBoardObjectsMap(doc: Y.Doc): Y.Map<BoardObjectMapEntry> {
  return doc.getMap<BoardObjectMapEntry>(BOARD_DOC_KEYS.objects);
}

/**
 * Returns the canonical Yjs metadata map for a board document.
 */
export function getBoardMetaMap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap<unknown>(BOARD_DOC_KEYS.meta);
}

/**
 * Rehydrates a Y.Doc from a base snapshot and ordered incremental updates.
 */
export function hydrateBoardDoc(
  snapshot: Uint8Array,
  updates: readonly Uint8Array[] = [],
): Y.Doc {
  const doc = createBoardDoc();
  if (snapshot.byteLength > 0) {
    Y.applyUpdate(doc, snapshot, TRANSACTION_ORIGINS.HYDRATE);
  }
  for (const update of updates) {
    if (update.byteLength > 0) {
      Y.applyUpdate(doc, update, TRANSACTION_ORIGINS.HYDRATE);
    }
  }
  return doc;
}

/**
 * Encodes the full document state and its state vector for persistence/compaction.
 */
export function encodeBoardDocSnapshot(doc: Y.Doc): EncodedBoardDocState {
  return {
    snapshot: Y.encodeStateAsUpdate(doc),
    stateVector: Y.encodeStateVector(doc),
  };
}

/**
 * Creates an encoded empty board document snapshot suitable for board initialization.
 */
export function createEmptyBoardDocSnapshot(): EncodedBoardDocState {
  const doc = createBoardDoc();
  try {
    doc.transact(() => {
      getBoardMetaMap(doc).set(BOARD_META_KEYS.schemaVersion, BOARD_DOC_SCHEMA_VERSION);
    }, TRANSACTION_ORIGINS.SYSTEM);
    return encodeBoardDocSnapshot(doc);
  } finally {
    doc.destroy();
  }
}

/**
 * Applies a mutation inside a Yjs transaction and returns only the incremental
 * binary diff produced by that transaction.
 */
export function applyBoardDocMutation(
  doc: Y.Doc,
  origin: BoardTransactionOrigin,
  mutate: (objects: Y.Map<BoardObjectMapEntry>, meta: Y.Map<unknown>) => void,
): Uint8Array {
  const beforeVector = Y.encodeStateVector(doc);
  doc.transact(() => {
    mutate(getBoardObjectsMap(doc), getBoardMetaMap(doc));
  }, origin);
  return Y.encodeStateAsUpdate(doc, beforeVector);
}

/**
 * Reads all board objects from a Y.Doc in deterministic zIndex/id order.
 * Supports both v2 nested Y.Map+Y.Text entries and legacy v1 plain objects.
 */
export function listBoardObjectsFromDoc(doc: Y.Doc): BoardObject[] {
  const objectsMap = getBoardObjectsMap(doc);
  const objects: BoardObject[] = [];
  objectsMap.forEach((raw) => {
    const decoded = readBoardObjectFromEntry(raw);
    if (decoded) {
      objects.push(decoded);
    }
  });
  objects.sort((a, b) => a.zIndex - b.zIndex || a.id.localeCompare(b.id));
  return objects;
}

/**
 * Reads a single board object by id from a Y.Doc.
 */
export function getBoardObjectFromDoc(doc: Y.Doc, id: string): BoardObject | undefined {
  return readBoardObjectFromEntry(getBoardObjectsMap(doc).get(id));
}

/**
 * Reads the board title stored inside the Y.Doc metadata map, if present.
 */
export function getBoardTitleFromDoc(doc: Y.Doc): string | undefined {
  const value = getBoardMetaMap(doc).get(BOARD_META_KEYS.title);
  return typeof value === "string" ? value : undefined;
}

/**
 * Inserts or replaces a board object in the Y.Doc using field-level v2 encoding
 * and returns the incremental update.
 */
export function upsertBoardObjectInDoc(
  doc: Y.Doc,
  object: BoardObject,
  origin: BoardTransactionOrigin,
): Uint8Array {
  return applyBoardDocMutation(doc, origin, (objects) => {
    writeBoardObjectToMap(objects, object);
  });
}

/**
 * Patches an existing board object in the Y.Doc and returns the updated object
 * alongside the incremental Yjs update. Returns null if the object does not exist.
 */
export function patchBoardObjectInDoc(
  doc: Y.Doc,
  id: string,
  updater: (current: BoardObject) => BoardObject,
  origin: BoardTransactionOrigin,
): { object: BoardObject; update: Uint8Array } | null {
  const current = getBoardObjectFromDoc(doc, id);
  if (!current) {
    return null;
  }
  const next = updater(current);
  if (next.type !== current.type) {
    const update = applyBoardDocMutation(doc, origin, (objects) => {
      writeBoardObjectToMap(objects, next);
    });
    return { object: cloneBoardObjectPlain(next), update };
  }
  const patch: Record<string, unknown> = { ...next };
  delete patch["id"];
  delete patch["type"];
  const currentRecord = current as unknown as Record<string, unknown>;
  for (const key of Object.keys(currentRecord)) {
    if (key !== "id" && key !== "type" && !(key in next)) {
      patch[key] = undefined;
    }
  }
  return updateObject(doc, id, patch, origin);
}

/**
 * Deletes a board object from the Y.Doc and returns the incremental update.
 * Returns null if the object does not exist.
 */
export function deleteBoardObjectInDoc(
  doc: Y.Doc,
  id: string,
  origin: BoardTransactionOrigin,
): Uint8Array | null {
  return deleteObject(doc, id, origin);
}

/**
 * Reconciles the Y.Doc objects map (and optional title metadata) to match the
 * provided object list, returning accurate change counts for permission enforcement
 * and the minimal incremental Yjs update.
 */
export function replaceBoardObjectsInDoc(
  doc: Y.Doc,
  nextObjects: readonly BoardObject[],
  nextTitle: string | undefined,
  origin: BoardTransactionOrigin,
): ReplaceObjectsResult {
  return replaceObjects(doc, nextObjects, nextTitle, origin);
}

/**
 * Produces an independent compacted snapshot copy of a board document so a
 * duplicated board starts with identical content and zero shared CRDT history.
 */
export function duplicateBoardDocSnapshot(
  sourceSnapshot: Uint8Array,
  sourceUpdates: readonly Uint8Array[] = [],
): EncodedBoardDocState {
  const sourceDoc = hydrateBoardDoc(sourceSnapshot, sourceUpdates);
  const targetDoc = createBoardDoc();
  try {
    const sourceObjects = listBoardObjectsFromDoc(sourceDoc);
    const sourceTitle = getBoardTitleFromDoc(sourceDoc);
    applyBoardDocMutation(targetDoc, TRANSACTION_ORIGINS.SYSTEM, (objects, meta) => {
      meta.set(BOARD_META_KEYS.schemaVersion, BOARD_DOC_SCHEMA_VERSION);
      for (const object of sourceObjects) {
        writeBoardObjectToMap(objects, cloneBoardObjectPlain(object));
      }
      if (sourceTitle !== undefined) {
        meta.set(BOARD_META_KEYS.title, sourceTitle);
      }
    });
    return encodeBoardDocSnapshot(targetDoc);
  } finally {
    sourceDoc.destroy();
    targetDoc.destroy();
  }
}

/**
 * Merges a base snapshot with pending incremental updates into a single
 * compacted snapshot and state vector.
 */
export function compactBoardDocState(
  snapshot: Uint8Array,
  updates: readonly Uint8Array[],
): EncodedBoardDocState {
  const doc = hydrateBoardDoc(snapshot, updates);
  try {
    return encodeBoardDocSnapshot(doc);
  } finally {
    doc.destroy();
  }
}

/**
 * Computes a diff of object additions, updates, and deletions caused by applying
 * `incomingUpdate` onto a clone of `baseDoc`, without mutating `baseDoc`.
 */
export function inspectUpdateObjectDiff(
  baseDoc: Y.Doc,
  incomingUpdate: Uint8Array,
): { added: number; updated: number; deleted: number; metaChanged: boolean } {
  const beforeObjects = new Map<string, string>();
  getBoardObjectsMap(baseDoc).forEach((raw, id) => {
    const obj = readBoardObjectFromEntry(raw);
    if (obj) {
      beforeObjects.set(id, JSON.stringify(obj));
    }
  });
  const beforeMeta = JSON.stringify(getBoardMetaMap(baseDoc).toJSON());

  const clone = createBoardDoc();
  try {
    Y.applyUpdate(clone, Y.encodeStateAsUpdate(baseDoc), TRANSACTION_ORIGINS.HYDRATE);
    Y.applyUpdate(clone, incomingUpdate, TRANSACTION_ORIGINS.REMOTE_SYNC);

    let added = 0;
    let updated = 0;
    let deleted = 0;

    const afterMap = getBoardObjectsMap(clone);
    afterMap.forEach((raw, id) => {
      const obj = readBoardObjectFromEntry(raw);
      const afterJson = obj ? JSON.stringify(obj) : "";
      const beforeJson = beforeObjects.get(id);
      if (beforeJson === undefined) {
        added += 1;
      } else if (beforeJson !== afterJson) {
        updated += 1;
      }
      beforeObjects.delete(id);
    });
    deleted = beforeObjects.size;

    const afterMeta = JSON.stringify(getBoardMetaMap(clone).toJSON());
    return {
      added,
      updated,
      deleted,
      metaChanged: beforeMeta !== afterMeta,
    };
  } finally {
    clone.destroy();
  }
}
