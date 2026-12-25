import {
  ActivityListQuerySchema,
  AddBoardGrantRolesRequestSchema,
  ApplyTemplateRequestSchema,
  BoardListQuerySchema,
  BoardRoleSchema,
  CreateBoardGrantRequestSchema,
  CreateBoardInvitationRequestSchema,
  CreateBoardVersionRequestSchema,
  CreateEvalObjectRequestSchema,
  CreateShareLinkRequestSchema,
  DuplicateBoardRequestSchema,
  MoveBoardRequestSchema,
  PaginationQuerySchema,
  SaveBoardDocumentRequestSchema,
  UpdateBoardAccessRequestSchema,
  UpdateBoardGrantRolesRequestSchema,
  UpdateBoardMetadataRequestSchema,
  UpdateEvalObjectRequestSchema,
  type ActivityListQuery,
  type BoardListQuery,
  type PaginationQuery,
} from "@mirro/shared";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { getAuthenticatedContext, getBoardPrincipal } from "../middleware/auth.js";
import { getValidatedQuery, validateRequest } from "../middleware/validate.js";
import type { ActivityService } from "../services/activity.service.js";
import type { AiJobService } from "../services/ai-job.service.js";
import type { BoardDocumentService } from "../services/board-document.service.js";
import type { BoardService } from "../services/board.service.js";
import type { CommentService } from "../services/comment.service.js";
import type { InvitationService } from "../services/invitation.service.js";
import type { WsTicketService } from "../services/ws-ticket.service.js";
import { createAiRouter } from "./ai.routes.js";
import { createCommentRouter } from "./comment.routes.js";

const BoardParamsSchema = z.object({
  boardId: z.string().min(1),
});

const BoardGrantParamsSchema = z.object({
  boardId: z.string().min(1),
  grantId: z.string().min(1),
});

const BoardGrantRoleParamsSchema = z.object({
  boardId: z.string().min(1),
  grantId: z.string().min(1),
  roleCode: BoardRoleSchema,
});

const BoardShareLinkParamsSchema = z.object({
  boardId: z.string().min(1),
  shareLinkId: z.string().min(1),
});

const BoardInvitationParamsSchema = z.object({
  boardId: z.string().min(1),
  invitationId: z.string().min(1),
});

const BoardVersionParamsSchema = z.object({
  boardId: z.string().min(1),
  versionId: z.string().min(1),
});

const BoardObjectParamsSchema = z.object({
  boardId: z.string().min(1),
  id: z.string().min(1),
});

const ExportBoardQuerySchema = z.object({
  format: z.enum(["svg", "json"]).default("svg"),
  selectedIds: z.string().optional(),
  backgroundColor: z.string().max(64).optional(),
});

export interface BoardRouterDeps {
  boardService: BoardService;
  boardDocumentService: BoardDocumentService;
  wsTicketService: WsTicketService;
  invitationService: InvitationService;
  commentService: CommentService;
  activityService: ActivityService;
  aiJobService: AiJobService;
  aiPerUserLimiter: RequestHandler;
  aiPerBoardLimiter: RequestHandler;
  wsTicketLimiter?: RequestHandler;
  requireAuth: RequestHandler;
  requireBoardPrincipal: RequestHandler;
}

export function createBoardRouter(deps: BoardRouterDeps): Router {
  const router = Router();
  const {
    boardService,
    boardDocumentService,
    wsTicketService,
    invitationService,
    commentService,
    activityService,
    aiJobService,
    aiPerUserLimiter,
    aiPerBoardLimiter,
    wsTicketLimiter,
    requireAuth,
    requireBoardPrincipal,
  } = deps;

  // Cross-workspace list of all accessible boards (authenticated users only)
  router.get(
    "/",
    requireAuth,
    validateRequest({ query: BoardListQuerySchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const query = getValidatedQuery<BoardListQuery>(req);
        const result = await boardService.listAccessibleBoards(auth.user.id, query);
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  // Supports both authenticated users and valid anonymous share-link guests
  router.get(
    "/:boardId",
    requireBoardPrincipal,
    validateRequest({ params: BoardParamsSchema }),
    async (req, res, next) => {
      try {
        const principal = getBoardPrincipal(req);
        if (principal.kind === "user") {
          const board = await boardService.getBoard(principal.user.id, String(req.params.boardId));
          res.status(200).json({ board });
          return;
        }
        const doc = await boardDocumentService.getDocument(principal, String(req.params.boardId));
        res.status(200).json({
          board: {
            id: doc.boardId,
            title: doc.meta.title,
            accessMode: "INHERIT",
            archivedAt: doc.archivedAt,
            createdAt: doc.meta.createdAt,
            updatedAt: doc.meta.updatedAt,
          },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    "/:boardId",
    requireAuth,
    validateRequest({ params: BoardParamsSchema, body: UpdateBoardMetadataRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const board = await boardService.updateBoard(
          auth.user.id,
          String(req.params.boardId),
          req.body,
        );
        res.status(200).json({ board });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    "/:boardId",
    requireAuth,
    validateRequest({ params: BoardParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        await boardService.deleteBoard(auth.user.id, String(req.params.boardId));
        res.status(204).send();
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:boardId/duplicate",
    requireAuth,
    validateRequest({ params: BoardParamsSchema, body: DuplicateBoardRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const board = await boardService.duplicateBoard(
          auth.user.id,
          String(req.params.boardId),
          req.body,
        );
        res.status(201).json({ board });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:boardId/archive",
    requireAuth,
    validateRequest({ params: BoardParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const board = await boardService.archiveBoard(auth.user.id, String(req.params.boardId));
        res.status(200).json({ board });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:boardId/restore",
    requireAuth,
    validateRequest({ params: BoardParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const board = await boardService.restoreBoard(auth.user.id, String(req.params.boardId));
        res.status(200).json({ board });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:boardId/move",
    requireAuth,
    validateRequest({ params: BoardParamsSchema, body: MoveBoardRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const board = await boardService.moveBoard(
          auth.user.id,
          String(req.params.boardId),
          req.body.targetWorkspaceId,
        );
        res.status(200).json({ board });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:boardId/visit",
    requireAuth,
    validateRequest({ params: BoardParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const result = await boardService.recordBoardVisit(auth.user.id, String(req.params.boardId));
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.put(
    "/:boardId/favorite",
    requireAuth,
    validateRequest({ params: BoardParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const result = await boardService.setBoardFavorite(
          auth.user.id,
          String(req.params.boardId),
          true,
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    "/:boardId/favorite",
    requireAuth,
    validateRequest({ params: BoardParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const result = await boardService.setBoardFavorite(
          auth.user.id,
          String(req.params.boardId),
          false,
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:boardId/template",
    requireAuth,
    validateRequest({ params: BoardParamsSchema, body: ApplyTemplateRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const result = await boardDocumentService.applyTemplate(
          auth.user.id,
          String(req.params.boardId),
          req.body,
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/:boardId/export",
    requireBoardPrincipal,
    validateRequest({ params: BoardParamsSchema, query: ExportBoardQuerySchema }),
    async (req, res, next) => {
      try {
        const principal = getBoardPrincipal(req);
        const query = getValidatedQuery<z.infer<typeof ExportBoardQuerySchema>>(req);
        const selectedIds = query.selectedIds
          ? query.selectedIds
              .split(",")
              .map((id) => id.trim())
              .filter((id) => id.length > 0)
          : undefined;
        const exported = await boardDocumentService.exportBoard(
          principal,
          String(req.params.boardId),
          {
            format: query.format,
            ...(selectedIds && selectedIds.length > 0 ? { selectedIds } : {}),
            ...(query.backgroundColor !== undefined
              ? { backgroundColor: query.backgroundColor === "transparent" ? null : query.backgroundColor }
              : {}),
          },
        );
        res.setHeader("Content-Type", exported.contentType);
        res.setHeader("Content-Disposition", `attachment; filename="${exported.filename}"`);
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.status(200).send(exported.body);
      } catch (error) {
        next(error);
      }
    },
  );

  // ---- Realtime WebSocket ticket issuance (short-lived, single-use) ----

  router.post(
    "/:boardId/ws-ticket",
    requireBoardPrincipal,
    ...(wsTicketLimiter ? [wsTicketLimiter] : []),
    validateRequest({ params: BoardParamsSchema }),
    async (req, res, next) => {
      try {
        const principal = getBoardPrincipal(req);
        const ticket = await wsTicketService.issueTicketForPrincipal(
          principal,
          String(req.params.boardId),
        );
        res.setHeader("Cache-Control", "no-store");
        res.status(201).json(ticket);
      } catch (error) {
        next(error);
      }
    },
  );

  // ---- Board document & versions ----

  router.get(
    "/:boardId/document",
    requireBoardPrincipal,
    validateRequest({ params: BoardParamsSchema }),
    async (req, res, next) => {
      try {
        const principal = getBoardPrincipal(req);
        const document = await boardDocumentService.getDocument(
          principal,
          String(req.params.boardId),
        );
        res.status(200).json(document);
      } catch (error) {
        next(error);
      }
    },
  );

  router.put(
    "/:boardId/document",
    requireBoardPrincipal,
    validateRequest({ params: BoardParamsSchema, body: SaveBoardDocumentRequestSchema }),
    async (req, res, next) => {
      try {
        const principal = getBoardPrincipal(req);
        const saved = await boardDocumentService.saveDocument(
          principal,
          String(req.params.boardId),
          req.body,
        );
        res.status(200).json(saved);
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/:boardId/versions",
    requireAuth,
    validateRequest({ params: BoardParamsSchema, query: PaginationQuerySchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const query = getValidatedQuery<PaginationQuery>(req);
        const result = await boardDocumentService.listVersions(
          auth.user.id,
          String(req.params.boardId),
          query,
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:boardId/versions",
    requireAuth,
    validateRequest({ params: BoardParamsSchema, body: CreateBoardVersionRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const version = await boardDocumentService.createVersion(
          auth.user.id,
          String(req.params.boardId),
          req.body,
        );
        res.status(201).json({ version });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:boardId/versions/:versionId/restore",
    requireAuth,
    validateRequest({ params: BoardVersionParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const result = await boardDocumentService.restoreVersion(
          auth.user.id,
          String(req.params.boardId),
          String(req.params.versionId),
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  // ---- Always-mounted board object REST API (exact contract, CRDT-backed) ----

  router.get(
    "/:boardId/objects",
    requireBoardPrincipal,
    validateRequest({ params: BoardParamsSchema }),
    async (req, res, next) => {
      try {
        const principal = getBoardPrincipal(req);
        const payload = await boardDocumentService.listObjects(
          principal,
          String(req.params.boardId),
        );
        res.status(200).json(payload);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:boardId/objects",
    requireBoardPrincipal,
    validateRequest({ params: BoardParamsSchema, body: CreateEvalObjectRequestSchema }),
    async (req, res, next) => {
      try {
        const principal = getBoardPrincipal(req);
        const created = await boardDocumentService.createObject(
          principal,
          String(req.params.boardId),
          req.body,
        );
        res.status(201).json(created);
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    "/:boardId/objects/:id",
    requireBoardPrincipal,
    validateRequest({ params: BoardObjectParamsSchema, body: UpdateEvalObjectRequestSchema }),
    async (req, res, next) => {
      try {
        const principal = getBoardPrincipal(req);
        const updated = await boardDocumentService.updateObject(
          principal,
          String(req.params.boardId),
          String(req.params.id),
          req.body,
        );
        res.status(200).json(updated);
      } catch (error) {
        next(error);
      }
    },
  );

  // ---- Access settings, collaborators & explicit grants ----

  router.get(
    "/:boardId/access",
    requireBoardPrincipal,
    validateRequest({ params: BoardParamsSchema }),
    async (req, res, next) => {
      try {
        const principal = getBoardPrincipal(req);
        const access = await boardService.getBoardAccess(principal, String(req.params.boardId));
        res.status(200).json({ access });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    "/:boardId/access",
    requireAuth,
    validateRequest({ params: BoardParamsSchema, body: UpdateBoardAccessRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const board = await boardService.updateBoardAccess(
          auth.user.id,
          String(req.params.boardId),
          req.body,
        );
        res.status(200).json({ board });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/:boardId/collaborators",
    requireAuth,
    validateRequest({ params: BoardParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const result = await boardService.listCollaborators(
          auth.user.id,
          String(req.params.boardId),
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/:boardId/grants",
    requireAuth,
    validateRequest({ params: BoardParamsSchema, query: PaginationQuerySchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const query = getValidatedQuery<PaginationQuery>(req);
        const result = await boardService.listGrants(
          auth.user.id,
          String(req.params.boardId),
          query,
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:boardId/grants",
    requireAuth,
    validateRequest({ params: BoardParamsSchema, body: CreateBoardGrantRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const grant = await boardService.createGrant(
          auth.user.id,
          String(req.params.boardId),
          req.body,
        );
        res.status(201).json({ grant });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    "/:boardId/grants/:grantId/roles",
    requireAuth,
    validateRequest({ params: BoardGrantParamsSchema, body: UpdateBoardGrantRolesRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const grant = await boardService.updateGrantRoles(
          auth.user.id,
          String(req.params.boardId),
          String(req.params.grantId),
          req.body,
        );
        res.status(200).json({ grant });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:boardId/grants/:grantId/roles",
    requireAuth,
    validateRequest({ params: BoardGrantParamsSchema, body: AddBoardGrantRolesRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const grant = await boardService.addGrantRoles(
          auth.user.id,
          String(req.params.boardId),
          String(req.params.grantId),
          req.body.roleCodes,
        );
        res.status(200).json({ grant });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    "/:boardId/grants/:grantId/roles/:roleCode",
    requireAuth,
    validateRequest({ params: BoardGrantRoleParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const roleCode = BoardRoleSchema.parse(req.params.roleCode);
        const grant = await boardService.removeGrantRole(
          auth.user.id,
          String(req.params.boardId),
          String(req.params.grantId),
          roleCode,
        );
        res.status(200).json({ grant });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    "/:boardId/grants/:grantId",
    requireAuth,
    validateRequest({ params: BoardGrantParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        await boardService.removeGrant(
          auth.user.id,
          String(req.params.boardId),
          String(req.params.grantId),
        );
        res.status(204).send();
      } catch (error) {
        next(error);
      }
    },
  );

  // ---- Board invitations ----

  router.get(
    "/:boardId/invitations",
    requireAuth,
    validateRequest({ params: BoardParamsSchema, query: PaginationQuerySchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const query = getValidatedQuery<PaginationQuery>(req);
        const result = await invitationService.listBoardInvitations(
          auth.user.id,
          String(req.params.boardId),
          query,
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:boardId/invitations",
    requireAuth,
    validateRequest({ params: BoardParamsSchema, body: CreateBoardInvitationRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const created = await invitationService.createBoardInvitation(
          auth.user.id,
          String(req.params.boardId),
          req.body,
        );
        res.setHeader("Cache-Control", "no-store");
        res.status(201).json(created);
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    "/:boardId/invitations/:invitationId",
    requireAuth,
    validateRequest({ params: BoardInvitationParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        await invitationService.revokeBoardInvitation(
          auth.user.id,
          String(req.params.boardId),
          String(req.params.invitationId),
        );
        res.status(204).send();
      } catch (error) {
        next(error);
      }
    },
  );

  // ---- Share links ----

  router.get(
    "/:boardId/share-links",
    requireAuth,
    validateRequest({ params: BoardParamsSchema, query: PaginationQuerySchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const query = getValidatedQuery<PaginationQuery>(req);
        const result = await boardService.listShareLinks(
          auth.user.id,
          String(req.params.boardId),
          query,
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:boardId/share-links",
    requireAuth,
    validateRequest({ params: BoardParamsSchema, body: CreateShareLinkRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const created = await boardService.createShareLink(
          auth.user.id,
          String(req.params.boardId),
          req.body,
        );
        res.setHeader("Cache-Control", "no-store");
        res.status(201).json(created);
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    "/:boardId/share-links/:shareLinkId",
    requireAuth,
    validateRequest({ params: BoardShareLinkParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        await boardService.revokeShareLink(
          auth.user.id,
          String(req.params.boardId),
          String(req.params.shareLinkId),
        );
        res.status(204).send();
      } catch (error) {
        next(error);
      }
    },
  );

  // ---- Comments (separate from Yjs document) ----

  router.use(
    "/:boardId/comments",
    createCommentRouter({
      commentService,
      requireAuth,
      requireBoardPrincipal,
    }),
  );

  // ---- Asynchronous AI jobs & CRDT proposal review (authenticated users only) ----

  router.use(
    "/:boardId/ai",
    createAiRouter({
      aiJobService,
      requireAuth,
      perUserLimiter: aiPerUserLimiter,
      perBoardLimiter: aiPerBoardLimiter,
    }),
  );

  // ---- Board activity history ----

  router.get(
    "/:boardId/activity",
    requireAuth,
    validateRequest({ params: BoardParamsSchema, query: ActivityListQuerySchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const query = getValidatedQuery<ActivityListQuery>(req);
        const result = await activityService.listBoardActivity(
          auth.user.id,
          String(req.params.boardId),
          query,
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
