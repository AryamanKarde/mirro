import { BOARD_TEMPLATES } from "@mirro/canvas-engine";
import { Router, type RequestHandler } from "express";

export interface TemplateRouterDeps {
  requireAuth: RequestHandler;
}

export function createTemplateRouter(deps: TemplateRouterDeps): Router {
  const router = Router();

  router.get("/", deps.requireAuth, (_req, res) => {
    res.status(200).json({ templates: BOARD_TEMPLATES });
  });

  return router;
}
