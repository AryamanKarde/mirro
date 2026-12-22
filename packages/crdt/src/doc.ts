import * as Y from "yjs";
import type { EntityId } from "@mirro/shared";

/**
 * Shared Yjs root keys for Mirro board documents.
 * Framework-agnostic so browser, API, realtime, and AI worker share one schema.
 */
export const BOARD_DOC_KEYS = {
  meta: "meta",
  elements: "elements",
  zOrder: "zOrder",
} as const;

export function createBoardDoc(boardId?: EntityId): Y.Doc {
  const doc = new Y.Doc();
  const meta = doc.getMap(BOARD_DOC_KEYS.meta);
  doc.getMap(BOARD_DOC_KEYS.elements);
  doc.getArray<EntityId>(BOARD_DOC_KEYS.zOrder);

  if (boardId) {
    meta.set("boardId", boardId);
  }
  return doc;
}
