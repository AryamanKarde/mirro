import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@mirro/database";
import {
  evaluateOwnershipTransfer,
  evaluateWorkspaceMemberRemoval,
  evaluateWorkspaceRoleAssignment,
} from "@mirro/permissions";
import type {
  AddWorkspaceMemberRequest,
  CreateWorkspaceRequest,
  PaginationMeta,
  PaginationQuery,
  TransferOwnershipRequest,
  UpdateWorkspaceMemberRolesRequest,
  UpdateWorkspaceRequest,
  WorkspaceMemberSummary,
  WorkspaceRole,
  WorkspaceSummary,
} from "@mirro/shared";
import { DEFAULT_PAGE, DEFAULT_PAGE_LIMIT, WorkspaceRoleSchema } from "@mirro/shared";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "../lib/errors.js";
import { buildPaginationMeta, toSkipTake } from "../lib/pagination.js";
import type { AccessRevocationNotifier } from "../lib/revocation.js";
import { toPublicUser, toWorkspaceSummary } from "../lib/serializers.js";
import type { ActivityService } from "./activity.service.js";
import type { AuthorizationService } from "./authorization.service.js";
import type { NotificationService, UserNotificationNotifier } from "./notification.service.js";

function generateSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const suffix = randomBytes(4).toString("hex");
  return `${base || "workspace"}-${suffix}`;
}

export interface WorkspaceServiceDeps {
  prisma: PrismaClient;
  authz: AuthorizationService;
  revocationNotifier: AccessRevocationNotifier;
  notificationService?: NotificationService;
  notificationNotifier?: UserNotificationNotifier;
  activityService?: ActivityService;
}

export class WorkspaceService {
  private readonly prisma: PrismaClient;
  private readonly authz: AuthorizationService;
  private readonly revocationNotifier: AccessRevocationNotifier;
  private readonly notificationService: NotificationService | undefined;
  private readonly notificationNotifier: UserNotificationNotifier | undefined;
  private readonly activityService: ActivityService | undefined;

  constructor(deps: WorkspaceServiceDeps) {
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

  private async resolveWorkspaceRoleIds(roleCodes: readonly WorkspaceRole[]) {
    const roles = await this.prisma.role.findMany({
      where: {
        scope: "WORKSPACE",
        code: { in: [...roleCodes] },
      },
      select: { id: true, code: true },
    });

    if (roles.length !== roleCodes.length) {
      throw new BadRequestError("One or more workspace roles are invalid", "INVALID_ROLE");
    }

    return roles;
  }

  async createWorkspace(userId: string, input: CreateWorkspaceRequest): Promise<WorkspaceSummary> {
    const [ownerRole] = await this.resolveWorkspaceRoleIds(["OWNER"]);
    if (!ownerRole) {
      throw new Error("System role WORKSPACE:OWNER is missing. Run database seed.");
    }

    const workspace = await this.prisma.$transaction(async (tx) => {
      const created = await tx.workspace.create({
        data: {
          name: input.name,
          slug: generateSlug(input.name),
          createdById: userId,
        },
        select: {
          id: true,
          name: true,
          slug: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      const membership = await tx.workspaceMembership.create({
        data: {
          workspaceId: created.id,
          userId,
          invitedById: userId,
        },
        select: { id: true },
      });

      await tx.workspaceMembershipRole.create({
        data: {
          workspaceMembershipId: membership.id,
          roleId: ownerRole.id,
          roleScope: "WORKSPACE",
          assignedById: userId,
        },
      });

      await this.activityService?.record(
        {
          workspaceId: created.id,
          actorId: userId,
          type: "WORKSPACE_CREATED",
          entityType: "workspace",
          entityId: created.id,
          metadata: { name: created.name },
        },
        tx,
      );

      return created;
    });

    return toWorkspaceSummary(workspace, ["OWNER"]);
  }

  async listWorkspaces(
    userId: string,
    pagination: PaginationQuery = { page: DEFAULT_PAGE, limit: DEFAULT_PAGE_LIMIT },
  ): Promise<{ workspaces: WorkspaceSummary[]; pagination: PaginationMeta }> {
    const { skip, take } = toSkipTake(pagination);
    const where = {
      userId,
      workspace: { deletedAt: null },
    };

    const [memberships, total] = await Promise.all([
      this.prisma.workspaceMembership.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take,
        select: {
          workspace: {
            select: {
              id: true,
              name: true,
              slug: true,
              createdAt: true,
              updatedAt: true,
            },
          },
          roles: {
            select: {
              role: {
                select: { code: true },
              },
            },
          },
        },
      }),
      this.prisma.workspaceMembership.count({ where }),
    ]);

    return {
      workspaces: memberships.map((membership) => {
        const roleCodes = membership.roles.map((assignment) =>
          WorkspaceRoleSchema.parse(assignment.role.code),
        );
        return toWorkspaceSummary(membership.workspace, roleCodes);
      }),
      pagination: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  }

  async getWorkspace(userId: string, workspaceId: string): Promise<WorkspaceSummary> {
    const { membership } = await this.authz.requireWorkspacePermission(
      userId,
      workspaceId,
      "workspace.read",
    );
    const workspace = await this.authz.requireWorkspaceExists(workspaceId);
    return toWorkspaceSummary(workspace, membership.roleCodes);
  }

  async updateWorkspace(
    userId: string,
    workspaceId: string,
    input: UpdateWorkspaceRequest,
  ): Promise<WorkspaceSummary> {
    const { membership } = await this.authz.requireWorkspacePermission(
      userId,
      workspaceId,
      "workspace.update",
    );

    const updated = await this.prisma.workspace.update({
      where: { id: workspaceId },
      data: { name: input.name },
      select: {
        id: true,
        name: true,
        slug: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    return toWorkspaceSummary(updated, membership.roleCodes);
  }

  async deleteWorkspace(userId: string, workspaceId: string): Promise<void> {
    await this.authz.requireWorkspacePermission(userId, workspaceId, "workspace.delete");

    await this.prisma.workspace.update({
      where: { id: workspaceId },
      data: { deletedAt: new Date() },
    });
  }

  async listMembers(
    userId: string,
    workspaceId: string,
    pagination: PaginationQuery = { page: DEFAULT_PAGE, limit: DEFAULT_PAGE_LIMIT },
  ): Promise<{ members: WorkspaceMemberSummary[]; pagination: PaginationMeta }> {
    await this.authz.requireWorkspacePermission(userId, workspaceId, "workspace.read");
    const { skip, take } = toSkipTake(pagination);

    const [memberships, total] = await Promise.all([
      this.prisma.workspaceMembership.findMany({
        where: { workspaceId },
        orderBy: { createdAt: "asc" },
        skip,
        take,
        select: {
          id: true,
          workspaceId: true,
          createdAt: true,
          updatedAt: true,
          user: {
            select: {
              id: true,
              email: true,
              displayName: true,
              createdAt: true,
              updatedAt: true,
            },
          },
          roles: {
            select: {
              role: {
                select: { code: true },
              },
            },
          },
        },
      }),
      this.prisma.workspaceMembership.count({ where: { workspaceId } }),
    ]);

    return {
      members: memberships.map((membership) => ({
        id: membership.id,
        workspaceId: membership.workspaceId,
        user: toPublicUser(membership.user),
        roleCodes: membership.roles
          .map((assignment) => WorkspaceRoleSchema.parse(assignment.role.code))
          .sort(),
        createdAt: membership.createdAt.toISOString(),
        updatedAt: membership.updatedAt.toISOString(),
      })),
      pagination: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  }

  async addMember(
    actorUserId: string,
    workspaceId: string,
    input: AddWorkspaceMemberRequest,
  ): Promise<WorkspaceMemberSummary> {
    const { membership: actorMembership } = await this.authz.requireWorkspacePermission(
      actorUserId,
      workspaceId,
      "workspace.manage_members",
    );

    const guard = evaluateWorkspaceRoleAssignment({
      actorRoles: actorMembership.roleCodes,
      targetCurrentRoles: [],
      nextRoles: input.roleCodes,
    });
    if (!guard.allowed) {
      throw new ForbiddenError(`Role assignment denied: ${guard.reason}`, guard.reason);
    }

    const targetUser = await this.prisma.user.findUnique({
      where: input.userId ? { id: input.userId } : { email: input.email },
      select: {
        id: true,
        email: true,
        displayName: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!targetUser) {
      throw new NotFoundError("Target user not found", "USER_NOT_FOUND");
    }

    const existing = await this.prisma.workspaceMembership.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: targetUser.id } },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictError(
        "User is already a member of this workspace",
        "MEMBERSHIP_ALREADY_EXISTS",
      );
    }

    const roleRecords = await this.resolveWorkspaceRoleIds(input.roleCodes);

    const created = await this.prisma.$transaction(async (tx) => {
      const membership = await tx.workspaceMembership.create({
        data: {
          workspaceId,
          userId: targetUser.id,
          invitedById: actorUserId,
        },
        select: {
          id: true,
          workspaceId: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      await tx.workspaceMembershipRole.createMany({
        data: roleRecords.map((role) => ({
          workspaceMembershipId: membership.id,
          roleId: role.id,
          roleScope: "WORKSPACE" as const,
          assignedById: actorUserId,
        })),
      });

      await this.activityService?.record(
        {
          workspaceId,
          actorId: actorUserId,
          targetUserId: targetUser.id,
          type: "WORKSPACE_MEMBER_ADDED",
          entityType: "membership",
          entityId: membership.id,
          metadata: { roleCodes: [...input.roleCodes].sort() },
        },
        tx,
      );

      if (targetUser.id !== actorUserId) {
        await this.notificationService?.create(
          {
            userId: targetUser.id,
            actorId: actorUserId,
            type: "ROLE_CHANGED",
            workspaceId,
            title: "Workspace roles assigned",
            body: `You were added to this workspace with role(s): ${[...input.roleCodes].sort().join(", ")}.`,
            metadata: { roleCodes: [...input.roleCodes].sort() },
          },
          tx,
        );
      }

      return membership;
    });

    if (targetUser.id !== actorUserId) {
      await this.emitNotificationsChanged([targetUser.id]);
    }

    await this.revocationNotifier.notify({
      type: "role_assignment_changed",
      scope: "WORKSPACE",
      workspaceId,
      userId: targetUser.id,
      occurredAt: new Date().toISOString(),
    });

    return {
      id: created.id,
      workspaceId: created.workspaceId,
      user: toPublicUser(targetUser),
      roleCodes: [...input.roleCodes].sort(),
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString(),
    };
  }

  async updateMemberRoles(
    actorUserId: string,
    workspaceId: string,
    membershipId: string,
    input: UpdateWorkspaceMemberRolesRequest,
  ): Promise<WorkspaceMemberSummary> {
    const { membership: actorMembership } = await this.authz.requireWorkspacePermission(
      actorUserId,
      workspaceId,
      "workspace.manage_members",
    );

    const target = await this.prisma.workspaceMembership.findFirst({
      where: { id: membershipId, workspaceId },
      select: {
        id: true,
        workspaceId: true,
        userId: true,
        createdAt: true,
        updatedAt: true,
        user: {
          select: {
            id: true,
            email: true,
            displayName: true,
            createdAt: true,
            updatedAt: true,
          },
        },
        roles: {
          select: {
            role: {
              select: { code: true },
            },
          },
        },
      },
    });

    if (!target) {
      throw new NotFoundError("Workspace membership not found", "MEMBERSHIP_NOT_FOUND");
    }

    const currentRoles = target.roles.map((assignment) =>
      WorkspaceRoleSchema.parse(assignment.role.code),
    );

    const guard = evaluateWorkspaceRoleAssignment({
      actorRoles: actorMembership.roleCodes,
      targetCurrentRoles: currentRoles,
      nextRoles: input.roleCodes,
    });
    if (!guard.allowed) {
      throw new ForbiddenError(`Role update denied: ${guard.reason}`, guard.reason);
    }

    const nextRoleRecords = await this.resolveWorkspaceRoleIds(input.roleCodes);

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.workspaceMembershipRole.deleteMany({
        where: { workspaceMembershipId: target.id },
      });
      await tx.workspaceMembershipRole.createMany({
        data: nextRoleRecords.map((role) => ({
          workspaceMembershipId: target.id,
          roleId: role.id,
          roleScope: "WORKSPACE" as const,
          assignedById: actorUserId,
        })),
      });

      await this.activityService?.record(
        {
          workspaceId,
          actorId: actorUserId,
          targetUserId: target.userId,
          type: "WORKSPACE_MEMBER_ROLES_CHANGED",
          entityType: "membership",
          entityId: target.id,
          metadata: {
            previousRoles: [...currentRoles].sort(),
            nextRoles: [...input.roleCodes].sort(),
          },
        },
        tx,
      );

      if (target.userId !== actorUserId) {
        await this.notificationService?.create(
          {
            userId: target.userId,
            actorId: actorUserId,
            type: "ROLE_CHANGED",
            workspaceId,
            title: "Workspace roles updated",
            body: `Your workspace roles are now: ${[...input.roleCodes].sort().join(", ")}.`,
            metadata: {
              previousRoles: [...currentRoles].sort(),
              nextRoles: [...input.roleCodes].sort(),
            },
          },
          tx,
        );
      }

      return tx.workspaceMembership.update({
        where: { id: target.id },
        data: { updatedAt: new Date() },
        select: { updatedAt: true },
      });
    });

    if (target.userId !== actorUserId) {
      await this.emitNotificationsChanged([target.userId]);
    }

    await this.revocationNotifier.notify({
      type: "role_assignment_changed",
      scope: "WORKSPACE",
      workspaceId,
      userId: target.userId,
      occurredAt: new Date().toISOString(),
    });

    return {
      id: target.id,
      workspaceId: target.workspaceId,
      user: toPublicUser(target.user),
      roleCodes: [...input.roleCodes].sort(),
      createdAt: target.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  }

  /**
   * Incrementally assigns one or more roles to an existing workspace membership
   * (union semantics) using the same hierarchy & escalation guards as PATCH.
   */
  async addMemberRoles(
    actorUserId: string,
    workspaceId: string,
    membershipId: string,
    roleCodesToAdd: readonly WorkspaceRole[],
  ): Promise<WorkspaceMemberSummary> {
    await this.authz.requireWorkspacePermission(
      actorUserId,
      workspaceId,
      "workspace.manage_members",
    );

    const target = await this.prisma.workspaceMembership.findFirst({
      where: { id: membershipId, workspaceId },
      select: {
        id: true,
        roles: { select: { role: { select: { code: true } } } },
      },
    });
    if (!target) {
      throw new NotFoundError("Workspace membership not found", "MEMBERSHIP_NOT_FOUND");
    }

    const currentRoles = target.roles.map((r) => WorkspaceRoleSchema.parse(r.role.code));
    const nextRoles = Array.from(new Set([...currentRoles, ...roleCodesToAdd]));
    return this.updateMemberRoles(actorUserId, workspaceId, membershipId, { roleCodes: nextRoles });
  }

  /**
   * Removes a single role from a workspace membership while preventing empty
   * role sets and enforcing privilege-escalation protections.
   */
  async removeMemberRole(
    actorUserId: string,
    workspaceId: string,
    membershipId: string,
    roleCodeToRemove: WorkspaceRole,
  ): Promise<WorkspaceMemberSummary> {
    const { membership: actorMembership } = await this.authz.requireWorkspacePermission(
      actorUserId,
      workspaceId,
      "workspace.manage_members",
    );

    const target = await this.prisma.workspaceMembership.findFirst({
      where: { id: membershipId, workspaceId },
      select: {
        id: true,
        roles: { select: { role: { select: { code: true } } } },
      },
    });
    if (!target) {
      throw new NotFoundError("Workspace membership not found", "MEMBERSHIP_NOT_FOUND");
    }

    const currentRoles = target.roles.map((r) => WorkspaceRoleSchema.parse(r.role.code));
    if (!currentRoles.includes(roleCodeToRemove)) {
      throw new NotFoundError("Role is not assigned to this membership", "ROLE_NOT_ASSIGNED");
    }

    const nextRoles = currentRoles.filter((role) => role !== roleCodeToRemove);
    if (nextRoles.length === 0) {
      // Check hierarchy first so unauthorized callers get 403, not 400.
      const guard = evaluateWorkspaceRoleAssignment({
        actorRoles: actorMembership.roleCodes,
        targetCurrentRoles: currentRoles,
        nextRoles: [],
      });
      if (!guard.allowed) {
        throw new ForbiddenError(`Role removal denied: ${guard.reason}`, guard.reason);
      }
      throw new BadRequestError(
        "Cannot remove the last role from a workspace membership. Remove the member instead.",
        "CANNOT_REMOVE_LAST_ROLE",
      );
    }

    return this.updateMemberRoles(actorUserId, workspaceId, membershipId, { roleCodes: nextRoles });
  }

  async removeMember(
    actorUserId: string,
    workspaceId: string,
    membershipId: string,
  ): Promise<void> {
    const { membership: actorMembership } = await this.authz.requireWorkspacePermission(
      actorUserId,
      workspaceId,
      "workspace.manage_members",
    );

    const target = await this.prisma.workspaceMembership.findFirst({
      where: { id: membershipId, workspaceId },
      select: {
        id: true,
        userId: true,
        roles: {
          select: {
            role: {
              select: { code: true },
            },
          },
        },
      },
    });

    if (!target) {
      throw new NotFoundError("Workspace membership not found", "MEMBERSHIP_NOT_FOUND");
    }

    const currentRoles = target.roles.map((assignment) =>
      WorkspaceRoleSchema.parse(assignment.role.code),
    );

    const guard = evaluateWorkspaceMemberRemoval({
      actorRoles: actorMembership.roleCodes,
      targetCurrentRoles: currentRoles,
    });
    if (!guard.allowed) {
      throw new ForbiddenError(`Member removal denied: ${guard.reason}`, guard.reason);
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.workspaceMembership.delete({
        where: { id: target.id },
      });

      await this.activityService?.record(
        {
          workspaceId,
          actorId: actorUserId,
          targetUserId: target.userId,
          type: "WORKSPACE_MEMBER_REMOVED",
          entityType: "membership",
          entityId: target.id,
          metadata: { previousRoles: [...currentRoles].sort() },
        },
        tx,
      );

      if (target.userId !== actorUserId) {
        await this.notificationService?.create(
          {
            userId: target.userId,
            actorId: actorUserId,
            type: "ROLE_CHANGED",
            workspaceId,
            title: "Removed from workspace",
            body: "Your membership in this workspace has been removed.",
            metadata: { removed: true },
          },
          tx,
        );
      }
    });

    if (target.userId !== actorUserId) {
      await this.emitNotificationsChanged([target.userId]);
    }

    await this.revocationNotifier.notify({
      type: "workspace_membership_removed",
      workspaceId,
      userId: target.userId,
      occurredAt: new Date().toISOString(),
    });
  }

  /**
   * Controlled atomic ownership transfer.
   * Only the current OWNER can transfer ownership to another existing workspace
   * member; the previous owner is demoted to ADMIN.
   */
  async transferOwnership(
    actorUserId: string,
    workspaceId: string,
    input: TransferOwnershipRequest,
  ): Promise<{ previousOwnerUserId: string; newOwnerUserId: string }> {
    await this.authz.requireWorkspaceExists(workspaceId);
    const actorMembership = await this.authz.loadWorkspaceMembership(actorUserId, workspaceId);
    if (!actorMembership) {
      throw new ForbiddenError("Not a member of this workspace", "NO_WORKSPACE_MEMBERSHIP");
    }

    const targetMembership = await this.prisma.workspaceMembership.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: input.targetUserId } },
      select: { id: true, userId: true },
    });

    const guard = evaluateOwnershipTransfer({
      actorUserId,
      actorRoles: actorMembership.roleCodes,
      targetUserId: input.targetUserId,
      targetIsWorkspaceMember: targetMembership !== null,
    });

    if (!guard.allowed || !targetMembership) {
      throw new ForbiddenError(`Ownership transfer denied: ${guard.reason}`, guard.reason);
    }

    const roleRecords = await this.resolveWorkspaceRoleIds(["OWNER", "ADMIN"]);
    const ownerRole = roleRecords.find((r) => r.code === "OWNER");
    const adminRole = roleRecords.find((r) => r.code === "ADMIN");
    if (!ownerRole || !adminRole) {
      throw new Error("System roles OWNER/ADMIN missing. Run database seed.");
    }

    await this.prisma.$transaction(async (tx) => {
      // Remove OWNER from previous owner and ensure ADMIN remains.
      await tx.workspaceMembershipRole.deleteMany({
        where: {
          workspaceMembershipId: actorMembership.id,
          roleId: ownerRole.id,
        },
      });
      await tx.workspaceMembershipRole.upsert({
        where: {
          workspaceMembershipId_roleId: {
            workspaceMembershipId: actorMembership.id,
            roleId: adminRole.id,
          },
        },
        create: {
          workspaceMembershipId: actorMembership.id,
          roleId: adminRole.id,
          roleScope: "WORKSPACE",
          assignedById: actorUserId,
        },
        update: {},
      });

      // Replace target's roles with OWNER (single clear owner role).
      await tx.workspaceMembershipRole.deleteMany({
        where: { workspaceMembershipId: targetMembership.id },
      });
      await tx.workspaceMembershipRole.create({
        data: {
          workspaceMembershipId: targetMembership.id,
          roleId: ownerRole.id,
          roleScope: "WORKSPACE",
          assignedById: actorUserId,
        },
      });

      await this.activityService?.record(
        {
          workspaceId,
          actorId: actorUserId,
          targetUserId: input.targetUserId,
          type: "WORKSPACE_OWNERSHIP_TRANSFERRED",
          entityType: "workspace",
          entityId: workspaceId,
          metadata: {
            previousOwnerUserId: actorUserId,
            newOwnerUserId: input.targetUserId,
          },
        },
        tx,
      );

      await this.notificationService?.create(
        {
          userId: input.targetUserId,
          actorId: actorUserId,
          type: "ROLE_CHANGED",
          workspaceId,
          title: "Workspace ownership transferred to you",
          body: "You are now the OWNER of this workspace.",
          metadata: { nextRoles: ["OWNER"] },
        },
        tx,
      );
    });

    await this.emitNotificationsChanged([input.targetUserId]);

    const occurredAt = new Date().toISOString();
    await Promise.all([
      this.revocationNotifier.notify({
        type: "role_assignment_changed",
        scope: "WORKSPACE",
        workspaceId,
        userId: actorUserId,
        occurredAt,
      }),
      this.revocationNotifier.notify({
        type: "role_assignment_changed",
        scope: "WORKSPACE",
        workspaceId,
        userId: input.targetUserId,
        occurredAt,
      }),
    ]);

    return {
      previousOwnerUserId: actorUserId,
      newOwnerUserId: input.targetUserId,
    };
  }
}
