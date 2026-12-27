import {
  CreateEvalObjectRequestSchema,
  UpdateEvalObjectRequestSchema,
} from "@mirro/shared";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { getBoardPrincipal } from "../middleware/auth.js";
import { validateRequest } from "../middleware/validate.js";
import type { BoardDocumentService } from "../services/board-document.service.js";
import type { EvalService } from "../services/eval.service.js";

const BoardParamsSchema = z.object({
  boardId: z.string().min(1),
});

const BoardObjectParamsSchema = z.object({
  boardId: z.string().min(1),
  id: z.string().min(1),
});

export interface EvalRouterDeps {
  evalService: EvalService;
}

export interface EvalBoardObjectsRouterDeps {
  boardDocumentService: BoardDocumentService;
  requireBoardPrincipal: RequestHandler;
}

/**
 * Mounted ONLY when ENABLE_EVAL_API=true.
 * Creates an isolated workspace, board, 4 role identities, and Bearer JWTs.
 */
export function createEvalRouter(deps: EvalRouterDeps): Router {
  const router = Router();
  const { evalService } = deps;

  router.post("/session", async (_req, res, next) => {
    try {
      const session = await evalService.createEvalSession();
      res.status(201).json(session);
    } catch (error) {
      next(error);
    }
  });

  return router;
}

/**
 * Mounted under /api/boards ONLY when ENABLE_EVAL_API=true.
 * Simplified board-object REST API (exact contract, CRDT-backed).
 */
export function createEvalBoardObjectsRouter(deps: EvalBoardObjectsRouterDeps): Router {
  const router = Router();
  const { boardDocumentService, requireBoardPrincipal } = deps;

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

  return router;
}
