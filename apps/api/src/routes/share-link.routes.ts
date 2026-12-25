import { ResolveShareLinkRequestSchema } from "@mirro/shared";
import { Router, type RequestHandler } from "express";
import { validateRequest } from "../middleware/validate.js";
import type { BoardService } from "../services/board.service.js";

export interface ShareLinkRouterDeps {
  boardService: BoardService;
  rateLimiter: RequestHandler;
}

/**
 * Public endpoint exchanging an opaque share-link token for a short-lived,
 * board-scoped anonymous JWT (strictly INHERIT boards only).
 */
export function createShareLinkRouter(deps: ShareLinkRouterDeps): Router {
  const router = Router();
  const { boardService, rateLimiter } = deps;

  router.post(
    "/resolve",
    rateLimiter,
    validateRequest({ body: ResolveShareLinkRequestSchema }),
    async (req, res, next) => {
      try {
        const resolved = await boardService.resolveShareLink(req.body.token);
        res.setHeader("Cache-Control", "no-store");
        res.status(200).json(resolved);
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
