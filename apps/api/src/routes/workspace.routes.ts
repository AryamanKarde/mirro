import {
  ActivityListQuerySchema,
  AddWorkspaceMemberRequestSchema,
  AddWorkspaceMemberRolesRequestSchema,
  BoardListQuerySchema,
  CreateBoardMetadataRequestSchema,
  CreateWorkspaceInvitationRequestSchema,
  CreateWorkspaceRequestSchema,
  PaginationQuerySchema,
  TransferOwnershipRequestSchema,
  UpdateWorkspaceMemberRolesRequestSchema,
  UpdateWorkspaceRequestSchema,
  WorkspaceRoleSchema,
  type ActivityListQuery,
  type BoardListQuery,
  type PaginationQuery,
} from "@mirro/shared";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { getAuthenticatedContext } from "../middleware/auth.js";
import { getValidatedQuery, validateRequest } from "../middleware/validate.js";
import type { ActivityService } from "../services/activity.service.js";
import type { BoardService } from "../services/board.service.js";
import type { InvitationService } from "../services/invitation.service.js";
import type { WorkspaceService } from "../services/workspace.service.js";

const WorkspaceParamsSchema = z.object({
  workspaceId: z.string().min(1),
});

const MembershipParamsSchema = z.object({
  workspaceId: z.string().min(1),
  membershipId: z.string().min(1),
});

const MembershipRoleParamsSchema = z.object({
  workspaceId: z.string().min(1),
  membershipId: z.string().min(1),
  roleCode: WorkspaceRoleSchema,
});

const WorkspaceInvitationParamsSchema = z.object({
  workspaceId: z.string().min(1),
  invitationId: z.string().min(1),
});

export interface WorkspaceRouterDeps {
  workspaceService: WorkspaceService;
  boardService: BoardService;
  invitationService: InvitationService;
  activityService: ActivityService;
  requireAuth: RequestHandler;
}

export function createWorkspaceRouter(deps: WorkspaceRouterDeps): Router {
  const router = Router();
  const { workspaceService, boardService, invitationService, activityService, requireAuth } = deps;

  router.use(requireAuth);

  router.post(
    "/",
    validateRequest({ body: CreateWorkspaceRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const workspace = await workspaceService.createWorkspace(auth.user.id, req.body);
        res.status(201).json({ workspace });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/",
    validateRequest({ query: PaginationQuerySchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const query = getValidatedQuery<PaginationQuery>(req);
        const result = await workspaceService.listWorkspaces(auth.user.id, query);
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/:workspaceId",
    validateRequest({ params: WorkspaceParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const workspace = await workspaceService.getWorkspace(
          auth.user.id,
          String(req.params.workspaceId),
        );
        res.status(200).json({ workspace });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    "/:workspaceId",
    validateRequest({ params: WorkspaceParamsSchema, body: UpdateWorkspaceRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const workspace = await workspaceService.updateWorkspace(
          auth.user.id,
          String(req.params.workspaceId),
          req.body,
        );
        res.status(200).json({ workspace });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    "/:workspaceId",
    validateRequest({ params: WorkspaceParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        await workspaceService.deleteWorkspace(auth.user.id, String(req.params.workspaceId));
        res.status(204).send();
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:workspaceId/transfer-ownership",
    validateRequest({ params: WorkspaceParamsSchema, body: TransferOwnershipRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const result = await workspaceService.transferOwnership(
          auth.user.id,
          String(req.params.workspaceId),
          req.body,
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/:workspaceId/members",
    validateRequest({ params: WorkspaceParamsSchema, query: PaginationQuerySchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const query = getValidatedQuery<PaginationQuery>(req);
        const result = await workspaceService.listMembers(
          auth.user.id,
          String(req.params.workspaceId),
          query,
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:workspaceId/members",
    validateRequest({ params: WorkspaceParamsSchema, body: AddWorkspaceMemberRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const member = await workspaceService.addMember(
          auth.user.id,
          String(req.params.workspaceId),
          req.body,
        );
        res.status(201).json({ member });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    "/:workspaceId/members/:membershipId/roles",
    validateRequest({
      params: MembershipParamsSchema,
      body: UpdateWorkspaceMemberRolesRequestSchema,
    }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const member = await workspaceService.updateMemberRoles(
          auth.user.id,
          String(req.params.workspaceId),
          String(req.params.membershipId),
          req.body,
        );
        res.status(200).json({ member });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:workspaceId/members/:membershipId/roles",
    validateRequest({
      params: MembershipParamsSchema,
      body: AddWorkspaceMemberRolesRequestSchema,
    }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const member = await workspaceService.addMemberRoles(
          auth.user.id,
          String(req.params.workspaceId),
          String(req.params.membershipId),
          req.body.roleCodes,
        );
        res.status(200).json({ member });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    "/:workspaceId/members/:membershipId/roles/:roleCode",
    validateRequest({ params: MembershipRoleParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const roleCode = WorkspaceRoleSchema.parse(req.params.roleCode);
        const member = await workspaceService.removeMemberRole(
          auth.user.id,
          String(req.params.workspaceId),
          String(req.params.membershipId),
          roleCode,
        );
        res.status(200).json({ member });
      } catch (error) {
        next(error);
      }
    },
  );

  // ---- Workspace invitations ----

  router.get(
    "/:workspaceId/invitations",
    validateRequest({ params: WorkspaceParamsSchema, query: PaginationQuerySchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const query = getValidatedQuery<PaginationQuery>(req);
        const result = await invitationService.listWorkspaceInvitations(
          auth.user.id,
          String(req.params.workspaceId),
          query,
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:workspaceId/invitations",
    validateRequest({
      params: WorkspaceParamsSchema,
      body: CreateWorkspaceInvitationRequestSchema,
    }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const created = await invitationService.createWorkspaceInvitation(
          auth.user.id,
          String(req.params.workspaceId),
          req.body,
        );
        res.setHeader("Cache-Control", "no-store");
        res.status(201).json(created);
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    "/:workspaceId/invitations/:invitationId",
    validateRequest({ params: WorkspaceInvitationParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        await invitationService.revokeWorkspaceInvitation(
          auth.user.id,
          String(req.params.workspaceId),
          String(req.params.invitationId),
        );
        res.status(204).send();
      } catch (error) {
        next(error);
      }
    },
  );

  // ---- Workspace activity history ----

  router.get(
    "/:workspaceId/activity",
    validateRequest({ params: WorkspaceParamsSchema, query: ActivityListQuerySchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const query = getValidatedQuery<ActivityListQuery>(req);
        const result = await activityService.listWorkspaceActivity(
          auth.user.id,
          String(req.params.workspaceId),
          query,
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    "/:workspaceId/members/:membershipId",
    validateRequest({ params: MembershipParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        await workspaceService.removeMember(
          auth.user.id,
          String(req.params.workspaceId),
          String(req.params.membershipId),
        );
        res.status(204).send();
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:workspaceId/boards",
    validateRequest({ params: WorkspaceParamsSchema, body: CreateBoardMetadataRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const board = await boardService.createBoard(
          auth.user.id,
          String(req.params.workspaceId),
          req.body,
        );
        res.status(201).json({ board });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/:workspaceId/boards",
    validateRequest({ params: WorkspaceParamsSchema, query: BoardListQuerySchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const query = getValidatedQuery<BoardListQuery>(req);
        const result = await boardService.listWorkspaceBoards(
          auth.user.id,
          String(req.params.workspaceId),
          query,
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
