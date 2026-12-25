import type { PrismaClient } from "@mirro/database";
import { HealthResponseSchema } from "@mirro/shared";
import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import type { ApiConfig } from "./config/env.js";
import {
  NoopAccessRevocationNotifier,
  type AccessRevocationNotifier,
} from "./lib/revocation.js";
import { createRequireAuth, createRequireBoardPrincipal } from "./middleware/auth.js";
import { errorHandler } from "./middleware/error-handler.js";
import { createAiRateLimiters, createAuthRateLimiters } from "./middleware/rate-limit.js";
import { createAuthRouter } from "./routes/auth.routes.js";
import { createBoardRouter } from "./routes/board.routes.js";
import { createEvalRouter } from "./routes/eval.routes.js";
import { createInvitationRouter } from "./routes/invitation.routes.js";
import { createNotificationRouter } from "./routes/notification.routes.js";
import { createRolesRouter } from "./routes/roles.routes.js";
import { createShareLinkRouter } from "./routes/share-link.routes.js";
import { createWorkspaceRouter } from "./routes/workspace.routes.js";
import { ActivityService } from "./services/activity.service.js";
import { AiJobService } from "./services/ai-job.service.js";
import { createAiJobQueue, type AiJobQueue } from "./services/ai-queue.js";
import { AuthService } from "./services/auth.service.js";
import { AuthorizationService } from "./services/authorization.service.js";
import {
  PrismaBoardDocumentPersistence,
  type BoardDocumentPersistence,
} from "./services/board-document.persistence.js";
import {
  BoardDocumentService,
  type BoardDocumentChangeNotifier,
} from "./services/board-document.service.js";
import { BoardService } from "./services/board.service.js";
import { CommentService } from "./services/comment.service.js";
import { EvalService } from "./services/eval.service.js";
import { InvitationService } from "./services/invitation.service.js";
import { NotificationService } from "./services/notification.service.js";
import { WorkspaceService } from "./services/workspace.service.js";
import { WsTicketService } from "./services/ws-ticket.service.js";

export interface CreateAppDeps {
  prisma: PrismaClient;
  config: ApiConfig;
  revocationNotifier?: AccessRevocationNotifier;
  boardDocumentPersistence?: BoardDocumentPersistence;
  documentChangeNotifier?: BoardDocumentChangeNotifier;
  aiQueue?: AiJobQueue;
  wsTicketService?: WsTicketService;
  authz?: AuthorizationService;
}

const BOARD_DOCUMENT_PATH_PATTERN = /^\/api\/boards\/[^/]+\/document\/?$/;

/**
 * Express app factory without binding a TCP port so integration tests can
 * mount the real application directly via supertest or attach it to a single
 * shared HTTP server alongside `@mirro/realtime`.
 */
export function createApp(deps: CreateAppDeps): Express {
  const { prisma, config } = deps;
  const revocationNotifier = deps.revocationNotifier ?? new NoopAccessRevocationNotifier();
  const documentPersistence =
    deps.boardDocumentPersistence ?? new PrismaBoardDocumentPersistence(prisma);

  const authz = deps.authz ?? new AuthorizationService(prisma);
  const notificationService = new NotificationService(prisma);
  const activityService = new ActivityService(prisma, authz);
  const wsTicketService =
    deps.wsTicketService ??
    new WsTicketService({
      prisma,
      authz,
      ticketTtlSeconds: config.wsTicketTtlSeconds,
    });
  const authService = new AuthService({ prisma, config, revocationNotifier });
  const workspaceService = new WorkspaceService({
    prisma,
    authz,
    revocationNotifier,
    notificationService,
    activityService,
  });
  const boardDocumentService = new BoardDocumentService({
    prisma,
    authz,
    persistence: documentPersistence,
    ...(deps.documentChangeNotifier ? { changeNotifier: deps.documentChangeNotifier } : {}),
  });
  const boardService = new BoardService({
    prisma,
    authz,
    revocationNotifier,
    boardDocumentService,
    notificationService,
    activityService,
    config,
  });
  const invitationService = new InvitationService({
    prisma,
    authz,
    revocationNotifier,
    notificationService,
    activityService,
  });
  const commentService = new CommentService({
    prisma,
    authz,
    notificationService,
    activityService,
  });
  const evalService = new EvalService({
    prisma,
    config,
    boardDocumentService,
  });
  const aiQueue = deps.aiQueue ?? createAiJobQueue(config.redisUrl, config.aiQueueName);
  const aiJobService = new AiJobService({
    prisma,
    authz,
    persistence: documentPersistence,
    aiQueue,
    activityService,
    config,
    ...(deps.documentChangeNotifier ? { changeNotifier: deps.documentChangeNotifier } : {}),
  });

  const requireAuth = createRequireAuth({ prisma, config });
  const requireBoardPrincipal = createRequireBoardPrincipal({ prisma, config });
  const { credentialsLimiter, refreshLimiter } = createAuthRateLimiters(config);
  const { perUserLimiter: aiPerUserLimiter, perBoardLimiter: aiPerBoardLimiter } =
    createAiRateLimiters(config);

  const app = express();
  app.disable("x-powered-by");

  app.use(helmet());
  app.use(
    cors({
      origin: config.allowedOrigins.length === 1 ? config.allowedOrigins[0] : config.allowedOrigins,
      credentials: true,
    }),
  );

  // Allow up to 5mb JSON payloads exclusively for full board document saves
  // while keeping all other API routes capped at 1mb.
  const standardJsonParser = express.json({ limit: "1mb" });
  const documentJsonParser = express.json({ limit: "5mb" });
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method === "PUT" && BOARD_DOCUMENT_PATH_PATTERN.test(req.path)) {
      documentJsonParser(req, res, next);
      return;
    }
    standardJsonParser(req, res, next);
  });

  app.use(cookieParser());

  app.get("/health", (_req: Request, res: Response) => {
    const payload = HealthResponseSchema.parse({
      status: "ok",
      service: "api",
      timestamp: new Date().toISOString(),
    });
    res.status(200).json(payload);
  });

  app.use(
    "/api/auth",
    createAuthRouter({
      authService,
      config,
      requireAuth,
      credentialsLimiter,
      refreshLimiter,
    }),
  );
  app.use("/api", createRolesRouter({ authz, requireAuth }));
  app.use(
    "/api/invitations",
    createInvitationRouter({ invitationService, requireAuth }),
  );
  app.use(
    "/api/share-links",
    createShareLinkRouter({ boardService, rateLimiter: refreshLimiter }),
  );
  app.use(
    "/api/notifications",
    createNotificationRouter({ notificationService, requireAuth }),
  );
  app.use(
    "/api/workspaces",
    createWorkspaceRouter({
      workspaceService,
      boardService,
      invitationService,
      activityService,
      requireAuth,
    }),
  );
  app.use(
    "/api/boards",
    createBoardRouter({
      boardService,
      boardDocumentService,
      wsTicketService,
      invitationService,
      commentService,
      activityService,
      aiJobService,
      aiPerUserLimiter,
      aiPerBoardLimiter,
      requireAuth,
      requireBoardPrincipal,
    }),
  );

  // Only POST /api/eval/session is gated behind ENABLE_EVAL_API=true.
  // Board object REST endpoints (/api/boards/:boardId/objects) are always mounted.
  if (config.enableEvalApi) {
    app.use("/api/eval", createEvalRouter({ evalService }));
  }

  app.use((_req: Request, res: Response) => {
    res.status(404).json({
      error: {
        code: "NOT_FOUND",
        message: "Not Found",
      },
    });
  });

  app.use(errorHandler);

  return app;
}
