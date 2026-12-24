import type { Rect } from "./geometry.js";
import type { BoardMeta, BoardObject, BoardObjectPatch, BoardSnapshot } from "./types.js";

export type BoardStoreListener = () => void;

export interface BoardObjectUpdateEntry {
  id: string;
  patch: BoardObjectPatch;
}

/**
 * Storage-agnostic contract for reading, mutating, and observing board state.
 * Compatible with React's useSyncExternalStore and designed so a Yjs-backed
 * CRDT store can replace InMemoryBoardStore without changing canvas consumers.
 */
export interface BoardStore {
  getSnapshot(): BoardSnapshot;
  getBoardMeta(): BoardMeta;
  getObjects(): readonly BoardObject[];
  getObjectById(id: string): BoardObject | undefined;
  getContentBounds(): Rect | null;

  addObject(object: BoardObject): void;
  addObjects(objects: readonly BoardObject[]): void;
  updateObject(id: string, patch: BoardObjectPatch): BoardObject;
  updateObjects(updates: readonly BoardObjectUpdateEntry[]): BoardObject[];
  deleteObject(id: string): boolean;
  deleteObjects(ids: readonly string[]): number;
  replaceObjects(objects: readonly BoardObject[]): void;
  updateBoardMeta(patch: Partial<Pick<BoardMeta, "title" | "updatedAt">>): void;
  clear(): void;

  subscribe(listener: BoardStoreListener): () => void;
  dispose?(): void;
}
