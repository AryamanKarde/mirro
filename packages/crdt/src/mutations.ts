import type * as Y from "yjs";
import type { EntityId, MutationSource } from "@mirro/shared";
import { BOARD_DOC_KEYS } from "./doc.js";

/**
 * Envelope allowing browser, HTTP API, and AI-generated mutations to flow
 * through the same CRDT mutation layer.
 */
export interface BoardMutationEnvelope {
  boardId: EntityId;
  source: MutationSource;
  actorId: EntityId;
  timestamp: string;
}

export function getBoardElementsMap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap(BOARD_DOC_KEYS.elements);
}

export function getBoardZOrderArray(doc: Y.Doc): Y.Array<EntityId> {
  return doc.getArray<EntityId>(BOARD_DOC_KEYS.zOrder);
}

/**
 * Applies a callback inside a tagged Yjs transaction so observers can distinguish
 * browser, API, and AI origins.
 */
export function runBoardMutation(
  doc: Y.Doc,
  origin: BoardMutationEnvelope,
  fn: () => void,
): void {
  doc.transact(fn, origin);
}
