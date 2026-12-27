import {
  AiJobListQuerySchema,
  ApplyAiJobRequestSchema,
  CreateAiJobRequestSchema,
  RejectAiJobRequestSchema,
  UndoAiJobRequestSchema,
  type AiJobListQuery,
} from "@mirro/shared";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { getAuthenticatedContext } from "../middleware/auth.js";
import { getValidatedQuery, validateRequest } from "../middleware/validate.js";
import type { AiJobService } from "../services/ai-job.service.js";

const BoardAiParamsSchema = z.object({
  boardId: z.string().min(1),
});

const BoardAiJobParamsSchema = z.object({
  boardId: z.string().min(1),
  jobId: z.string().min(1),
});

export interface AiRouterDeps {
  aiJobService: AiJobService;
  requireAuth: RequestHandler;
  perUserLimiter: RequestHandler;
  perBoardLimiter: RequestHandler;
}

/**
 * Mounted under `/api/boards/:boardId/ai` with `{ mergeParams: true }`.
 * Authenticated users only — anonymous share-link guests cannot invoke AI jobs.
 */
export function createAiRouter(deps: AiRouterDeps): Router {
  const router = Router({ mergeParams: true });
  const { aiJobService, requireAuth, perUserLimiter, perBoardLimiter } = deps;

  router.get(
    "/jobs",
    requireAuth,
    validateRequest({ params: BoardAiParamsSchema, query: AiJobListQuerySchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const query = getValidatedQuery<AiJobListQuery>(req);
        const result = await aiJobService.listJobs(auth.user.id, String(req.params.boardId), query);
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/jobs",
    requireAuth,
    perUserLimiter,
    perBoardLimiter,
    validateRequest({ params: BoardAiParamsSchema, body: CreateAiJobRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const idempotencyHeader = req.get("Idempotency-Key");
        const result = await aiJobService.createJob(
          auth.user.id,
          String(req.params.boardId),
          req.body,
          idempotencyHeader,
        );
        res.status(result.replayed ? 200 : 202).json({
          job: result.job,
          replayed: result.replayed,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/jobs/:jobId",
    requireAuth,
    validateRequest({ params: BoardAiJobParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const job = await aiJobService.getJob(
          auth.user.id,
          String(req.params.boardId),
          String(req.params.jobId),
        );
        res.status(200).json({ job });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/jobs/:jobId/cancel",
    requireAuth,
    validateRequest({ params: BoardAiJobParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const job = await aiJobService.cancelJob(
          auth.user.id,
          String(req.params.boardId),
          String(req.params.jobId),
        );
        res.status(200).json({ job });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/jobs/:jobId/apply",
    requireAuth,
    validateRequest({ params: BoardAiJobParamsSchema, body: ApplyAiJobRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const idempotencyHeader = req.get("Idempotency-Key");
        const result = await aiJobService.applyJob(
          auth.user.id,
          String(req.params.boardId),
          String(req.params.jobId),
          req.body,
          idempotencyHeader,
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/jobs/:jobId/reject",
    requireAuth,
    validateRequest({ params: BoardAiJobParamsSchema, body: RejectAiJobRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const job = await aiJobService.rejectJob(
          auth.user.id,
          String(req.params.boardId),
          String(req.params.jobId),
          req.body,
        );
        res.status(200).json({ job });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/jobs/:jobId/undo",
    requireAuth,
    validateRequest({ params: BoardAiJobParamsSchema, body: UndoAiJobRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const idempotencyHeader = req.get("Idempotency-Key");
        const result = await aiJobService.undoJob(
          auth.user.id,
          String(req.params.boardId),
          String(req.params.jobId),
          req.body,
          idempotencyHeader,
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
