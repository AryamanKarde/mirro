import type { PrismaClient } from "@mirro/database";
import { HealthResponseSchema } from "@mirro/shared";
import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { ApiConfig } from "./config/env.js";
import { createLogger, type StructuredLogger } from "./lib/logger.js";
import { ApiMetricsRegistry } from "./lib/metrics.js";
import {
  NoopAccessRevocationNotifier,
  type AccessRevocationNotifier,
} from "./lib/revocation.js";
import { createRequireAuth, createRequireBoardPrincipal } from "./middleware/auth.js";
import { errorHandler } from "./middleware/error-handler.js";
import {
  createAiRateLimiters,
  createApiRateLimiters,
  createAuthRateLimiters,
} from "./middleware/rate-limit.js";
import { createAuthRouter } from "./routes/auth.routes.js";
import { createBoardRouter } from "./routes/board.routes.js";
import { createEvalBoardObjectsRouter, createEvalRouter } from "./routes/eval.routes.js";
import { createInvitationRouter } from "./routes/invitation.routes.js";
import { createNotificationRouter } from "./routes/notification.routes.js";
import { createRolesRouter } from "./routes/roles.routes.js";
import { createShareLinkRouter } from "./routes/share-link.routes.js";
import { createTemplateRouter } from "./routes/template.routes.js";
import { createWorkspaceRouter } from "./routes/workspace.routes.js";
import { ActivityService } from "./services/activity.service.js";
import { AiJobService, type BoardAiJobChangeNotifier } from "./services/ai-job.service.js";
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
import { CommentService, type BoardCommentChangeNotifier } from "./services/comment.service.js";
import { EvalService } from "./services/eval.service.js";
import { InvitationService } from "./services/invitation.service.js";
import { NotificationService, type UserNotificationNotifier } from "./services/notification.service.js";
import { WorkspaceService } from "./services/workspace.service.js";
import { WsTicketService } from "./services/ws-ticket.service.js";

export interface ReadinessStateProvider {
  isShuttingDown(): boolean;
  getRealtimeStats(): { activeRooms: number; totalConnections: number };
  isRedisEnabled(): boolean;
}

export interface CreateAppDeps {
  prisma: PrismaClient;
  config: ApiConfig;
  revocationNotifier?: AccessRevocationNotifier;
  boardDocumentPersistence?: BoardDocumentPersistence;
  documentChangeNotifier?: BoardDocumentChangeNotifier;
  commentChangeNotifier?: BoardCommentChangeNotifier;
  aiJobChangeNotifier?: BoardAiJobChangeNotifier;
  notificationNotifier?: UserNotificationNotifier;
  aiQueue?: AiJobQueue;
  wsTicketService?: WsTicketService;
  authz?: AuthorizationService;
  logger?: StructuredLogger;
  metrics?: ApiMetricsRegistry;
  readinessProvider?: ReadinessStateProvider;
}

function safeTokenMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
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
    ...(deps.notificationNotifier ? { notificationNotifier: deps.notificationNotifier } : {}),
    activityService,
  });
  const boardDocumentService = new BoardDocumentService({
    prisma,
    authz,
    persistence: documentPersistence,
    activityService,
    ...(deps.documentChangeNotifier ? { changeNotifier: deps.documentChangeNotifier } : {}),
  });
  const boardService = new BoardService({
    prisma,
    authz,
    revocationNotifier,
    boardDocumentService,
    notificationService,
    ...(deps.notificationNotifier ? { notificationNotifier: deps.notificationNotifier } : {}),
    activityService,
    config,
  });
  const invitationService = new InvitationService({
    prisma,
    authz,
    revocationNotifier,
    notificationService,
    ...(deps.notificationNotifier ? { notificationNotifier: deps.notificationNotifier } : {}),
    activityService,
  });
  const commentService = new CommentService({
    prisma,
    authz,
    notificationService,
    ...(deps.notificationNotifier ? { notificationNotifier: deps.notificationNotifier } : {}),
    ...(deps.commentChangeNotifier ? { commentChangeNotifier: deps.commentChangeNotifier } : {}),
    activityService,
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
    ...(deps.commentChangeNotifier ? { commentChangeNotifier: deps.commentChangeNotifier } : {}),
    ...(deps.aiJobChangeNotifier ? { aiJobChangeNotifier: deps.aiJobChangeNotifier } : {}),
  });

  const logger = deps.logger ?? createLogger({ level: config.logLevel, service: "api" });
  const metrics = deps.metrics ?? new ApiMetricsRegistry();
  const requireAuth = createRequireAuth({ prisma, config });
  const requireBoardPrincipal = createRequireBoardPrincipal({ prisma, config });
  const { credentialsLimiter, refreshLimiter } = createAuthRateLimiters(config);
  const { perUserLimiter: aiPerUserLimiter, perBoardLimiter: aiPerBoardLimiter } =
    createAiRateLimiters(config);
  const { generalApiLimiter, wsTicketLimiter } = createApiRateLimiters(config);

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy);

  // Correlation ID & structured request logging + latency metrics
  app.use((req: Request, res: Response, next: NextFunction) => {
    const incomingId = req.header("x-request-id");
    const requestId =
      incomingId && /^[a-zA-Z0-9._-]{1,64}$/.test(incomingId) ? incomingId : randomUUID();
    res.setHeader("X-Request-Id", requestId);
    const start = process.hrtime.bigint();
    res.on("finish", () => {
      const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
      const routePath =
        req.route && typeof req.route.path === "string"
          ? `${req.baseUrl}${req.route.path}`
          : req.path.replace(/\/[a-z0-9]{16,}/gi, "/:id");
      metrics.recordHttpRequest(req.method, routePath, res.statusCode, durationMs);
      if (config.nodeEnv !== "test" && req.path !== "/health") {
        logger.info("http_request", {
          requestId,
          method: req.method,
          path: req.path,
          status: res.statusCode,
          durationMs: Number(durationMs.toFixed(1)),
        });
      }
    });
    next();
  });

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
  app.use(generalApiLimiter);

  const checkDbHealth = async (): Promise<{ ok: boolean; latencyMs: number }> => {
    const start = process.hrtime.bigint();
    try {
      await prisma.$queryRaw`SELECT 1`;
      return { ok: true, latencyMs: Number(process.hrtime.bigint() - start) / 1_000_000 };
    } catch {
      return { ok: false, latencyMs: Number(process.hrtime.bigint() - start) / 1_000_000 };
    }
  };

  // Liveness endpoint: fast 200 while Node event loop is alive
  app.get("/health", (_req: Request, res: Response) => {
    const payload = HealthResponseSchema.parse({
      status: "ok",
      service: "api",
      timestamp: new Date().toISOString(),
    });
    res.status(200).json(payload);
  });

  // Readiness endpoint: verifies DB connectivity and drain state
  app.get("/ready", async (_req: Request, res: Response) => {
    const shuttingDown = deps.readinessProvider?.isShuttingDown() ?? false;
    const db = await checkDbHealth();
    const realtimeStats = deps.readinessProvider?.getRealtimeStats() ?? {
      activeRooms: 0,
      totalConnections: 0,
    };
    const redisEnabled = deps.readinessProvider?.isRedisEnabled() ?? false;
    const ready = !shuttingDown && db.ok;
    res.status(ready ? 200 : 503).json({
      status: ready ? "ready" : "not_ready",
      service: "api",
      shuttingDown,
      checks: {
        database: { status: db.ok ? "ok" : "error", latencyMs: Number(db.latencyMs.toFixed(2)) },
        redis: { status: redisEnabled ? "connected" : "disabled" },
      },
      realtime: realtimeStats,
      timestamp: new Date().toISOString(),
    });
  });

  // Prometheus metrics endpoint (requires METRICS_TOKEN Bearer header in production)
  app.get("/metrics", async (req: Request, res: Response) => {
    if (config.nodeEnv === "production") {
      if (!config.metricsToken) {
        res.status(404).json({ error: { code: "NOT_FOUND", message: "Not Found" } });
        return;
      }
      const authHeader = req.header("authorization") ?? "";
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      if (!token || !safeTokenMatches(token, config.metricsToken)) {
        res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Invalid metrics token" } });
        return;
      }
    }
    const db = await checkDbHealth();
    const realtimeStats = deps.readinessProvider?.getRealtimeStats() ?? {
      activeRooms: 0,
      totalConnections: 0,
    };
    res.setHeader("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
    res.status(200).send(
      metrics.renderPrometheus({
        activeWsRooms: realtimeStats.activeRooms,
        activeWsConnections: realtimeStats.totalConnections,
        dbHealthy: db.ok,
        dbLatencyMs: db.latencyMs,
        redisEnabled: deps.readinessProvider?.isRedisEnabled() ?? false,
      }),
    );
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
  app.use("/api/templates", createTemplateRouter({ requireAuth }));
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
      wsTicketLimiter,
      requireAuth,
      requireBoardPrincipal,
    }),
  );

  // Evaluation endpoints are mounted ONLY when ENABLE_EVAL_API=true.
  if (config.enableEvalApi) {
    const evalService = new EvalService({
      prisma,
      config,
      boardDocumentService,
    });
    app.use("/api/eval", createEvalRouter({ evalService }));
    app.use(
      "/api/boards",
      createEvalBoardObjectsRouter({
        boardDocumentService,
        requireBoardPrincipal,
      }),
    );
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
