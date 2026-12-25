import { randomUUID } from "node:crypto";
import {
  generateOpaqueToken,
  hashOpaqueToken,
  hashPassword,
  signAccessToken,
  verifyDummyPassword,
  verifyPassword,
} from "@mirro/auth";
import type { PrismaClient } from "@mirro/database";
import type {
  AuthResponse,
  LoginRequest,
  PublicUser,
  RegisterRequest,
  SessionSummary,
  UpdateProfileRequest,
} from "@mirro/shared";
import type { ApiConfig } from "../config/env.js";
import { ConflictError, NotFoundError, UnauthorizedError } from "../lib/errors.js";
import type { AccessRevocationNotifier } from "../lib/revocation.js";
import { toPublicUser, toSessionSummary } from "../lib/serializers.js";

export interface ClientMetadata {
  userAgent?: string | null;
  ipAddress?: string | null;
}

export interface AuthServiceDeps {
  prisma: PrismaClient;
  config: ApiConfig;
  revocationNotifier: AccessRevocationNotifier;
}

export class AuthService {
  private readonly prisma: PrismaClient;
  private readonly config: ApiConfig;
  private readonly revocationNotifier: AccessRevocationNotifier;

  constructor(deps: AuthServiceDeps) {
    this.prisma = deps.prisma;
    this.config = deps.config;
    this.revocationNotifier = deps.revocationNotifier;
  }

  private computeRefreshExpiry(now = new Date()): Date {
    return new Date(now.getTime() + this.config.refreshTokenTtlDays * 24 * 60 * 60 * 1000);
  }

  private async issueTokenPairForSession(
    user: PublicUser,
    sessionId: string,
    refreshToken: string,
  ): Promise<AuthResponse> {
    const signed = await signAccessToken({
      userId: user.id,
      sessionId,
      secret: this.config.jwtSecret,
      expiresInSeconds: this.config.accessTokenTtlSeconds,
      issuer: this.config.jwtIssuer,
      audience: this.config.jwtAudience,
    });

    return {
      user,
      accessToken: signed.token,
      accessTokenExpiresIn: signed.expiresInSeconds,
      refreshToken,
    };
  }

  async register(input: RegisterRequest, meta: ClientMetadata = {}): Promise<AuthResponse> {
    const existing = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictError("An account with this email already exists", "EMAIL_TAKEN");
    }

    const passwordHash = await hashPassword(input.password);
    const rawRefreshToken = generateOpaqueToken();
    const tokenHash = hashOpaqueToken(rawRefreshToken);
    const expiresAt = this.computeRefreshExpiry();
    const familyId = randomUUID();

    const { user, session } = await this.prisma.$transaction(async (tx) => {
      const createdUser = await tx.user.create({
        data: {
          email: input.email,
          displayName: input.displayName,
          passwordHash,
        },
        select: {
          id: true,
          email: true,
          displayName: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      const createdSession = await tx.userSession.create({
        data: {
          userId: createdUser.id,
          familyId,
          tokenHash,
          expiresAt,
          userAgent: meta.userAgent ?? null,
          ipAddress: meta.ipAddress ?? null,
          lastUsedAt: new Date(),
        },
        select: { id: true },
      });

      return { user: createdUser, session: createdSession };
    });

    return this.issueTokenPairForSession(toPublicUser(user), session.id, rawRefreshToken);
  }

  async login(input: LoginRequest, meta: ClientMetadata = {}): Promise<AuthResponse> {
    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: {
        id: true,
        email: true,
        displayName: true,
        passwordHash: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (!user) {
      await verifyDummyPassword(input.password);
      throw new UnauthorizedError("Invalid email or password", "INVALID_CREDENTIALS");
    }

    const validPassword = await verifyPassword(user.passwordHash, input.password);
    if (!validPassword) {
      throw new UnauthorizedError("Invalid email or password", "INVALID_CREDENTIALS");
    }

    const rawRefreshToken = generateOpaqueToken();
    const tokenHash = hashOpaqueToken(rawRefreshToken);
    const expiresAt = this.computeRefreshExpiry();

    const session = await this.prisma.userSession.create({
      data: {
        userId: user.id,
        familyId: randomUUID(),
        tokenHash,
        expiresAt,
        userAgent: meta.userAgent ?? null,
        ipAddress: meta.ipAddress ?? null,
        lastUsedAt: new Date(),
      },
      select: { id: true },
    });

    return this.issueTokenPairForSession(toPublicUser(user), session.id, rawRefreshToken);
  }

  /**
   * Rotates a refresh token atomically inside a transaction.
   * If an already-revoked refresh token is presented (reuse/replay detection),
   * the entire session family is immediately revoked.
   */
  async refresh(rawRefreshToken: string, meta: ClientMetadata = {}): Promise<AuthResponse> {
    const tokenHash = hashOpaqueToken(rawRefreshToken);
    const now = new Date();

    const existing = await this.prisma.userSession.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        userId: true,
        familyId: true,
        expiresAt: true,
        revokedAt: true,
        user: {
          select: {
            id: true,
            email: true,
            displayName: true,
            createdAt: true,
            updatedAt: true,
          },
        },
      },
    });

    if (!existing) {
      throw new UnauthorizedError("Invalid refresh token", "INVALID_REFRESH_TOKEN");
    }

    if (existing.revokedAt !== null) {
      // Possible token theft/replay: revoke the whole session family.
      await this.prisma.userSession.updateMany({
        where: { familyId: existing.familyId, revokedAt: null },
        data: { revokedAt: now },
      });
      await this.revocationNotifier.notify({
        type: "session_revoked",
        userId: existing.userId,
        occurredAt: now.toISOString(),
      });
      throw new UnauthorizedError(
        "Refresh token has been revoked; session family invalidated",
        "REFRESH_TOKEN_REUSED",
      );
    }

    if (existing.expiresAt.getTime() <= now.getTime()) {
      await this.prisma.userSession.update({
        where: { id: existing.id },
        data: { revokedAt: now },
      });
      throw new UnauthorizedError("Refresh token has expired", "REFRESH_TOKEN_EXPIRED");
    }

    const nextRawRefreshToken = generateOpaqueToken();
    const nextTokenHash = hashOpaqueToken(nextRawRefreshToken);
    const nextExpiresAt = this.computeRefreshExpiry(now);

    const rotatedSession = await this.prisma.$transaction(async (tx) => {
      const nextSession = await tx.userSession.create({
        data: {
          userId: existing.userId,
          familyId: existing.familyId,
          tokenHash: nextTokenHash,
          expiresAt: nextExpiresAt,
          userAgent: meta.userAgent ?? null,
          ipAddress: meta.ipAddress ?? null,
          lastUsedAt: now,
        },
        select: { id: true },
      });

      const updated = await tx.userSession.updateMany({
        where: { id: existing.id, revokedAt: null },
        data: {
          revokedAt: now,
          replacedBySessionId: nextSession.id,
        },
      });

      if (updated.count === 0) {
        // Concurrent refresh race lost: revoke the newly created token and abort.
        await tx.userSession.updateMany({
          where: { familyId: existing.familyId, revokedAt: null },
          data: { revokedAt: now },
        });
        throw new UnauthorizedError(
          "Refresh token was already consumed",
          "REFRESH_TOKEN_REUSED",
        );
      }

      return nextSession;
    });

    return this.issueTokenPairForSession(
      toPublicUser(existing.user),
      rotatedSession.id,
      nextRawRefreshToken,
    );
  }

  async logoutBySessionId(userId: string, sessionId: string): Promise<void> {
    const now = new Date();
    const result = await this.prisma.userSession.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: now },
    });

    if (result.count > 0) {
      await this.revocationNotifier.notify({
        type: "session_revoked",
        userId,
        sessionId,
        occurredAt: now.toISOString(),
      });
    }
  }

  async logoutByRefreshToken(rawRefreshToken: string): Promise<void> {
    const now = new Date();
    const tokenHash = hashOpaqueToken(rawRefreshToken);
    const session = await this.prisma.userSession.findUnique({
      where: { tokenHash },
      select: { id: true, userId: true, revokedAt: true },
    });

    if (session && session.revokedAt === null) {
      await this.prisma.userSession.update({
        where: { id: session.id },
        data: { revokedAt: now },
      });
      await this.revocationNotifier.notify({
        type: "session_revoked",
        userId: session.userId,
        sessionId: session.id,
        occurredAt: now.toISOString(),
      });
    }
  }

  async logoutAll(userId: string): Promise<number> {
    const now = new Date();
    const result = await this.prisma.userSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now },
    });

    if (result.count > 0) {
      await this.revocationNotifier.notify({
        type: "session_revoked",
        userId,
        occurredAt: now.toISOString(),
      });
    }

    return result.count;
  }

  async getProfile(userId: string): Promise<PublicUser> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        displayName: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!user) {
      throw new NotFoundError("User not found", "USER_NOT_FOUND");
    }
    return toPublicUser(user);
  }

  async updateProfile(userId: string, input: UpdateProfileRequest): Promise<PublicUser> {
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { displayName: input.displayName },
      select: {
        id: true,
        email: true,
        displayName: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return toPublicUser(user);
  }

  async listSessions(userId: string, currentSessionId: string): Promise<SessionSummary[]> {
    const sessions = await this.prisma.userSession.findMany({
      where: {
        userId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        createdAt: true,
        expiresAt: true,
        lastUsedAt: true,
        userAgent: true,
      },
    });

    return sessions.map((session) => toSessionSummary(session, currentSessionId));
  }

  async revokeSession(userId: string, sessionId: string): Promise<void> {
    const now = new Date();
    const session = await this.prisma.userSession.findFirst({
      where: { id: sessionId, userId },
      select: { id: true, revokedAt: true },
    });

    if (!session) {
      throw new NotFoundError("Session not found", "SESSION_NOT_FOUND");
    }

    if (session.revokedAt === null) {
      await this.prisma.userSession.update({
        where: { id: session.id },
        data: { revokedAt: now },
      });
      await this.revocationNotifier.notify({
        type: "session_revoked",
        userId,
        sessionId: session.id,
        occurredAt: now.toISOString(),
      });
    }
  }
}
