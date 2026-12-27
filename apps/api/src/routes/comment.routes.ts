import {
  CommentListQuerySchema,
  CreateCommentRequestSchema,
  UpdateCommentRequestSchema,
  type CommentListQuery,
} from "@mirro/shared";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { getAuthenticatedContext, getBoardPrincipal } from "../middleware/auth.js";
import { getValidatedQuery, validateRequest } from "../middleware/validate.js";
import type { CommentService } from "../services/comment.service.js";

const BoardParamsSchema = z.object({
  boardId: z.string().min(1),
});

const CommentParamsSchema = z.object({
  boardId: z.string().min(1),
  commentId: z.string().min(1),
});

export interface CommentRouterDeps {
  commentService: CommentService;
  requireAuth: RequestHandler;
  requireBoardPrincipal: RequestHandler;
}

/**
 * Mounted at `/api/boards/:boardId/comments` with mergeParams so `:boardId`
 * is strictly validated by both `requireBoardPrincipal` and `CommentService`.
 */
export function createCommentRouter(deps: CommentRouterDeps): Router {
  const router = Router({ mergeParams: true });
  const { commentService, requireAuth, requireBoardPrincipal } = deps;

  // Reading comments supports both authenticated users and valid share-link guests.
  router.get(
    "/",
    requireBoardPrincipal,
    validateRequest({ params: BoardParamsSchema, query: CommentListQuerySchema }),
    async (req, res, next) => {
      try {
        const principal = getBoardPrincipal(req);
        const query = getValidatedQuery<CommentListQuery>(req);
        const result = await commentService.listComments(
          principal,
          String(req.params.boardId),
          query,
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  // All comment mutations require an authenticated user (for author attribution).
  router.post(
    "/",
    requireAuth,
    validateRequest({ params: BoardParamsSchema, body: CreateCommentRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const comment = await commentService.createComment(
          auth.user.id,
          String(req.params.boardId),
          req.body,
        );
        res.status(201).json({ comment });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    "/:commentId",
    requireAuth,
    validateRequest({ params: CommentParamsSchema, body: UpdateCommentRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const comment = await commentService.updateComment(
          auth.user.id,
          String(req.params.boardId),
          String(req.params.commentId),
          req.body,
        );
        res.status(200).json({ comment });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    "/:commentId",
    requireAuth,
    validateRequest({ params: CommentParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        await commentService.deleteComment(
          auth.user.id,
          String(req.params.boardId),
          String(req.params.commentId),
        );
        res.status(204).send();
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:commentId/resolve",
    requireAuth,
    validateRequest({ params: CommentParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const comment = await commentService.resolveComment(
          auth.user.id,
          String(req.params.boardId),
          String(req.params.commentId),
        );
        res.status(200).json({ comment });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:commentId/reopen",
    requireAuth,
    validateRequest({ params: CommentParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const comment = await commentService.reopenComment(
          auth.user.id,
          String(req.params.boardId),
          String(req.params.commentId),
        );
        res.status(200).json({ comment });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
