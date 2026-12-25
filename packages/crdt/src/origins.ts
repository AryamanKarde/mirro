/**
 * Canonical transaction origins for Mirro Yjs board documents.
 * Keeping origins explicit allows Y.UndoManager to track ONLY local user
 * transactions and prevents remote sync, API, AI, or hydration updates
 * from entering local undo/redo stacks.
 */
export const TRANSACTION_ORIGINS = {
  LOCAL_USER: "local-user",
  REMOTE_SYNC: "remote-sync",
  API: "api",
  AI_WORKER: "ai-worker",
  SYSTEM: "system",
  HYDRATE: "hydrate",
  UNDO_MANAGER: "undo-manager",
  BROWSER: "browser",
} as const;

export type TransactionOriginKey =
  (typeof TRANSACTION_ORIGINS)[keyof typeof TRANSACTION_ORIGINS];

export type MutationSource = "browser" | "api" | "ai-worker" | "system" | "local-user" | "remote-sync" | "hydrate";

export interface TaggedTransactionOrigin {
  readonly source: MutationSource | TransactionOriginKey;
  readonly label?: string;
  readonly coalesceKey?: string;
  readonly actorId?: string;
}

export type BoardTransactionOrigin =
  | MutationSource
  | TransactionOriginKey
  | TaggedTransactionOrigin;

/**
 * Resolves the underlying string source from a string or tagged transaction origin.
 */
export function resolveOriginSource(origin: unknown): string {
  if (typeof origin === "string") {
    return origin;
  }
  if (origin && typeof origin === "object" && "source" in origin) {
    const source = (origin as { source?: unknown }).source;
    if (typeof source === "string") {
      return source;
    }
  }
  return "unknown";
}

/**
 * Returns true strictly for origins produced by local interactive user actions.
 */
export function isLocalUserOrigin(origin: unknown): boolean {
  const source = resolveOriginSource(origin);
  return source === TRANSACTION_ORIGINS.LOCAL_USER;
}
