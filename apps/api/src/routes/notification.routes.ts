import {
  NotificationListQuerySchema,
  type NotificationListQuery,
} from "@mirro/shared";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { getAuthenticatedContext } from "../middleware/auth.js";
import { getValidatedQuery, validateRequest } from "../middleware/validate.js";
import type { NotificationService } from "../services/notification.service.js";

const NotificationParamsSchema = z.object({
  notificationId: z.string().min(1),
});

export interface NotificationRouterDeps {
  notificationService: NotificationService;
  requireAuth: RequestHandler;
}

export function createNotificationRouter(deps: NotificationRouterDeps): Router {
  const router = Router();
  const { notificationService, requireAuth } = deps;

  router.use(requireAuth);

  router.get(
    "/",
    validateRequest({ query: NotificationListQuerySchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const query = getValidatedQuery<NotificationListQuery>(req);
        const result = await notificationService.listForUser(auth.user.id, query);
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post("/read-all", async (req, res, next) => {
    try {
      const auth = getAuthenticatedContext(req);
      const result = await notificationService.markAllRead(auth.user.id);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post(
    "/:notificationId/read",
    validateRequest({ params: NotificationParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const notification = await notificationService.markRead(
          auth.user.id,
          String(req.params.notificationId),
        );
        res.status(200).json({ notification });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
