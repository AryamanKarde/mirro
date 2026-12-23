import type { BaseBoardObject } from "@mirro/shared";
import * as Y from "yjs";

/**
 * Shared Yjs root keys for a Mirro board document.
 * Yjs is the authoritative source of truth for collaborative board state.
 * Keep this package free of React, Express, and browser-specific APIs.
 */
export const BOARD_DOC_KEYS = {
  objects: "objects",
  meta: "meta",
} as const;

export type MutationSource = "browser" | "api" | "ai-worker";

export interface BoardMutationEnvelope {
  boardId: string;
  actorId: string;
  source: MutationSource;
  timestamp: string;
}

/**
 * Creates a fresh Yjs board document with the canonical root collections initialized.
 */
export function createBoardDoc(): Y.Doc {
  const doc = new Y.Doc();
  doc.getMap<BaseBoardObject>(BOARD_DOC_KEYS.objects);
  doc.getMap<unknown>(BOARD_DOC_KEYS.meta);
  return doc;
}

/**
 * Returns the canonical Yjs objects map for a board document.
 */
export function getBoardObjectsMap(doc: Y.Doc): Y.Map<BaseBoardObject> {
  return doc.getMap<BaseBoardObject>(BOARD_DOC_KEYS.objects);
}
