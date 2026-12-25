import { Router } from "express";
import type { EvalService } from "../services/eval.service.js";

export interface EvalRouterDeps {
  evalService: EvalService;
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
