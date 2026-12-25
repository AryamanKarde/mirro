import { Router, type RequestHandler } from "express";
import type { AuthorizationService } from "../services/authorization.service.js";

/**
 * Strictly read-only catalog endpoints for predefined system roles & permissions.
 * System roles cannot be created, modified, or deleted via application APIs.
 */
export function createRolesRouter(deps: {
  authz: AuthorizationService;
  requireAuth: RequestHandler;
}): Router {
  const router = Router();
  const { authz, requireAuth } = deps;

  router.get("/roles", requireAuth, async (_req, res, next) => {
    try {
      const roles = await authz.listSystemRoles();
      res.status(200).json({ roles });
    } catch (error) {
      next(error);
    }
  });

  router.get("/permissions", requireAuth, async (_req, res, next) => {
    try {
      const permissions = await authz.listSystemPermissions();
      res.status(200).json({ permissions });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
