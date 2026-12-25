import { randomUUID } from "node:crypto";
import type { BoardPrincipal } from "@mirro/auth";
import {
  buildTemplateObjects,
  exportBoardToSvg,
  serializeBoardSnapshot,
} from "@mirro/canvas-engine";
import {
  BOARD_DOC_SCHEMA_VERSION,
  BOARD_META_KEYS,
  TRANSACTION_ORIGINS,
  applyBoardDocMutation,
  createBoardDoc,
  createObjects,
  encodeBoardDocSnapshot,
  hydrateBoardDoc,
  listBoardObjectsFromDoc,
  patchBoardObjectInDoc,
  replaceBoardObjectsInDoc,
  upsertBoardObjectInDoc,
  type MutationSource,
} from "@mirro/crdt";
import type { PrismaClient } from "@mirro/database";
import type {
  ApplyTemplateRequest,
  BoardDocumentResponse,
  BoardObject,
  BoardTemplateId,
  BoardVersionSummary,
  CreateBoardVersionRequest,
  CreateEvalObjectRequest,
  EvalObject,
  EvalObjectsResponse,
  PaginationMeta,
  PaginationQuery,
  SaveBoardDocumentRequest,
  SaveBoardDocumentResponse,
  UpdateEvalObjectRequest,
} from "@mirro/shared";
import { ConflictError, ForbiddenError, NotFoundError } from "../lib/errors.js";
import { buildPaginationMeta } from "../lib/pagination.js";
import { toBoardVersionSummary } from "../lib/serializers.js";
import type { ActivityService } from "./activity.service.js";
import type { AuthorizationService, LoadedBoardAccessContext } from "./authorization.service.js";
import {
  VersionConflictError,
  type BoardDocumentPersistence,
  type DbClient,
} from "./board-document.persistence.js";
import {
  applyEvalObjectPatch,
  fromCreateEvalObjectRequest,
  toEvalObject,
} from "./board-object-mapper.js";

/**
 * Callback hook notified AFTER a document mutation commits in PostgreSQL so
 * live WebSocket rooms (and peer instances via Redis) stay in sync with REST
 * API / AI worker / snapshot-restore operations.
 */
export interface BoardDocumentChangeNotifier {
  onIncrementalUpdate(
    boardId: string,
    update: Uint8Array,
    version: number,
    origin: MutationSource,
  ): Promise<void>;
  onVersionRestored(
    boardId: string,
    objects: readonly BoardObject[],
    title: string | undefined,
    version: number,
    restoredFromVersion?: number,
  ): Promise<void>;
}

export interface BoardDocumentServiceDeps {
  prisma: PrismaClient;
  authz: AuthorizationService;
  persistence: BoardDocumentPersistence;
  changeNotifier?: BoardDocumentChangeNotifier;
  activityService?: ActivityService;
}

/**
 * Single CRDT-backed gateway for all board document reads, writes, version
 * snapshots, restores, and REST/Evaluation object mutations.
 */
export class BoardDocumentService {
  private readonly prisma: PrismaClient;
  private readonly authz: AuthorizationService;
  private readonly persistence: BoardDocumentPersistence;
  private readonly changeNotifier: BoardDocumentChangeNotifier | undefined;
  private readonly activityService: ActivityService | undefined;

  constructor(deps: BoardDocumentServiceDeps) {
    this.prisma = deps.prisma;
    this.authz = deps.authz;
    this.persistence = deps.persistence;
    this.changeNotifier = deps.changeNotifier;
    this.activityService = deps.activityService;
  }

  private assertBoardNotArchived(board: LoadedBoardAccessContext["board"]): void {
    if (board.archivedAt !== null) {
      throw new ConflictError(
        "Archived boards are read-only. Restore the board before modifying it.",
        "BOARD_ARCHIVED",
      );
    }
  }

  private assertNotArchived(context: LoadedBoardAccessContext): void {
    this.assertBoardNotArchived(context.board);
  }

  private toUserPrincipal(userId: string): BoardPrincipal {
    return {
      kind: "user",
      user: { id: userId, email: "", displayName: "" },
      sessionId: "",
    };
  }

  async initializeForBoard(boardId: string, actorId: string | null, tx?: DbClient): Promise<void> {
    await this.persistence.initialize(boardId, actorId, undefined, tx);
  }

  async initializeForBoardWithTemplate(
    boardId: string,
    templateId: BoardTemplateId,
    actorId: string | null,
    tx?: DbClient,
  ): Promise<void> {
    const objects = buildTemplateObjects(templateId, {
      idPrefix: `${boardId.slice(-6)}-${randomUUID().slice(0, 6)}`,
      updatedBy: actorId ?? "template",
    });
    const doc = createBoardDoc();
    try {
      applyBoardDocMutation(doc, TRANSACTION_ORIGINS.SYSTEM, (_objects, meta) => {
        meta.set(BOARD_META_KEYS.schemaVersion, BOARD_DOC_SCHEMA_VERSION);
      });
      createObjects(doc, objects, "api");
      const encoded = encodeBoardDocSnapshot(doc);
      await this.persistence.initialize(boardId, actorId, encoded, tx);
    } finally {
      doc.destroy();
    }
  }

  async applyTemplate(
    userId: string,
    boardId: string,
    input: ApplyTemplateRequest,
  ): Promise<{ boardId: string; version: number; objectCount: number; objects: BoardObject[] }> {
    const requiredPerm = input.mode === "replace" ? "object.delete" : "object.create";
    const { context } = await this.authz.requireBoardPermission(userId, boardId, requiredPerm);
    if (input.mode === "replace") {
      await this.authz.requireBoardPermission(userId, boardId, "object.create");
    }
    this.assertNotArchived(context);

    const templateObjects = buildTemplateObjects(input.templateId, {
      idPrefix: `${randomUUID().slice(0, 8)}`,
      updatedBy: userId,
      offsetX: input.offsetX,
      offsetY: input.offsetY,
    });

    const committed = await this.prisma.$transaction(async (tx) => {
      const state = await this.persistence.loadState(boardId, tx);
      const doc = hydrateBoardDoc(state.snapshot, state.updates);
      try {
        const update =
          input.mode === "replace"
            ? replaceBoardObjectsInDoc(doc, templateObjects, undefined, "api").update
            : createObjects(doc, templateObjects, "api");
        const appended = await this.persistence.appendUpdate(
          boardId,
          { update, origin: "api", actorId: userId },
          tx,
        );
        await tx.board.update({
          where: { id: boardId },
          data: { updatedAt: new Date() },
        });
        return {
          version: appended.version,
          update,
          objects: listBoardObjectsFromDoc(doc),
        };
      } finally {
        doc.destroy();
      }
    });

    if (this.changeNotifier && committed.update.byteLength > 0) {
      await this.changeNotifier.onIncrementalUpdate(
        boardId,
        committed.update,
        committed.version,
        "api",
      );
    }

    return {
      boardId,
      version: committed.version,
      objectCount: committed.objects.length,
      objects: committed.objects,
    };
  }

  async exportBoard(
    principalOrUserId: string | BoardPrincipal,
    boardId: string,
    options: { format: "svg" | "json"; selectedIds?: readonly string[]; backgroundColor?: string | null },
  ): Promise<{ contentType: string; filename: string; body: string }> {
    const principal =
      typeof principalOrUserId === "string"
        ? this.toUserPrincipal(principalOrUserId)
        : principalOrUserId;
    const { board } = await this.authz.requireBoardPrincipalPermission(
      principal,
      boardId,
      "board.export",
    );
    const state = await this.persistence.loadState(boardId);
    const doc = hydrateBoardDoc(state.snapshot, state.updates);
    try {
      const allObjects = listBoardObjectsFromDoc(doc);
      const slug =
        board.title
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9-_]+/g, "-")
          .replace(/^-+|-+$/g, "") || "mirro-board";

      if (options.format === "svg") {
        const result = exportBoardToSvg(allObjects, {
          scope: options.selectedIds && options.selectedIds.length > 0 ? "selection" : "board",
          ...(options.selectedIds ? { selectedIds: options.selectedIds } : {}),
          backgroundColor: options.backgroundColor ?? "#ffffff",
          title: board.title,
        });
        return {
          contentType: "image/svg+xml;charset=utf-8",
          filename: `${slug}.svg`,
          body: result.svg,
        };
      }

      const objectsToExport =
        options.selectedIds && options.selectedIds.length > 0
          ? allObjects.filter((obj) => options.selectedIds!.includes(obj.id))
          : allObjects;
      const body = serializeBoardSnapshot(
        {
          version: state.version,
          meta: {
            id: board.id,
            title: board.title,
            createdAt: board.createdAt.toISOString(),
            updatedAt: board.updatedAt.toISOString(),
          },
          objects: objectsToExport,
        },
        true,
      );
      return {
        contentType: "application/json;charset=utf-8",
        filename: `${slug}.mirro.json`,
        body,
      };
    } finally {
      doc.destroy();
    }
  }

  async duplicateForBoard(
    sourceBoardId: string,
    targetBoardId: string,
    actorId: string,
    tx?: DbClient,
  ): Promise<void> {
    await this.persistence.duplicate(sourceBoardId, targetBoardId, actorId, tx);
  }

  async getDocument(
    principalOrUserId: string | BoardPrincipal,
    boardId: string,
  ): Promise<BoardDocumentResponse> {
    const principal =
      typeof principalOrUserId === "string"
        ? this.toUserPrincipal(principalOrUserId)
        : principalOrUserId;
    const { board } = await this.authz.requireBoardPrincipalPermission(
      principal,
      boardId,
      "board.read",
    );
    const state = await this.persistence.loadState(boardId);
    const doc = hydrateBoardDoc(state.snapshot, state.updates);
    try {
      const objects = listBoardObjectsFromDoc(doc);
      return {
        boardId: board.id,
        version: state.version,
        schemaVersion: state.schemaVersion,
        meta: {
          id: board.id,
          title: board.title,
          createdAt: board.createdAt.toISOString(),
          updatedAt: board.updatedAt.toISOString(),
        },
        objects,
        archivedAt: board.archivedAt ? board.archivedAt.toISOString() : null,
        updatedAt: state.updatedAt.toISOString(),
      };
    } finally {
      doc.destroy();
    }
  }

  async saveDocument(
    principalOrUserId: string | BoardPrincipal,
    boardId: string,
    input: SaveBoardDocumentRequest,
  ): Promise<SaveBoardDocumentResponse> {
    const principal =
      typeof principalOrUserId === "string"
        ? this.toUserPrincipal(principalOrUserId)
        : principalOrUserId;
    const actorId = principal.kind === "user" ? principal.user.id : null;
    const { board, decision: readDecision } = await this.authz.requireBoardPrincipalPermission(
      principal,
      boardId,
      "board.read",
    );
    const effectivePermissions = readDecision.effectivePermissions;

    this.assertBoardNotArchived(board);

    // Guard against duplicate IDs inside incoming snapshot.
    const seenIds = new Set<string>();
    for (const object of input.objects) {
      if (seenIds.has(object.id)) {
        throw new ConflictError(`Duplicate object id "${object.id}"`, "DUPLICATE_OBJECT_ID");
      }
      seenIds.add(object.id);
    }

    try {
      const committed = await this.prisma.$transaction(async (tx) => {
        const state = await this.persistence.loadState(boardId, tx);
        if (input.expectedVersion !== undefined && state.version !== input.expectedVersion) {
          throw new VersionConflictError(input.expectedVersion, state.version);
        }

        const doc = hydrateBoardDoc(state.snapshot, state.updates);
        try {
          const nextTitle = input.meta?.title;
          const boardTitleChanged =
            nextTitle !== undefined && nextTitle !== board.title;

          const diff = replaceBoardObjectsInDoc(
            doc,
            input.objects,
            nextTitle,
            "api",
          );

          // Enforce fine-grained permissions strictly matching actual changes.
          if (diff.added > 0 && !effectivePermissions.has("object.create")) {
            throw new ForbiddenError(
              "Missing required board permission: object.create",
              "MISSING_PERMISSION",
            );
          }
          if (diff.updated > 0 && !effectivePermissions.has("object.update")) {
            throw new ForbiddenError(
              "Missing required board permission: object.update",
              "MISSING_PERMISSION",
            );
          }
          if (diff.deleted > 0 && !effectivePermissions.has("object.delete")) {
            throw new ForbiddenError(
              "Missing required board permission: object.delete",
              "MISSING_PERMISSION",
            );
          }
          if (boardTitleChanged && !effectivePermissions.has("board.update")) {
            throw new ForbiddenError(
              "Missing required board permission: board.update",
              "MISSING_PERMISSION",
            );
          }

          if (
            diff.added === 0 &&
            diff.updated === 0 &&
            diff.deleted === 0 &&
            !boardTitleChanged &&
            !diff.titleChanged
          ) {
            return {
              response: {
                boardId,
                version: state.version,
                savedAt: state.updatedAt.toISOString(),
                meta: {
                  id: board.id,
                  title: board.title,
                  createdAt: board.createdAt.toISOString(),
                  updatedAt: board.updatedAt.toISOString(),
                },
              },
              update: null as Uint8Array | null,
            };
          }

          const appended = await this.persistence.appendUpdate(
            boardId,
            {
              update: diff.update,
              origin: "api",
              actorId,
              expectedVersion: input.expectedVersion,
            },
            tx,
          );

          const updatedBoard = await tx.board.update({
            where: { id: boardId },
            data: {
              ...(boardTitleChanged && nextTitle !== undefined ? { title: nextTitle } : {}),
              updatedAt: new Date(),
            },
            select: {
              id: true,
              title: true,
              createdAt: true,
              updatedAt: true,
            },
          });

          return {
            response: {
              boardId: updatedBoard.id,
              version: appended.version,
              savedAt: appended.updatedAt.toISOString(),
              meta: {
                id: updatedBoard.id,
                title: updatedBoard.title,
                createdAt: updatedBoard.createdAt.toISOString(),
                updatedAt: updatedBoard.updatedAt.toISOString(),
              },
            },
            update: diff.update,
          };
        } finally {
          doc.destroy();
        }
      });

      if (committed.update && committed.update.byteLength > 0 && this.changeNotifier) {
        await this.changeNotifier.onIncrementalUpdate(
          boardId,
          committed.update,
          committed.response.version,
          "api",
        );
      }

      return committed.response;
    } catch (error) {
      if (error instanceof VersionConflictError) {
        throw new ConflictError(error.message, "VERSION_CONFLICT", {
          expectedVersion: error.expectedVersion,
          currentVersion: error.actualVersion,
        });
      }
      throw error;
    }
  }

  async listVersions(
    userId: string,
    boardId: string,
    pagination: PaginationQuery,
  ): Promise<{ versions: BoardVersionSummary[]; pagination: PaginationMeta }> {
    await this.authz.requireBoardPermission(userId, boardId, "board.read");
    const { items, total } = await this.persistence.listSnapshots(boardId, pagination);
    return {
      versions: items.map(toBoardVersionSummary),
      pagination: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  }

  async createVersion(
    userId: string,
    boardId: string,
    input: CreateBoardVersionRequest,
  ): Promise<BoardVersionSummary> {
    const { context } = await this.authz.requireBoardPermission(userId, boardId, "board.update");
    this.assertNotArchived(context);
    const snapshot = await this.persistence.createSnapshot(boardId, {
      actorId: userId,
      label: input.label,
    });
    return toBoardVersionSummary(snapshot);
  }

  async restoreVersion(
    userId: string,
    boardId: string,
    versionId: string,
  ): Promise<{ version: BoardVersionSummary; documentVersion: number }> {
    const { context } = await this.authz.requireBoardPermission(userId, boardId, "board.update");
    this.assertNotArchived(context);

    const targetSnapshot = await this.persistence.findSnapshot(boardId, versionId);
    if (!targetSnapshot) {
      throw new NotFoundError("Board version snapshot not found", "VERSION_NOT_FOUND");
    }

    const restoredDoc = hydrateBoardDoc(targetSnapshot.snapshot);
    try {
      const encoded = encodeBoardDocSnapshot(restoredDoc);
      const restoredObjects = listBoardObjectsFromDoc(restoredDoc);

      const replaced = await this.prisma.$transaction(async (tx) => {
        const res = await this.persistence.replaceWithSnapshot(
          boardId,
          {
            snapshot: encoded.snapshot,
            stateVector: encoded.stateVector,
            actorId: userId,
            label: `Restored from version ${targetSnapshot.version}`,
            schemaVersion: targetSnapshot.schemaVersion,
          },
          tx,
        );
        await tx.board.update({
          where: { id: boardId },
          data: { updatedAt: new Date() },
        });
        await this.activityService?.record(
          {
            workspaceId: context.board.workspaceId,
            boardId,
            actorId: userId,
            type: "BOARD_VERSION_RESTORED",
            entityType: "board_version",
            entityId: versionId,
            metadata: { restoredFromVersion: targetSnapshot.version, newVersion: res.version },
          },
          tx,
        );
        return res;
      });

      if (this.changeNotifier) {
        await this.changeNotifier.onVersionRestored(
          boardId,
          restoredObjects,
          undefined,
          replaced.version,
          targetSnapshot.version,
        );
      }

      return {
        version: toBoardVersionSummary(replaced.snapshotRecord),
        documentVersion: replaced.version,
      };
    } finally {
      restoredDoc.destroy();
    }
  }

  // ---- Simplified board-object REST & Evaluation API methods ----

  async listObjects(
    principalOrUserId: string | BoardPrincipal,
    boardId: string,
  ): Promise<EvalObjectsResponse> {
    const principal =
      typeof principalOrUserId === "string"
        ? this.toUserPrincipal(principalOrUserId)
        : principalOrUserId;
    await this.authz.requireBoardPrincipalPermission(principal, boardId, "board.read");
    const state = await this.persistence.loadState(boardId);
    const doc = hydrateBoardDoc(state.snapshot, state.updates);
    try {
      const objects = listBoardObjectsFromDoc(doc).map(toEvalObject);
      return { objects };
    } finally {
      doc.destroy();
    }
  }

  async createObject(
    principalOrUserId: string | BoardPrincipal,
    boardId: string,
    input: CreateEvalObjectRequest,
  ): Promise<{ id: string }> {
    const principal =
      typeof principalOrUserId === "string"
        ? this.toUserPrincipal(principalOrUserId)
        : principalOrUserId;
    const actorId = principal.kind === "user" ? principal.user.id : null;
    const { board } = await this.authz.requireBoardPrincipalPermission(
      principal,
      boardId,
      "object.create",
    );
    this.assertBoardNotArchived(board);

    const committed = await this.prisma.$transaction(async (tx) => {
      const state = await this.persistence.loadState(boardId, tx);
      const doc = hydrateBoardDoc(state.snapshot, state.updates);
      try {
        const existingObjects = listBoardObjectsFromDoc(doc);
        const newObject = fromCreateEvalObjectRequest(input, {
          actorId: actorId ?? `anon:${principal.kind === "share_link" ? principal.shareLinkId.slice(0, 8) : "guest"}`,
          existingObjects,
        });
        const update = upsertBoardObjectInDoc(doc, newObject, "api");
        const appended = await this.persistence.appendUpdate(
          boardId,
          {
            update,
            origin: "api",
            actorId,
          },
          tx,
        );
        await tx.board.update({
          where: { id: boardId },
          data: { updatedAt: new Date() },
        });
        return { id: newObject.id, update, version: appended.version };
      } finally {
        doc.destroy();
      }
    });

    if (this.changeNotifier && committed.update.byteLength > 0) {
      await this.changeNotifier.onIncrementalUpdate(
        boardId,
        committed.update,
        committed.version,
        "api",
      );
    }

    return { id: committed.id };
  }

  async updateObject(
    principalOrUserId: string | BoardPrincipal,
    boardId: string,
    objectId: string,
    input: UpdateEvalObjectRequest,
  ): Promise<EvalObject> {
    const principal =
      typeof principalOrUserId === "string"
        ? this.toUserPrincipal(principalOrUserId)
        : principalOrUserId;
    const actorId = principal.kind === "user" ? principal.user.id : null;
    const actorLabel =
      actorId ??
      `anon:${principal.kind === "share_link" ? principal.shareLinkId.slice(0, 8) : "guest"}`;
    const { board } = await this.authz.requireBoardPrincipalPermission(
      principal,
      boardId,
      "object.update",
    );
    this.assertBoardNotArchived(board);

    const committed = await this.prisma.$transaction(async (tx) => {
      const state = await this.persistence.loadState(boardId, tx);
      const doc = hydrateBoardDoc(state.snapshot, state.updates);
      try {
        const patched = patchBoardObjectInDoc(
          doc,
          objectId,
          (current) => applyEvalObjectPatch(current, input, actorLabel),
          "api",
        );
        if (!patched) {
          throw new NotFoundError("Board object not found", "OBJECT_NOT_FOUND");
        }
        const appended = await this.persistence.appendUpdate(
          boardId,
          {
            update: patched.update,
            origin: "api",
            actorId,
          },
          tx,
        );
        await tx.board.update({
          where: { id: boardId },
          data: { updatedAt: new Date() },
        });
        return {
          object: toEvalObject(patched.object),
          update: patched.update,
          version: appended.version,
        };
      } finally {
        doc.destroy();
      }
    });

    if (this.changeNotifier && committed.update.byteLength > 0) {
      await this.changeNotifier.onIncrementalUpdate(
        boardId,
        committed.update,
        committed.version,
        "api",
      );
    }

    return committed.object;
  }
}
