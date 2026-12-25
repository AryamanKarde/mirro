import {
  compactBoardDocState,
  createEmptyBoardDocSnapshot,
  duplicateBoardDocSnapshot,
  type EncodedBoardDocState,
  type MutationSource,
} from "@mirro/crdt";
import type { Prisma, PrismaClient } from "@mirro/database";
import type { PaginationQuery } from "@mirro/shared";
import { toSkipTake } from "../lib/pagination.js";

export type DbClient = PrismaClient | Prisma.TransactionClient;

export const BOARD_DOCUMENT_SCHEMA_VERSION = 1;
export const COMPACTION_UPDATE_THRESHOLD = 50;

export interface LoadedDocumentState {
  boardId: string;
  version: number;
  compactedVersion: number;
  schemaVersion: number;
  snapshot: Uint8Array;
  stateVector: Uint8Array | null;
  updates: Uint8Array[];
  updatedAt: Date;
}

export interface AppendUpdateInput {
  update: Uint8Array;
  origin: MutationSource;
  actorId: string | null;
  expectedVersion?: number;
  schemaVersion?: number;
}

export interface AppendUpdateResult {
  version: number;
  compacted: boolean;
  updatedAt: Date;
}

export interface CreateSnapshotInput {
  actorId: string;
  label?: string;
}

export interface BoardDocumentSnapshotRecord {
  id: string;
  boardId: string;
  version: number;
  schemaVersion: number;
  label: string | null;
  createdById: string | null;
  createdAt: Date;
}

export interface BoardDocumentSnapshotRecordWithBytes extends BoardDocumentSnapshotRecord {
  snapshot: Uint8Array;
}

export interface ReplaceWithSnapshotInput {
  snapshot: Uint8Array;
  stateVector: Uint8Array;
  actorId: string;
  label?: string;
  schemaVersion?: number;
}

export interface CompactResult {
  compacted: boolean;
  version: number;
  compactedVersion: number;
}

/**
 * Storage-agnostic persistence contract for collaborative board documents.
 * Separates relational board metadata from opaque CRDT binary document state.
 */
export interface BoardDocumentPersistence {
  initialize(
    boardId: string,
    actorId: string | null,
    initialState?: EncodedBoardDocState,
    tx?: DbClient,
  ): Promise<void>;
  loadState(boardId: string, tx?: DbClient): Promise<LoadedDocumentState>;
  appendUpdate(
    boardId: string,
    input: AppendUpdateInput,
    tx?: DbClient,
  ): Promise<AppendUpdateResult>;
  compact(boardId: string, actorId?: string | null, tx?: DbClient): Promise<CompactResult>;
  createSnapshot(
    boardId: string,
    input: CreateSnapshotInput,
    tx?: DbClient,
  ): Promise<BoardDocumentSnapshotRecord>;
  listSnapshots(
    boardId: string,
    pagination: PaginationQuery,
  ): Promise<{ items: BoardDocumentSnapshotRecord[]; total: number }>;
  findSnapshot(
    boardId: string,
    snapshotId: string,
  ): Promise<BoardDocumentSnapshotRecordWithBytes | null>;
  duplicate(
    sourceBoardId: string,
    targetBoardId: string,
    actorId: string,
    tx?: DbClient,
  ): Promise<void>;
  replaceWithSnapshot(
    boardId: string,
    input: ReplaceWithSnapshotInput,
    tx?: DbClient,
  ): Promise<{ version: number; updatedAt: Date; snapshotRecord: BoardDocumentSnapshotRecord }>;
}

/**
 * Copies any Uint8Array view into an owned Uint8Array backed by a standard ArrayBuffer,
 * satisfying Prisma 7's strict `Bytes` input typing under TypeScript 5.9+.
 */
function toDbBytes(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(data.byteLength));
  copy.set(data);
  return copy;
}

export class VersionConflictError extends Error {
  constructor(
    public readonly expectedVersion: number,
    public readonly actualVersion: number,
  ) {
    super(
      `Document version conflict: expected ${expectedVersion}, current version is ${actualVersion}`,
    );
    this.name = "VersionConflictError";
  }
}

export interface PrismaBoardDocumentPersistenceOptions {
  compactionThreshold?: number;
}

/**
 * PostgreSQL/Prisma implementation storing opaque Yjs binary snapshots and
 * append-only incremental updates. Zero relational board-object tables.
 *
 * Concurrency & compaction safety:
 * - Every write/compaction/snapshot/restore acquires a PostgreSQL row lock
 *   (`SELECT ... FOR UPDATE`) on `board_documents`.
 * - Pending incremental updates are queried strictly by `version > compactedVersion`
 *   (never by wall-clock timestamps), so concurrent updates cannot be skipped
 *   or lost during snapshot generation or compaction.
 */
export class PrismaBoardDocumentPersistence implements BoardDocumentPersistence {
  private readonly compactionThreshold: number;

  constructor(
    private readonly prisma: PrismaClient,
    options?: PrismaBoardDocumentPersistenceOptions,
  ) {
    this.compactionThreshold = options?.compactionThreshold ?? COMPACTION_UPDATE_THRESHOLD;
  }

  private resolveClient(tx?: DbClient): DbClient {
    return tx ?? this.prisma;
  }

  private async ensureRowAndLock(boardId: string, db: DbClient): Promise<void> {
    const locked = await db.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "board_documents" WHERE "boardId" = ${boardId} FOR UPDATE
    `;
    if (locked.length > 0) {
      return;
    }

    const empty = createEmptyBoardDocSnapshot();
    const now = new Date();
    await db.boardDocument.upsert({
      where: { boardId },
      create: {
        boardId,
        version: 1,
        compactedVersion: 1,
        schemaVersion: BOARD_DOCUMENT_SCHEMA_VERSION,
        snapshot: toDbBytes(empty.snapshot),
        stateVector: toDbBytes(empty.stateVector),
        lastCompactedAt: now,
      },
      update: {},
    });

    await db.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "board_documents" WHERE "boardId" = ${boardId} FOR UPDATE
    `;
  }

  async initialize(
    boardId: string,
    actorId: string | null,
    initialState?: EncodedBoardDocState,
    tx?: DbClient,
  ): Promise<void> {
    const db = this.resolveClient(tx);
    const state = initialState ?? createEmptyBoardDocSnapshot();
    const now = new Date();

    await db.boardDocument.create({
      data: {
        boardId,
        version: 1,
        compactedVersion: 1,
        schemaVersion: BOARD_DOCUMENT_SCHEMA_VERSION,
        snapshot: toDbBytes(state.snapshot),
        stateVector: toDbBytes(state.stateVector),
        lastCompactedAt: now,
        updatedById: actorId,
      },
    });

    await db.boardDocumentSnapshot.create({
      data: {
        boardId,
        version: 1,
        schemaVersion: BOARD_DOCUMENT_SCHEMA_VERSION,
        label: "Initial version",
        snapshot: toDbBytes(state.snapshot),
        createdById: actorId,
      },
    });
  }

  async loadState(boardId: string, tx?: DbClient): Promise<LoadedDocumentState> {
    const db = this.resolveClient(tx);
    let docRow = await db.boardDocument.findUnique({
      where: { boardId },
      select: {
        boardId: true,
        version: true,
        compactedVersion: true,
        schemaVersion: true,
        snapshot: true,
        stateVector: true,
        updatedAt: true,
      },
    });

    // Lazily initialize document row for legacy boards created before document persistence.
    if (!docRow) {
      const empty = createEmptyBoardDocSnapshot();
      const now = new Date();
      docRow = await db.boardDocument.upsert({
        where: { boardId },
        create: {
          boardId,
          version: 1,
          compactedVersion: 1,
          schemaVersion: BOARD_DOCUMENT_SCHEMA_VERSION,
          snapshot: toDbBytes(empty.snapshot),
          stateVector: toDbBytes(empty.stateVector),
          lastCompactedAt: now,
        },
        update: {},
        select: {
          boardId: true,
          version: true,
          compactedVersion: true,
          schemaVersion: true,
          snapshot: true,
          stateVector: true,
          updatedAt: true,
        },
      });
    }

    // Strict monotonic sequence query — immune to clock skew or same-ms compaction races.
    const updateRows = await db.boardDocumentUpdate.findMany({
      where: {
        boardId,
        version: { gt: docRow.compactedVersion },
      },
      orderBy: { version: "asc" },
      select: { update: true },
    });

    return {
      boardId: docRow.boardId,
      version: docRow.version,
      compactedVersion: docRow.compactedVersion,
      schemaVersion: docRow.schemaVersion,
      snapshot: new Uint8Array(docRow.snapshot),
      stateVector: docRow.stateVector ? new Uint8Array(docRow.stateVector) : null,
      updates: updateRows.map((row) => new Uint8Array(row.update)),
      updatedAt: docRow.updatedAt,
    };
  }

  async appendUpdate(
    boardId: string,
    input: AppendUpdateInput,
    tx?: DbClient,
  ): Promise<AppendUpdateResult> {
    const execute = async (db: DbClient): Promise<AppendUpdateResult> => {
      await this.ensureRowAndLock(boardId, db);
      const current = await this.loadState(boardId, db);

      if (input.expectedVersion !== undefined && current.version !== input.expectedVersion) {
        throw new VersionConflictError(input.expectedVersion, current.version);
      }

      const nextVersion = current.version + 1;
      const now = new Date();

      await db.boardDocumentUpdate.create({
        data: {
          boardId,
          version: nextVersion,
          update: toDbBytes(input.update),
          origin: input.origin,
          createdById: input.actorId,
        },
      });

      const pendingCount = current.updates.length + 1;
      const shouldCompact = pendingCount >= this.compactionThreshold;

      let updatedDoc: { version: number; updatedAt: Date };
      if (shouldCompact) {
        const compacted = compactBoardDocState(current.snapshot, [
          ...current.updates,
          input.update,
        ]);
        updatedDoc = await db.boardDocument.update({
          where: { boardId },
          data: {
            version: nextVersion,
            compactedVersion: nextVersion,
            schemaVersion: input.schemaVersion ?? current.schemaVersion,
            snapshot: toDbBytes(compacted.snapshot),
            stateVector: toDbBytes(compacted.stateVector),
            lastCompactedAt: now,
            updatedById: input.actorId,
          },
          select: { version: true, updatedAt: true },
        });
        // Safely prune incremental updates strictly superseded by the compacted snapshot.
        await db.boardDocumentUpdate.deleteMany({
          where: {
            boardId,
            version: { lte: nextVersion },
          },
        });
      } else {
        updatedDoc = await db.boardDocument.update({
          where: { boardId },
          data: {
            version: nextVersion,
            schemaVersion: input.schemaVersion ?? current.schemaVersion,
            updatedById: input.actorId,
          },
          select: { version: true, updatedAt: true },
        });
      }

      return {
        version: updatedDoc.version,
        compacted: shouldCompact,
        updatedAt: updatedDoc.updatedAt,
      };
    };

    if (tx) {
      return execute(tx);
    }
    return this.prisma.$transaction((innerTx) => execute(innerTx));
  }

  async compact(
    boardId: string,
    actorId: string | null = null,
    tx?: DbClient,
  ): Promise<CompactResult> {
    const execute = async (db: DbClient): Promise<CompactResult> => {
      await this.ensureRowAndLock(boardId, db);
      const current = await this.loadState(boardId, db);
      if (current.updates.length === 0 && current.compactedVersion >= current.version) {
        return {
          compacted: false,
          version: current.version,
          compactedVersion: current.compactedVersion,
        };
      }

      const compacted = compactBoardDocState(current.snapshot, current.updates);
      const now = new Date();

      await db.boardDocument.update({
        where: { boardId },
        data: {
          compactedVersion: current.version,
          snapshot: toDbBytes(compacted.snapshot),
          stateVector: toDbBytes(compacted.stateVector),
          lastCompactedAt: now,
          ...(actorId !== null ? { updatedById: actorId } : {}),
        },
      });

      await db.boardDocumentUpdate.deleteMany({
        where: {
          boardId,
          version: { lte: current.version },
        },
      });

      return {
        compacted: true,
        version: current.version,
        compactedVersion: current.version,
      };
    };

    if (tx) {
      return execute(tx);
    }
    return this.prisma.$transaction((innerTx) => execute(innerTx));
  }

  async createSnapshot(
    boardId: string,
    input: CreateSnapshotInput,
    tx?: DbClient,
  ): Promise<BoardDocumentSnapshotRecord> {
    const execute = async (db: DbClient): Promise<BoardDocumentSnapshotRecord> => {
      await this.ensureRowAndLock(boardId, db);
      const current = await this.loadState(boardId, db);
      const compacted = compactBoardDocState(current.snapshot, current.updates);
      const now = new Date();

      await db.boardDocument.update({
        where: { boardId },
        data: {
          compactedVersion: current.version,
          snapshot: toDbBytes(compacted.snapshot),
          stateVector: toDbBytes(compacted.stateVector),
          lastCompactedAt: now,
          updatedById: input.actorId,
        },
      });

      await db.boardDocumentUpdate.deleteMany({
        where: {
          boardId,
          version: { lte: current.version },
        },
      });

      const existingAtVersion = await db.boardDocumentSnapshot.findUnique({
        where: { boardId_version: { boardId, version: current.version } },
        select: {
          id: true,
          boardId: true,
          version: true,
          schemaVersion: true,
          label: true,
          createdById: true,
          createdAt: true,
        },
      });

      if (existingAtVersion) {
        if (input.label !== undefined) {
          return db.boardDocumentSnapshot.update({
            where: { id: existingAtVersion.id },
            data: {
              label: input.label,
              snapshot: toDbBytes(compacted.snapshot),
            },
            select: {
              id: true,
              boardId: true,
              version: true,
              schemaVersion: true,
              label: true,
              createdById: true,
              createdAt: true,
            },
          });
        }
        return existingAtVersion;
      }

      return db.boardDocumentSnapshot.create({
        data: {
          boardId,
          version: current.version,
          schemaVersion: current.schemaVersion,
          label: input.label ?? null,
          snapshot: toDbBytes(compacted.snapshot),
          createdById: input.actorId,
        },
        select: {
          id: true,
          boardId: true,
          version: true,
          schemaVersion: true,
          label: true,
          createdById: true,
          createdAt: true,
        },
      });
    };

    if (tx) {
      return execute(tx);
    }
    return this.prisma.$transaction((innerTx) => execute(innerTx));
  }

  async listSnapshots(
    boardId: string,
    pagination: PaginationQuery,
  ): Promise<{ items: BoardDocumentSnapshotRecord[]; total: number }> {
    const { skip, take } = toSkipTake(pagination);
    const [items, total] = await Promise.all([
      this.prisma.boardDocumentSnapshot.findMany({
        where: { boardId },
        orderBy: { version: "desc" },
        skip,
        take,
        select: {
          id: true,
          boardId: true,
          version: true,
          schemaVersion: true,
          label: true,
          createdById: true,
          createdAt: true,
        },
      }),
      this.prisma.boardDocumentSnapshot.count({ where: { boardId } }),
    ]);

    return { items, total };
  }

  async findSnapshot(
    boardId: string,
    snapshotId: string,
  ): Promise<BoardDocumentSnapshotRecordWithBytes | null> {
    const row = await this.prisma.boardDocumentSnapshot.findFirst({
      where: { id: snapshotId, boardId },
      select: {
        id: true,
        boardId: true,
        version: true,
        schemaVersion: true,
        label: true,
        createdById: true,
        createdAt: true,
        snapshot: true,
      },
    });
    if (!row) {
      return null;
    }
    return {
      ...row,
      snapshot: new Uint8Array(row.snapshot),
    };
  }

  async duplicate(
    sourceBoardId: string,
    targetBoardId: string,
    actorId: string,
    tx?: DbClient,
  ): Promise<void> {
    const db = this.resolveClient(tx);
    const sourceState = await this.loadState(sourceBoardId, db);
    const copied = duplicateBoardDocSnapshot(sourceState.snapshot, sourceState.updates);
    await this.initialize(targetBoardId, actorId, copied, db);
  }

  async replaceWithSnapshot(
    boardId: string,
    input: ReplaceWithSnapshotInput,
    tx?: DbClient,
  ): Promise<{ version: number; updatedAt: Date; snapshotRecord: BoardDocumentSnapshotRecord }> {
    const execute = async (db: DbClient) => {
      await this.ensureRowAndLock(boardId, db);
      const current = await this.loadState(boardId, db);
      const nextVersion = current.version + 1;
      const now = new Date();

      const updatedDoc = await db.boardDocument.update({
        where: { boardId },
        data: {
          version: nextVersion,
          compactedVersion: nextVersion,
          schemaVersion: input.schemaVersion ?? current.schemaVersion,
          snapshot: toDbBytes(input.snapshot),
          stateVector: toDbBytes(input.stateVector),
          lastCompactedAt: now,
          updatedById: input.actorId,
        },
        select: { version: true, updatedAt: true },
      });

      await db.boardDocumentUpdate.deleteMany({
        where: {
          boardId,
          version: { lte: nextVersion },
        },
      });

      const snapshotRecord = await db.boardDocumentSnapshot.create({
        data: {
          boardId,
          version: nextVersion,
          schemaVersion: input.schemaVersion ?? current.schemaVersion,
          label: input.label ?? null,
          snapshot: toDbBytes(input.snapshot),
          createdById: input.actorId,
        },
        select: {
          id: true,
          boardId: true,
          version: true,
          schemaVersion: true,
          label: true,
          createdById: true,
          createdAt: true,
        },
      });

      return { version: updatedDoc.version, updatedAt: updatedDoc.updatedAt, snapshotRecord };
    };

    if (tx) {
      return execute(tx);
    }
    return this.prisma.$transaction((innerTx) => execute(innerTx));
  }
}
