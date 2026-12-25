import { BoardObjectSchema, SerializedBoardSchema } from "@mirro/shared";
import type { BoardMeta, BoardObject, BoardSnapshot } from "./types.js";

export const SERIALIZED_BOARD_VERSION = 1 as const;

export type BoardDeserializationErrorCode =
  | "INVALID_JSON"
  | "UNSUPPORTED_VERSION"
  | "VALIDATION_ERROR";

export type BoardSnapshotMigration = (raw: Record<string, unknown>) => Record<string, unknown>;

/**
 * Sequential schema migration registry keyed by source version.
 * Each migration transforms a version-N payload into version-(N+1).
 */
export const BOARD_SNAPSHOT_MIGRATIONS: Readonly<Record<number, BoardSnapshotMigration>> = {};

function findDuplicateId(objects: readonly BoardObject[]): string | null {
  const seen = new Set<string>();
  for (const object of objects) {
    if (seen.has(object.id)) {
      return object.id;
    }
    seen.add(object.id);
  }
  return null;
}

function assertUniqueIds(objects: readonly BoardObject[]): void {
  const duplicateId = findDuplicateId(objects);
  if (duplicateId !== null) {
    throw new Error(`Duplicate board object id "${duplicateId}" during deserialization`);
  }
}

function formatValidationError(error: {
  issues?: ReadonlyArray<{ path?: ReadonlyArray<PropertyKey>; message: string }>;
  message: string;
}): string {
  const firstIssue = error.issues?.[0];
  if (!firstIssue) {
    return error.message;
  }
  const path =
    firstIssue.path && firstIssue.path.length > 0
      ? `${firstIssue.path.map(String).join(".")}: `
      : "";
  return `${path}${firstIssue.message}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
export function serializeBoardSnapshot(snapshot: BoardSnapshot, pretty = false): string {
  const payload = SerializedBoardSchema.parse({
    version: SERIALIZED_BOARD_VERSION,
    meta: snapshot.meta,
    objects: snapshot.objects,
  });
  assertUniqueIds(payload.objects);
  return pretty ? JSON.stringify(payload, null, 2) : JSON.stringify(payload);
}

export interface DeserializedBoardSnapshot {
  version: typeof SERIALIZED_BOARD_VERSION;
  meta: BoardMeta;
  objects: BoardObject[];
}

export type DeserializeBoardSnapshotResult =
  | { ok: true; snapshot: DeserializedBoardSnapshot; migrated: boolean }
  | { ok: false; code: BoardDeserializationErrorCode; error: string };

/**
 * Non-throwing parser, migrator, and validator for versioned board snapshot JSON.
 * Handles malformed JSON, invalid fields, duplicate IDs, outdated versions, and
 * unsupported future versions safely.
 */
export function safeDeserializeBoardSnapshot(
  json: string,
  migrations: Readonly<Record<number, BoardSnapshotMigration>> = BOARD_SNAPSHOT_MIGRATIONS,
): DeserializeBoardSnapshotResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    return {
      ok: false,
      code: "INVALID_JSON",
      error: error instanceof Error ? `Invalid JSON: ${error.message}` : "Invalid JSON",
    };
  }

  if (!isPlainRecord(parsed)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      error: "Board document must be a JSON object",
    };
  }

  const rawVersion = parsed["version"];
  if (typeof rawVersion !== "number" || !Number.isInteger(rawVersion)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      error: "Board document is missing a valid integer schema version",
    };
  }

  if (rawVersion > SERIALIZED_BOARD_VERSION) {
    return {
      ok: false,
      code: "UNSUPPORTED_VERSION",
      error: `Unsupported board schema version ${rawVersion} (latest supported is ${SERIALIZED_BOARD_VERSION})`,
    };
  }

  let current: Record<string, unknown> = parsed;
  let currentVersion = rawVersion;
  let migrated = false;

  while (currentVersion < SERIALIZED_BOARD_VERSION) {
    const migrate = migrations[currentVersion];
    if (!migrate) {
      return {
        ok: false,
        code: "UNSUPPORTED_VERSION",
        error: `Unsupported outdated board schema version ${currentVersion}`,
      };
    }

    let next: Record<string, unknown>;
    try {
      next = migrate(current);
    } catch (error) {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        error:
          error instanceof Error
            ? `Failed to migrate board from version ${currentVersion}: ${error.message}`
            : `Failed to migrate board from version ${currentVersion}`,
      };
    }

    const nextVersion = next["version"];
    if (typeof nextVersion !== "number" || !Number.isInteger(nextVersion) || nextVersion <= currentVersion) {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        error: `Migration from version ${currentVersion} did not advance schema version`,
      };
    }

    current = next;
    currentVersion = nextVersion;
    migrated = true;
  }

  const result = SerializedBoardSchema.safeParse(current);
  if (!result.success) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      error: formatValidationError(result.error),
    };
  }

  const duplicateId = findDuplicateId(result.data.objects);
  if (duplicateId !== null) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      error: `Duplicate board object id "${duplicateId}" during deserialization`,
    };
  }

  return {
    ok: true,
    snapshot: result.data,
    migrated,
  };
}

/**
 * Parses and validates a versioned serialized board snapshot JSON string.
 */
export function deserializeBoardSnapshot(json: string): DeserializedBoardSnapshot {
  const result = safeDeserializeBoardSnapshot(json);
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.snapshot;
}
