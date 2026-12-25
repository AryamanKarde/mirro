import {
  AcceptInvitationRequestSchema,
  PaginationQuerySchema,
  type PaginationQuery,
} from "@mirro/shared";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { getAuthenticatedContext } from "../middleware/auth.js";
import { getValidatedQuery, validateRequest } from "../middleware/validate.js";
import type { InvitationService } from "../services/invitation.service.js";

const InvitationIdParamsSchema = z.object({
  invitationId: z.string().min(1),
});

export interface InvitationRouterDeps {
  invitationService: InvitationService;
  requireAuth: RequestHandler;
}

export function createInvitationRouter(deps: InvitationRouterDeps): Router {
  const router = Router();
  const { invitationService, requireAuth } = deps;

  router.use(requireAuth);

  router.get(
    "/me",
    validateRequest({ query: PaginationQuerySchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const query = getValidatedQuery<PaginationQuery>(req);
        const result = await invitationService.listPendingForUser(auth.user.email, query);
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/accept",
    validateRequest({ body: AcceptInvitationRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const invitation = await invitationService.acceptByToken(
          auth.user.id,
          auth.user.email,
          req.body.token,
        );
        res.status(200).json({ invitation });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:invitationId/accept",
    validateRequest({ params: InvitationIdParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const invitation = await invitationService.acceptById(
          auth.user.id,
          auth.user.email,
          String(req.params.invitationId),
        );
        res.status(200).json({ invitation });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
