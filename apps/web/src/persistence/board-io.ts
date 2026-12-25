import {
  safeDeserializeBoardSnapshot,
  serializeBoardSnapshot,
} from "@mirro/canvas-engine";
import type { BoardSnapshot, DeserializeBoardSnapshotResult } from "@mirro/canvas-engine";

/**
 * Produces a filesystem-safe JSON filename for an exported board.
 */
export function sanitizeBoardFilename(title: string): string {
  const cleaned = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${cleaned || "mirro-board"}.mirro.json`;
}

/**
 * Validates raw JSON text for board import using the canonical versioned schema.
 */
export function validateImportedBoardJson(json: string): DeserializeBoardSnapshotResult {
  return safeDeserializeBoardSnapshot(json);
}

/**
 * Triggers a browser download of the given board snapshot as pretty-printed versioned JSON.
 */
export function downloadBoardJson(snapshot: BoardSnapshot): string {
  const json = serializeBoardSnapshot(snapshot, true);
  const filename = sanitizeBoardFilename(snapshot.meta.title);
  const blob = new Blob([json], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);

  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  return filename;
}

/**
 * Reads and validates an imported board JSON file without throwing.
 */
export async function readBoardJsonFile(file: File): Promise<DeserializeBoardSnapshotResult> {
  let text: string;
  try {
    text = await file.text();
  } catch (error) {
    return {
      ok: false,
      code: "INVALID_JSON",
      error: error instanceof Error ? `Could not read file: ${error.message}` : "Could not read file",
    };
  }
  return validateImportedBoardJson(text);
}
