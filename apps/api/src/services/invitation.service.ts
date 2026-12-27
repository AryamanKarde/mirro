import { generateOpaqueToken, hashOpaqueToken } from "@mirro/auth";
import type { PrismaClient } from "@mirro/database";
import { evaluateInvitationRoleAssignment } from "@mirro/permissions";
import type {
  CreateBoardInvitationRequest,
  CreateWorkspaceInvitationRequest,
  CreatedInvitationResponse,
  InvitationSummary,
  PaginationMeta,
  PaginationQuery,
} from "@mirro/shared";
import { DEFAULT_PAGE, DEFAULT_PAGE_LIMIT } from "@mirro/shared";
import {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "../lib/errors.js";
import { buildPaginationMeta, toSkipTake } from "../lib/pagination.js";
import type { AccessRevocationNotifier } from "../lib/revocation.js";
import { toInvitationSummary } from "../lib/serializers.js";
import type { ActivityService } from "./activity.service.js";
import type { AuthorizationService } from "./authorization.service.js";
import type { NotificationService, UserNotificationNotifier } from "./notification.service.js";

export interface InvitationServiceDeps {
  prisma: PrismaClient;
  authz: AuthorizationService;
  revocationNotifier: AccessRevocationNotifier;
  notificationService: NotificationService;
  notificationNotifier?: UserNotificationNotifier;
  activityService: ActivityService;
}

const INVITATION_SELECT = {
  id: true,
  targetType: true,
  workspaceId: true,
  boardId: true,
  email: true,
  roleScope: true,
  status: true,
  expiresAt: true,
  acceptedAt: true,
  revokedAt: true,
  createdAt: true,
  updatedAt: true,
  role: { select: { code: true } },
  workspace: { select: { name: true } },
  board: { select: { title: true, workspaceId: true } },
  invitedBy: {
    select: {
      id: true,
      email: true,
      displayName: true,
      createdAt: true,
      updatedAt: true,
    },
  },
} as const;

const DEFAULT_PAGINATION: PaginationQuery = {
  page: DEFAULT_PAGE,
  limit: DEFAULT_PAGE_LIMIT,
};

function computeExpiry(hours: number): Date {
  return new Date(Date.now() + hours * 60 * 60 * 1000);
}

/**
 * Manages workspace and board invitations using secure random tokens hashed
 * with SHA-256 at rest. Raw tokens are returned once on creation and never stored.
 */
export class InvitationService {
  private readonly prisma: PrismaClient;
  private readonly authz: AuthorizationService;
  private readonly revocationNotifier: AccessRevocationNotifier;
  private readonly notificationService: NotificationService;
  private readonly notificationNotifier: UserNotificationNotifier | undefined;
  private readonly activityService: ActivityService;

  constructor(deps: InvitationServiceDeps) {
    this.prisma = deps.prisma;
    this.authz = deps.authz;
    this.revocationNotifier = deps.revocationNotifier;
    this.notificationService = deps.notificationService;
    this.notificationNotifier = deps.notificationNotifier;
    this.activityService = deps.activityService;
  }

  private async emitNotificationsChanged(userIds: readonly string[]): Promise<void> {
    if (!this.notificationNotifier || userIds.length === 0) {
      return;
    }
    try {
      await this.notificationNotifier.notifyUsers(userIds);
    } catch {
      // Realtime fan-out failures must not fail an already-committed DB write.
    }
  }

  async createWorkspaceInvitation(
    actorUserId: string,
    workspaceId: string,
    input: CreateWorkspaceInvitationRequest,
  ): Promise<CreatedInvitationResponse> {
    const { membership } = await this.authz.requireWorkspacePermission(
      actorUserId,
      workspaceId,
      "workspace.invite_members",
    );

    const guard = evaluateInvitationRoleAssignment({
      actorRoles: membership.roleCodes,
      targetRole: input.roleCode,
    });
    if (!guard.allowed) {
      throw new ForbiddenError(`Invitation role denied: ${guard.reason}`, guard.reason);
    }

    const workspace = await this.authz.requireWorkspaceExists(workspaceId);
    const normalizedEmail = input.email.toLowerCase();

    const existingUser = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true },
    });

    if (existingUser) {
      const existingMember = await this.prisma.workspaceMembership.findUnique({
        where: { workspaceId_userId: { workspaceId, userId: existingUser.id } },
        select: { id: true },
      });
      if (existingMember) {
        throw new ConflictError(
          "User is already a member of this workspace",
          "MEMBERSHIP_ALREADY_EXISTS",
        );
      }
    }

    const now = new Date();
    // Mark any stale pending invitations past expiry before checking duplicates.
    await this.prisma.invitation.updateMany({
      where: {
        targetType: "WORKSPACE",
        workspaceId,
        email: normalizedEmail,
        status: "PENDING",
        expiresAt: { lte: now },
      },
      data: { status: "EXPIRED" },
    });

    const duplicate = await this.prisma.invitation.findFirst({
      where: {
        targetType: "WORKSPACE",
        workspaceId,
        email: normalizedEmail,
        status: "PENDING",
        expiresAt: { gt: now },
      },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictError(
        "A pending invitation already exists for this email",
        "INVITATION_ALREADY_EXISTS",
      );
    }

    const roleRecord = await this.prisma.role.findUnique({
      where: { scope_code: { scope: "WORKSPACE", code: input.roleCode } },
      select: { id: true },
    });
    if (!roleRecord) {
      throw new BadRequestError("Invalid workspace role", "INVALID_ROLE");
    }

    const rawToken = generateOpaqueToken(32);
    const tokenHash = hashOpaqueToken(rawToken);
    const expiresAt = computeExpiry(input.expiresInHours);

    const created = await this.prisma.$transaction(async (tx) => {
      const invitation = await tx.invitation.create({
        data: {
          targetType: "WORKSPACE",
          workspaceId,
          email: normalizedEmail,
          roleId: roleRecord.id,
          roleScope: "WORKSPACE",
          tokenHash,
          status: "PENDING",
          invitedById: actorUserId,
          expiresAt,
        },
        select: INVITATION_SELECT,
      });

      await this.activityService.record(
        {
          workspaceId,
          actorId: actorUserId,
          targetUserId: existingUser?.id ?? null,
          type: "INVITATION_CREATED",
          entityType: "invitation",
          entityId: invitation.id,
          metadata: {
            targetType: "WORKSPACE",
            email: normalizedEmail,
            roleCode: input.roleCode,
            expiresAt: expiresAt.toISOString(),
          },
        },
        tx,
      );

      if (existingUser) {
        await this.notificationService.create(
          {
            userId: existingUser.id,
            actorId: actorUserId,
            type: "INVITATION_RECEIVED",
            workspaceId,
            invitationId: invitation.id,
            title: `Invited to workspace "${workspace.name}"`,
            body: `You were invited to join "${workspace.name}" as ${input.roleCode}.`,
            metadata: {
              targetType: "WORKSPACE",
              roleCode: input.roleCode,
              expiresAt: expiresAt.toISOString(),
            },
          },
          tx,
        );
      }

      return invitation;
    });

    if (existingUser) {
      await this.emitNotificationsChanged([existingUser.id]);
    }

    return {
      invitation: toInvitationSummary(created, now),
      token: rawToken,
    };
  }

  async createBoardInvitation(
    actorUserId: string,
    boardId: string,
    input: CreateBoardInvitationRequest,
  ): Promise<CreatedInvitationResponse> {
    const { context } = await this.authz.requireBoardPermission(
      actorUserId,
      boardId,
      "member.invite",
    );

    const normalizedEmail = input.email.toLowerCase();
    const existingUser = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true },
    });

    if (existingUser) {
      const existingGrant = await this.prisma.boardAccessGrant.findUnique({
        where: { boardId_userId: { boardId, userId: existingUser.id } },
        select: { id: true },
      });
      if (existingGrant) {
        throw new ConflictError(
          "User already has an explicit access grant on this board",
          "GRANT_EXISTS",
        );
      }
    }

    const now = new Date();
    await this.prisma.invitation.updateMany({
      where: {
        targetType: "BOARD",
        boardId,
        email: normalizedEmail,
        status: "PENDING",
        expiresAt: { lte: now },
      },
      data: { status: "EXPIRED" },
    });

    const duplicate = await this.prisma.invitation.findFirst({
      where: {
        targetType: "BOARD",
        boardId,
        email: normalizedEmail,
        status: "PENDING",
        expiresAt: { gt: now },
      },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictError(
        "A pending board invitation already exists for this email",
        "INVITATION_ALREADY_EXISTS",
      );
    }

    const roleRecord = await this.prisma.role.findUnique({
      where: { scope_code: { scope: "BOARD", code: input.roleCode } },
      select: { id: true },
    });
    if (!roleRecord) {
      throw new BadRequestError("Invalid board role", "INVALID_ROLE");
    }

    const rawToken = generateOpaqueToken(32);
    const tokenHash = hashOpaqueToken(rawToken);
    const expiresAt = computeExpiry(input.expiresInHours);

    const created = await this.prisma.$transaction(async (tx) => {
      const invitation = await tx.invitation.create({
        data: {
          targetType: "BOARD",
          boardId,
          email: normalizedEmail,
          roleId: roleRecord.id,
          roleScope: "BOARD",
          tokenHash,
          status: "PENDING",
          invitedById: actorUserId,
          expiresAt,
        },
        select: INVITATION_SELECT,
      });

      await this.activityService.record(
        {
          workspaceId: context.board.workspaceId,
          boardId,
          actorId: actorUserId,
          targetUserId: existingUser?.id ?? null,
          type: "INVITATION_CREATED",
          entityType: "invitation",
          entityId: invitation.id,
          metadata: {
            targetType: "BOARD",
            email: normalizedEmail,
            roleCode: input.roleCode,
            expiresAt: expiresAt.toISOString(),
          },
        },
        tx,
      );

      if (existingUser) {
        await this.notificationService.create(
          {
            userId: existingUser.id,
            actorId: actorUserId,
            type: "INVITATION_RECEIVED",
            workspaceId: context.board.workspaceId,
            boardId,
            invitationId: invitation.id,
            title: `Invited to board "${context.board.title}"`,
            body: `You were invited to collaborate on "${context.board.title}" as ${input.roleCode}.`,
            metadata: {
              targetType: "BOARD",
              roleCode: input.roleCode,
              expiresAt: expiresAt.toISOString(),
            },
          },
          tx,
        );
      }

      return invitation;
    });

    if (existingUser) {
      await this.emitNotificationsChanged([existingUser.id]);
    }

    return {
      invitation: toInvitationSummary(created, now),
      token: rawToken,
    };
  }

  async listWorkspaceInvitations(
    actorUserId: string,
    workspaceId: string,
    pagination: PaginationQuery = DEFAULT_PAGINATION,
  ): Promise<{ invitations: InvitationSummary[]; pagination: PaginationMeta }> {
    await this.authz.requireWorkspacePermission(
      actorUserId,
      workspaceId,
      "workspace.invite_members",
    );

    const { skip, take } = toSkipTake(pagination);
    const [rows, total] = await Promise.all([
      this.prisma.invitation.findMany({
        where: { targetType: "WORKSPACE", workspaceId },
        orderBy: { createdAt: "desc" },
        skip,
        take,
        select: INVITATION_SELECT,
      }),
      this.prisma.invitation.count({ where: { targetType: "WORKSPACE", workspaceId } }),
    ]);

    const now = new Date();
    return {
      invitations: rows.map((row) => toInvitationSummary(row, now)),
      pagination: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  }

  async listBoardInvitations(
    actorUserId: string,
    boardId: string,
    pagination: PaginationQuery = DEFAULT_PAGINATION,
  ): Promise<{ invitations: InvitationSummary[]; pagination: PaginationMeta }> {
    const context = await this.authz.loadBoardAccessContext(actorUserId, boardId);
    const allowed =
      this.authz.evaluateBoardFromContext(actorUserId, context, "member.invite").allowed ||
      this.authz.evaluateBoardFromContext(actorUserId, context, "board.share").allowed;
    if (!allowed) {
      throw new ForbiddenError("Missing permission to view board invitations", "MISSING_PERMISSION");
    }

    const { skip, take } = toSkipTake(pagination);
    const [rows, total] = await Promise.all([
      this.prisma.invitation.findMany({
        where: { targetType: "BOARD", boardId },
        orderBy: { createdAt: "desc" },
        skip,
        take,
        select: INVITATION_SELECT,
      }),
      this.prisma.invitation.count({ where: { targetType: "BOARD", boardId } }),
    ]);

    const now = new Date();
    return {
      invitations: rows.map((row) => toInvitationSummary(row, now)),
      pagination: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  }

  async listPendingForUser(
    email: string,
    pagination: PaginationQuery = DEFAULT_PAGINATION,
  ): Promise<{ invitations: InvitationSummary[]; pagination: PaginationMeta }> {
    const normalizedEmail = email.toLowerCase();
    const now = new Date();
    const { skip, take } = toSkipTake(pagination);

    const where = {
      email: normalizedEmail,
      status: "PENDING" as const,
      revokedAt: null,
      expiresAt: { gt: now },
      OR: [
        { workspace: { deletedAt: null } },
        { board: { deletedAt: null, workspace: { deletedAt: null } } },
      ],
    };

    const [rows, total] = await Promise.all([
      this.prisma.invitation.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take,
        select: INVITATION_SELECT,
      }),
      this.prisma.invitation.count({ where }),
    ]);

    return {
      invitations: rows.map((row) => toInvitationSummary(row, now)),
      pagination: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  }

  async revokeWorkspaceInvitation(
    actorUserId: string,
    workspaceId: string,
    invitationId: string,
  ): Promise<void> {
    await this.authz.requireWorkspacePermission(
      actorUserId,
      workspaceId,
      "workspace.invite_members",
    );

    const invitation = await this.prisma.invitation.findFirst({
      where: { id: invitationId, targetType: "WORKSPACE", workspaceId },
      select: { id: true, status: true, email: true },
    });
    if (!invitation) {
      throw new NotFoundError("Invitation not found", "INVITATION_NOT_FOUND");
    }
    if (invitation.status === "ACCEPTED") {
      throw new ConflictError("Accepted invitations cannot be revoked", "INVITATION_ALREADY_ACCEPTED");
    }
    if (invitation.status === "REVOKED") {
      return;
    }

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.invitation.update({
        where: { id: invitation.id },
        data: { status: "REVOKED", revokedAt: now },
      });
      await this.activityService.record(
        {
          workspaceId,
          actorId: actorUserId,
          type: "INVITATION_REVOKED",
          entityType: "invitation",
          entityId: invitation.id,
          metadata: { targetType: "WORKSPACE", email: invitation.email },
        },
        tx,
      );
    });
  }

  async revokeBoardInvitation(
    actorUserId: string,
    boardId: string,
    invitationId: string,
  ): Promise<void> {
    const { context } = await this.authz.requireBoardPermission(
      actorUserId,
      boardId,
      "member.invite",
    );

    const invitation = await this.prisma.invitation.findFirst({
      where: { id: invitationId, targetType: "BOARD", boardId },
      select: { id: true, status: true, email: true },
    });
    if (!invitation) {
      throw new NotFoundError("Invitation not found", "INVITATION_NOT_FOUND");
    }
    if (invitation.status === "ACCEPTED") {
      throw new ConflictError("Accepted invitations cannot be revoked", "INVITATION_ALREADY_ACCEPTED");
    }
    if (invitation.status === "REVOKED") {
      return;
    }

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.invitation.update({
        where: { id: invitation.id },
        data: { status: "REVOKED", revokedAt: now },
      });
      await this.activityService.record(
        {
          workspaceId: context.board.workspaceId,
          boardId,
          actorId: actorUserId,
          type: "INVITATION_REVOKED",
          entityType: "invitation",
          entityId: invitation.id,
          metadata: { targetType: "BOARD", email: invitation.email },
        },
        tx,
      );
    });
  }

  async acceptByToken(
    actorUserId: string,
    actorEmail: string,
    rawToken: string,
  ): Promise<InvitationSummary> {
    const tokenHash = hashOpaqueToken(rawToken);
    const invitation = await this.prisma.invitation.findUnique({
      where: { tokenHash },
      select: {
        ...INVITATION_SELECT,
        roleId: true,
        invitedById: true,
      },
    });
    if (!invitation) {
      throw new NotFoundError("Invitation not found", "INVITATION_NOT_FOUND");
    }
    return this.acceptLoadedInvitation(actorUserId, actorEmail, invitation);
  }

  async acceptById(
    actorUserId: string,
    actorEmail: string,
    invitationId: string,
  ): Promise<InvitationSummary> {
    const invitation = await this.prisma.invitation.findUnique({
      where: { id: invitationId },
      select: {
        ...INVITATION_SELECT,
        roleId: true,
        invitedById: true,
      },
    });
    if (!invitation) {
      throw new NotFoundError("Invitation not found", "INVITATION_NOT_FOUND");
    }
    return this.acceptLoadedInvitation(actorUserId, actorEmail, invitation);
  }

  private async acceptLoadedInvitation(
    actorUserId: string,
    actorEmail: string,
    invitation: {
      id: string;
      targetType: "WORKSPACE" | "BOARD";
      workspaceId: string | null;
      boardId: string | null;
      email: string;
      roleId: string;
      roleScope: "WORKSPACE" | "BOARD";
      role: { code: string };
      status: "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";
      invitedById: string | null;
      workspace: { name: string } | null;
      board: { title: string; workspaceId: string } | null;
      expiresAt: Date;
      acceptedAt: Date | null;
      revokedAt: Date | null;
    },
  ): Promise<InvitationSummary> {
    const normalizedActorEmail = actorEmail.toLowerCase();
    if (invitation.email.toLowerCase() !== normalizedActorEmail) {
      throw new ForbiddenError(
        "This invitation was issued for a different email address",
        "INVITATION_EMAIL_MISMATCH",
      );
    }

    if (invitation.status === "ACCEPTED") {
      throw new ConflictError("Invitation has already been accepted", "INVITATION_ALREADY_ACCEPTED");
    }
    if (invitation.status === "REVOKED" || invitation.revokedAt !== null) {
      throw new AppError(410, "INVITATION_REVOKED", "Invitation has been revoked");
    }

    const now = new Date();
    if (invitation.status === "EXPIRED" || invitation.expiresAt.getTime() <= now.getTime()) {
      if (invitation.status === "PENDING") {
        await this.prisma.invitation.update({
          where: { id: invitation.id },
          data: { status: "EXPIRED" },
        });
      }
      throw new AppError(410, "INVITATION_EXPIRED", "Invitation has expired");
    }

    // Extra defense-in-depth: never allow accepting an OWNER invitation even if inserted manually.
    if (invitation.roleScope === "WORKSPACE" && invitation.role.code === "OWNER") {
      throw new ForbiddenError("OWNER role cannot be granted via invitation", "CANNOT_ASSIGN_OWNER");
    }

    const accepted = await this.prisma.$transaction(async (tx) => {
      // Atomic conditional transition guarantees exactly-once acceptance under concurrency.
      const claim = await tx.invitation.updateMany({
        where: {
          id: invitation.id,
          status: "PENDING",
          revokedAt: null,
          expiresAt: { gt: now },
        },
        data: {
          status: "ACCEPTED",
          acceptedAt: now,
        },
      });
      if (claim.count === 0) {
        throw new ConflictError(
          "Invitation is no longer valid for acceptance",
          "INVITATION_ALREADY_ACCEPTED",
        );
      }

      let workspaceId: string;
      if (invitation.targetType === "WORKSPACE") {
        if (!invitation.workspaceId) {
          throw new BadRequestError("Malformed workspace invitation", "INVALID_INVITATION");
        }
        workspaceId = invitation.workspaceId;

        const ws = await tx.workspace.findFirst({
          where: { id: workspaceId, deletedAt: null },
          select: { id: true },
        });
        if (!ws) {
          throw new NotFoundError("Workspace not found", "WORKSPACE_NOT_FOUND");
        }

        const membership = await tx.workspaceMembership.upsert({
          where: { workspaceId_userId: { workspaceId, userId: actorUserId } },
          create: {
            workspaceId,
            userId: actorUserId,
            invitedById: invitation.invitedById,
          },
          update: {},
          select: { id: true },
        });

        await tx.workspaceMembershipRole.upsert({
          where: {
            workspaceMembershipId_roleId: {
              workspaceMembershipId: membership.id,
              roleId: invitation.roleId,
            },
          },
          create: {
            workspaceMembershipId: membership.id,
            roleId: invitation.roleId,
            roleScope: "WORKSPACE",
            assignedById: invitation.invitedById,
          },
          update: {},
        });
      } else {
        if (!invitation.boardId) {
          throw new BadRequestError("Malformed board invitation", "INVALID_INVITATION");
        }
        const board = await tx.board.findFirst({
          where: { id: invitation.boardId, deletedAt: null, workspace: { deletedAt: null } },
          select: { id: true, workspaceId: true },
        });
        if (!board) {
          throw new NotFoundError("Board not found", "BOARD_NOT_FOUND");
        }
        workspaceId = board.workspaceId;

        const grant = await tx.boardAccessGrant.upsert({
          where: { boardId_userId: { boardId: board.id, userId: actorUserId } },
          create: {
            boardId: board.id,
            userId: actorUserId,
            grantedById: invitation.invitedById,
          },
          update: {},
          select: { id: true },
        });

        await tx.boardAccessGrantRole.upsert({
          where: {
            boardAccessGrantId_roleId: {
              boardAccessGrantId: grant.id,
              roleId: invitation.roleId,
            },
          },
          create: {
            boardAccessGrantId: grant.id,
            roleId: invitation.roleId,
            roleScope: "BOARD",
            assignedById: invitation.invitedById,
          },
          update: {},
        });
      }

      await this.activityService.record(
        {
          workspaceId,
          boardId: invitation.boardId,
          actorId: actorUserId,
          targetUserId: actorUserId,
          type: "INVITATION_ACCEPTED",
          entityType: "invitation",
          entityId: invitation.id,
          metadata: {
            targetType: invitation.targetType,
            roleCode: invitation.role.code,
          },
        },
        tx,
      );

      if (invitation.invitedById && invitation.invitedById !== actorUserId) {
        const targetLabel =
          invitation.targetType === "WORKSPACE"
            ? `workspace "${invitation.workspace?.name ?? ""}"`
            : `board "${invitation.board?.title ?? ""}"`;
        await this.notificationService.create(
          {
            userId: invitation.invitedById,
            actorId: actorUserId,
            type: "INVITATION_ACCEPTED",
            workspaceId,
            boardId: invitation.boardId,
            invitationId: invitation.id,
            title: "Invitation accepted",
            body: `${normalizedActorEmail} accepted your invitation to ${targetLabel}.`,
            metadata: {
              targetType: invitation.targetType,
              roleCode: invitation.role.code,
            },
          },
          tx,
        );
      }

      const row = await tx.invitation.findUniqueOrThrow({
        where: { id: invitation.id },
        select: INVITATION_SELECT,
      });

      return { row, workspaceId };
    });

    if (invitation.invitedById && invitation.invitedById !== actorUserId) {
      await this.emitNotificationsChanged([invitation.invitedById]);
    }

    await this.revocationNotifier.notify({
      type: "role_assignment_changed",
      scope: invitation.targetType,
      workspaceId: accepted.workspaceId,
      ...(invitation.boardId ? { boardId: invitation.boardId } : {}),
      userId: actorUserId,
      occurredAt: new Date().toISOString(),
    });

    return toInvitationSummary(accepted.row, now);
  }
}
