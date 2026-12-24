import { BoardObjectSchema, SerializedBoardSchema } from "@mirro/shared";
import type { BoardMeta, BoardObject, BoardSnapshot } from "./types.js";

export const SERIALIZED_BOARD_VERSION = 1 as const;

function assertUniqueIds(objects: readonly BoardObject[]): void {
  const seen = new Set<string>();
  for (const object of objects) {
    if (seen.has(object.id)) {
      throw new Error(`Duplicate board object id "${object.id}" during deserialization`);
    }
    seen.add(object.id);
  }
}

/**
 * Validates and parses an unknown value into a typed BoardObject.
 */
export function parseBoardObject(raw: unknown): BoardObject {
  return BoardObjectSchema.parse(raw);
}

/**
 * Validates and serializes a list of board objects into a JSON string.
 */
export function serializeBoardObjects(objects: readonly BoardObject[]): string {
  const validated = objects.map((object) => BoardObjectSchema.parse(object));
  assertUniqueIds(validated);
  return JSON.stringify(validated);
}

/**
 * Parses and validates a JSON array string back into BoardObject instances.
 */
export function deserializeBoardObjects(json: string): BoardObject[] {
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed)) {
    throw new Error("Serialized board objects must be a JSON array");
  }
  const objects = parsed.map((item) => BoardObjectSchema.parse(item));
  assertUniqueIds(objects);
  return objects;
}

export type SafeDeserializeObjectsResult =
  | { ok: true; objects: BoardObject[] }
  | { ok: false; error: string };

/**
 * Non-throwing wrapper around deserializeBoardObjects for untrusted inputs.
 */
export function safeDeserializeBoardObjects(json: string): SafeDeserializeObjectsResult {
  try {
    return { ok: true, objects: deserializeBoardObjects(json) };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Failed to deserialize board objects",
    };
  }
}

/**
 * Serializes a full BoardSnapshot with an explicit schema version envelope.
 */
export function serializeBoardSnapshot(snapshot: BoardSnapshot): string {
  const payload = SerializedBoardSchema.parse({
    version: SERIALIZED_BOARD_VERSION,
    meta: snapshot.meta,
    objects: snapshot.objects,
  });
  assertUniqueIds(payload.objects);
  return JSON.stringify(payload);
}

export interface DeserializedBoardSnapshot {
  version: typeof SERIALIZED_BOARD_VERSION;
  meta: BoardMeta;
  objects: BoardObject[];
}

/**
 * Parses and validates a versioned serialized board snapshot JSON string.
 */
export function deserializeBoardSnapshot(json: string): DeserializedBoardSnapshot {
  const parsed: unknown = JSON.parse(json);
  const validated = SerializedBoardSchema.parse(parsed);
  assertUniqueIds(validated.objects);
  return validated;
}
