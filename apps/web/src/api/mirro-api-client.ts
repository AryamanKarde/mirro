import type {
  ActivityEventSummary,
  ActivityListQuery,
  AiJobListQuery,
  AiJobSummary,
  ApplyAiJobRequestInput,
  ApplyAiJobResponse,
  ApplyTemplateRequest,
  UndoAiJobRequestInput,
  UndoAiJobResponse,
  AuthResponse,
  BoardCollaboratorSummary,
  BoardDocumentResponse,
  BoardEffectiveAccess,
  BoardGrantSummary,
  BoardListQuery,
  BoardRole,
  BoardSummary,
  BoardTemplateId,
  BoardTemplateSummary,
  BoardVersionSummary,
  CommentListQuery,
  CommentSummary,
  CreateAiJobRequestInput,
  CreateCommentRequest,
  CreateWsTicketResponse,
  CreatedInvitationResponse,
  CreatedShareLinkResponse,
  InvitationSummary,
  NotificationListQuery,
  NotificationSummary,
  PaginationMeta,
  ResolvedShareLinkResponse,
  SaveBoardDocumentRequest,
  SaveBoardDocumentResponse,
  ShareLinkSummary,
  UpdateCommentRequest,
  WorkspaceMemberSummary,
  WorkspaceRole,
  WorkspaceSummary,
} from "@mirro/shared";

const DEFAULT_API_URL = "http://localhost:4000";
const ACCESS_TOKEN_STORAGE_KEY = "mirro:access-token";

export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly isNetworkError = false,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

export interface TokenStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface MirroApiClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  tokenStorage?: TokenStorage | null;
}

function getDefaultBaseUrl(): string {
  const envUrl =
    typeof import.meta !== "undefined" && import.meta.env
      ? (import.meta.env.VITE_API_URL as string | undefined)
      : undefined;
  return (envUrl?.trim() || DEFAULT_API_URL).replace(/\/+$/, "");
}

function getDefaultTokenStorage(): TokenStorage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function buildQueryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") {
      search.set(key, String(value));
    }
  }
  const encoded = search.toString();
  return encoded ? `?${encoded}` : "";
}

/**
 * Typed REST API client for Mirro's server-backed auth, workspace, board,
 * and document endpoints. Supports Bearer access token injection and
 * automatic refresh retry via the HttpOnly refresh cookie on 401.
 */
export class MirroApiClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly tokenStorage: TokenStorage | null;
  private accessToken: string | null = null;
  private refreshPromise: Promise<boolean> | null = null;
  private guestShareTokens = new Map<string, string>();
  private authListeners = new Set<() => void>();

  constructor(options?: MirroApiClientOptions) {
    this.baseUrl = (options?.baseUrl ?? getDefaultBaseUrl()).replace(/\/+$/, "");
    this.fetchImpl = options?.fetchImpl ?? ((...args) => fetch(...args));
    this.tokenStorage =
      options && "tokenStorage" in options ? (options.tokenStorage ?? null) : getDefaultTokenStorage();
    if (this.tokenStorage) {
      try {
        this.accessToken = this.tokenStorage.getItem(ACCESS_TOKEN_STORAGE_KEY);
      } catch {
        this.accessToken = null;
      }
    }
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  setAccessToken(token: string | null): void {
    const changed = this.accessToken !== token;
    this.accessToken = token;
    if (this.tokenStorage) {
      try {
        if (token) {
          this.tokenStorage.setItem(ACCESS_TOKEN_STORAGE_KEY, token);
        } else {
          this.tokenStorage.removeItem(ACCESS_TOKEN_STORAGE_KEY);
        }
      } catch {
        // Ignore storage errors; token stays in memory.
      }
    }
    if (changed) {
      for (const listener of this.authListeners) {
        listener();
      }
    }
  }

  subscribeAuth(listener: () => void): () => void {
    this.authListeners.add(listener);
    return () => {
      this.authListeners.delete(listener);
    };
  }

  hasAuth(): boolean {
    return Boolean(this.accessToken);
  }

  /**
   * Stores a short-lived, board-scoped anonymous share-link JWT without
   * overwriting an authenticated user's session token in storage.
   */
  setShareToken(boardId: string, token: string | null): void {
    if (token) {
      this.guestShareTokens.set(boardId, token);
    } else {
      this.guestShareTokens.delete(boardId);
    }
  }

  getShareToken(boardId: string): string | null {
    return this.guestShareTokens.get(boardId) ?? null;
  }

  hasShareTokenForBoard(boardId: string): boolean {
    return this.guestShareTokens.has(boardId);
  }

  private resolveGuestTokenForPath(path: string): string | null {
    const match = /^\/api\/boards\/([^/?]+)/.exec(path);
    if (!match?.[1]) {
      return null;
    }
    const boardId = decodeURIComponent(match[1]);
    return this.guestShareTokens.get(boardId) ?? null;
  }

  private async attemptRefresh(): Promise<boolean> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }
    this.refreshPromise = (async () => {
      try {
        const res = await this.fetchImpl(`${this.baseUrl}/api/auth/refresh`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
        });
        if (!res.ok) {
          this.setAccessToken(null);
          return false;
        }
        const data = (await res.json()) as { accessToken?: string };
        if (typeof data.accessToken === "string" && data.accessToken.length > 0) {
          this.setAccessToken(data.accessToken);
          return true;
        }
        return false;
      } catch {
        return false;
      } finally {
        this.refreshPromise = null;
      }
    })();
    return this.refreshPromise;
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
    allowRefresh = true,
  ): Promise<T> {
    const headers = new Headers(init.headers);
    if (init.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    const guestToken = this.resolveGuestTokenForPath(path);
    const usingGuestToken = Boolean(guestToken);
    if (!headers.has("Authorization")) {
      const tokenToUse = guestToken ?? this.accessToken;
      if (tokenToUse) {
        headers.set("Authorization", `Bearer ${tokenToUse}`);
      }
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...init,
        headers,
        credentials: "include",
      });
    } catch (error) {
      throw new ApiClientError(
        0,
        "NETWORK_ERROR",
        error instanceof Error ? error.message : "Network request failed. Check your connection.",
        true,
      );
    }

    if (response.status === 401 && allowRefresh && !usingGuestToken && !path.startsWith("/api/auth/")) {
      const refreshed = await this.attemptRefresh();
      if (refreshed) {
        return this.request<T>(path, init, false);
      }
    }

    if (response.status === 204) {
      return undefined as T;
    }

    let body: unknown;
    try {
      const text = await response.text();
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }

    if (!response.ok) {
      const errObj =
        body && typeof body === "object" && "error" in body
          ? (body as { error?: { code?: string; message?: string; details?: unknown } }).error
          : undefined;
      throw new ApiClientError(
        response.status,
        errObj?.code ?? `HTTP_${response.status}`,
        errObj?.message ?? `Request failed with status ${response.status}`,
        false,
        errObj?.details,
      );
    }

    return body as T;
  }

  // ---- Auth ----

  async register(input: { email: string; password: string; displayName: string }): Promise<AuthResponse> {
    const res = await this.request<AuthResponse>(
      "/api/auth/register",
      { method: "POST", body: JSON.stringify(input) },
      false,
    );
    this.setAccessToken(res.accessToken);
    return res;
  }

  async login(input: { email: string; password: string }): Promise<AuthResponse> {
    const res = await this.request<AuthResponse>(
      "/api/auth/login",
      { method: "POST", body: JSON.stringify(input) },
      false,
    );
    this.setAccessToken(res.accessToken);
    return res;
  }

  async logout(): Promise<void> {
    try {
      await this.request<void>("/api/auth/logout", { method: "POST" }, false);
    } finally {
      this.setAccessToken(null);
    }
  }

  async getMe(): Promise<{ user: AuthResponse["user"] }> {
    return this.request<{ user: AuthResponse["user"] }>("/api/auth/me");
  }

  // ---- Workspaces ----

  async listWorkspaces(page = 1, limit = 50): Promise<{
    workspaces: WorkspaceSummary[];
    pagination: PaginationMeta;
  }> {
    return this.request(`/api/workspaces${buildQueryString({ page, limit })}`);
  }

  async createWorkspace(name: string): Promise<{ workspace: WorkspaceSummary }> {
    return this.request("/api/workspaces", {
      method: "POST",
      body: JSON.stringify({ name }),
    });
  }

  async updateWorkspace(
    workspaceId: string,
    name: string,
  ): Promise<{ workspace: WorkspaceSummary }> {
    return this.request(`/api/workspaces/${encodeURIComponent(workspaceId)}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    });
  }

  // ---- Templates ----

  async listTemplates(): Promise<{ templates: BoardTemplateSummary[] }> {
    return this.request("/api/templates");
  }

  // ---- Boards ----

  async listBoards(query?: Partial<BoardListQuery>): Promise<{
    boards: BoardSummary[];
    pagination: PaginationMeta;
  }> {
    const qs = buildQueryString({
      page: query?.page,
      limit: query?.limit,
      archived: query?.archived,
      workspaceId: query?.workspaceId,
      search: query?.search,
      favorite: query?.favorite,
      recent: query?.recent,
      sort: query?.sort,
    });
    return this.request(`/api/boards${qs}`);
  }

  async createBoard(
    workspaceId: string,
    input: {
      title: string;
      description?: string | null;
      accessMode?: "INHERIT" | "RESTRICTED";
      templateId?: BoardTemplateId;
    },
  ): Promise<{ board: BoardSummary }> {
    return this.request(`/api/workspaces/${encodeURIComponent(workspaceId)}/boards`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async applyTemplate(
    boardId: string,
    input: ApplyTemplateRequest,
  ): Promise<{ boardId: string; version: number; objectCount: number }> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/template`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async moveBoard(
    boardId: string,
    targetWorkspaceId: string,
  ): Promise<{ board: BoardSummary }> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/move`, {
      method: "POST",
      body: JSON.stringify({ targetWorkspaceId }),
    });
  }

  async recordBoardVisit(boardId: string): Promise<{ lastOpenedAt: string }> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/visit`, {
      method: "POST",
    });
  }

  async favoriteBoard(boardId: string): Promise<{ boardId: string; isFavorite: boolean }> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/favorite`, {
      method: "PUT",
    });
  }

  async unfavoriteBoard(boardId: string): Promise<{ boardId: string; isFavorite: boolean }> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/favorite`, {
      method: "DELETE",
    });
  }

  // ---- Board versions (history snapshots) ----

  async listBoardVersions(
    boardId: string,
    page = 1,
    limit = 30,
  ): Promise<{ versions: BoardVersionSummary[]; pagination: PaginationMeta }> {
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/versions${buildQueryString({ page, limit })}`,
    );
  }

  async createBoardVersion(
    boardId: string,
    label?: string,
  ): Promise<{ version: BoardVersionSummary }> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/versions`, {
      method: "POST",
      body: JSON.stringify(label ? { label } : {}),
    });
  }

  async restoreBoardVersion(
    boardId: string,
    versionId: string,
  ): Promise<{ version: BoardVersionSummary; documentVersion: number }> {
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/versions/${encodeURIComponent(versionId)}/restore`,
      { method: "POST" },
    );
  }

  async duplicateBoard(boardId: string, title?: string): Promise<{ board: BoardSummary }> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/duplicate`, {
      method: "POST",
      body: JSON.stringify(title ? { title } : {}),
    });
  }

  async archiveBoard(boardId: string): Promise<{ board: BoardSummary }> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/archive`, {
      method: "POST",
    });
  }

  async restoreBoard(boardId: string): Promise<{ board: BoardSummary }> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/restore`, {
      method: "POST",
    });
  }

  async deleteBoard(boardId: string): Promise<void> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}`, {
      method: "DELETE",
    });
  }

  async getBoardAccess(boardId: string): Promise<{ access: BoardEffectiveAccess }> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/access`);
  }

  async updateBoardAccessMode(
    boardId: string,
    accessMode: "INHERIT" | "RESTRICTED",
  ): Promise<{ board: BoardSummary }> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/access`, {
      method: "PATCH",
      body: JSON.stringify({ accessMode }),
    });
  }

  async listBoardCollaborators(
    boardId: string,
  ): Promise<{ collaborators: BoardCollaboratorSummary[] }> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/collaborators`);
  }

  // ---- Workspace & board role management ----

  async listWorkspaceMembers(
    workspaceId: string,
    page = 1,
    limit = 50,
  ): Promise<{ members: WorkspaceMemberSummary[]; pagination: PaginationMeta }> {
    return this.request(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members${buildQueryString({ page, limit })}`,
    );
  }

  async addWorkspaceMember(
    workspaceId: string,
    input: { userId?: string; email?: string; roleCodes: WorkspaceRole[] },
  ): Promise<{ member: WorkspaceMemberSummary }> {
    return this.request(`/api/workspaces/${encodeURIComponent(workspaceId)}/members`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async updateWorkspaceMemberRoles(
    workspaceId: string,
    membershipId: string,
    roleCodes: WorkspaceRole[],
  ): Promise<{ member: WorkspaceMemberSummary }> {
    return this.request(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(membershipId)}/roles`,
      { method: "PATCH", body: JSON.stringify({ roleCodes }) },
    );
  }

  async removeWorkspaceMember(workspaceId: string, membershipId: string): Promise<void> {
    return this.request(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(membershipId)}`,
      { method: "DELETE" },
    );
  }

  async addWorkspaceMemberRoles(
    workspaceId: string,
    membershipId: string,
    roleCodes: WorkspaceRole[],
  ): Promise<{ member: WorkspaceMemberSummary }> {
    return this.request(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(membershipId)}/roles`,
      { method: "POST", body: JSON.stringify({ roleCodes }) },
    );
  }

  async removeWorkspaceMemberRole(
    workspaceId: string,
    membershipId: string,
    roleCode: WorkspaceRole,
  ): Promise<{ member: WorkspaceMemberSummary }> {
    return this.request(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(membershipId)}/roles/${encodeURIComponent(roleCode)}`,
      { method: "DELETE" },
    );
  }

  async listBoardGrants(
    boardId: string,
    page = 1,
    limit = 50,
  ): Promise<{ grants: BoardGrantSummary[]; pagination: PaginationMeta }> {
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/grants${buildQueryString({ page, limit })}`,
    );
  }

  async updateBoardGrantRoles(
    boardId: string,
    grantId: string,
    roleCodes: BoardRole[],
  ): Promise<{ grant: BoardGrantSummary }> {
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/grants/${encodeURIComponent(grantId)}/roles`,
      { method: "PATCH", body: JSON.stringify({ roleCodes }) },
    );
  }

  async createBoardGrant(
    boardId: string,
    input: { userId?: string; email?: string; roleCodes: BoardRole[] },
  ): Promise<{ grant: BoardGrantSummary }> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/grants`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async addBoardGrantRoles(
    boardId: string,
    grantId: string,
    roleCodes: BoardRole[],
  ): Promise<{ grant: BoardGrantSummary }> {
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/grants/${encodeURIComponent(grantId)}/roles`,
      { method: "POST", body: JSON.stringify({ roleCodes }) },
    );
  }

  async removeBoardGrantRole(
    boardId: string,
    grantId: string,
    roleCode: BoardRole,
  ): Promise<{ grant: BoardGrantSummary }> {
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/grants/${encodeURIComponent(grantId)}/roles/${encodeURIComponent(roleCode)}`,
      { method: "DELETE" },
    );
  }

  async revokeBoardGrant(boardId: string, grantId: string): Promise<void> {
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/grants/${encodeURIComponent(grantId)}`,
      { method: "DELETE" },
    );
  }

  // ---- Invitations & share links ----

  async listWorkspaceInvitations(
    workspaceId: string,
    page = 1,
    limit = 50,
  ): Promise<{ invitations: InvitationSummary[]; pagination: PaginationMeta }> {
    return this.request(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/invitations${buildQueryString({ page, limit })}`,
    );
  }

  async createWorkspaceInvitation(
    workspaceId: string,
    input: { email: string; roleCode: WorkspaceRole; expiresInHours?: number },
  ): Promise<CreatedInvitationResponse> {
    return this.request(`/api/workspaces/${encodeURIComponent(workspaceId)}/invitations`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async revokeWorkspaceInvitation(workspaceId: string, invitationId: string): Promise<void> {
    return this.request(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/invitations/${encodeURIComponent(invitationId)}`,
      { method: "DELETE" },
    );
  }

  async listBoardInvitations(
    boardId: string,
    page = 1,
    limit = 50,
  ): Promise<{ invitations: InvitationSummary[]; pagination: PaginationMeta }> {
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/invitations${buildQueryString({ page, limit })}`,
    );
  }

  async createBoardInvitation(
    boardId: string,
    input: { email: string; roleCode: BoardRole; expiresInHours?: number },
  ): Promise<CreatedInvitationResponse> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/invitations`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async revokeBoardInvitation(boardId: string, invitationId: string): Promise<void> {
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/invitations/${encodeURIComponent(invitationId)}`,
      { method: "DELETE" },
    );
  }

  async listMyInvitations(): Promise<{
    invitations: InvitationSummary[];
    pagination: PaginationMeta;
  }> {
    return this.request("/api/invitations/me");
  }

  async acceptInvitationById(invitationId: string): Promise<{ invitation: InvitationSummary }> {
    return this.request(`/api/invitations/${encodeURIComponent(invitationId)}/accept`, {
      method: "POST",
    });
  }

  async acceptInvitationByToken(token: string): Promise<{ invitation: InvitationSummary }> {
    return this.request("/api/invitations/accept", {
      method: "POST",
      body: JSON.stringify({ token }),
    });
  }

  async listShareLinks(boardId: string): Promise<{
    shareLinks: ShareLinkSummary[];
    pagination: PaginationMeta;
  }> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/share-links`);
  }

  async createShareLink(
    boardId: string,
    input: { roleCode?: BoardRole; readOnly?: boolean; expiresAt?: string | null; maxUses?: number | null },
  ): Promise<CreatedShareLinkResponse> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/share-links`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async revokeShareLink(boardId: string, shareLinkId: string): Promise<void> {
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/share-links/${encodeURIComponent(shareLinkId)}`,
      { method: "DELETE" },
    );
  }

  async resolveShareLink(token: string): Promise<ResolvedShareLinkResponse> {
    return this.request(
      "/api/share-links/resolve",
      { method: "POST", body: JSON.stringify({ token }) },
      false,
    );
  }

  // ---- Comments ----

  async listComments(
    boardId: string,
    query?: Partial<CommentListQuery>,
  ): Promise<{ comments: CommentSummary[]; pagination: PaginationMeta }> {
    const qs = buildQueryString({
      page: query?.page,
      limit: query?.limit,
      resolved: query?.resolved,
      objectId: query?.objectId,
    });
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/comments${qs}`);
  }

  async createComment(
    boardId: string,
    input: CreateCommentRequest,
  ): Promise<{ comment: CommentSummary }> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/comments`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async updateComment(
    boardId: string,
    commentId: string,
    input: UpdateCommentRequest,
  ): Promise<{ comment: CommentSummary }> {
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/comments/${encodeURIComponent(commentId)}`,
      { method: "PATCH", body: JSON.stringify(input) },
    );
  }

  async deleteComment(boardId: string, commentId: string): Promise<void> {
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/comments/${encodeURIComponent(commentId)}`,
      { method: "DELETE" },
    );
  }

  async resolveComment(boardId: string, commentId: string): Promise<{ comment: CommentSummary }> {
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/comments/${encodeURIComponent(commentId)}/resolve`,
      { method: "POST" },
    );
  }

  async reopenComment(boardId: string, commentId: string): Promise<{ comment: CommentSummary }> {
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/comments/${encodeURIComponent(commentId)}/reopen`,
      { method: "POST" },
    );
  }

  // ---- Notifications & Activity ----

  async listNotifications(
    query?: Partial<NotificationListQuery>,
  ): Promise<{
    notifications: NotificationSummary[];
    unreadCount: number;
    pagination: PaginationMeta;
  }> {
    const qs = buildQueryString({
      page: query?.page,
      limit: query?.limit,
      unreadOnly: query?.unreadOnly,
    });
    return this.request(`/api/notifications${qs}`);
  }

  async markNotificationRead(notificationId: string): Promise<{ notification: NotificationSummary }> {
    return this.request(`/api/notifications/${encodeURIComponent(notificationId)}/read`, {
      method: "POST",
    });
  }

  async markAllNotificationsRead(): Promise<{ markedCount: number }> {
    return this.request("/api/notifications/read-all", { method: "POST" });
  }

  async listWorkspaceActivity(
    workspaceId: string,
    query?: Partial<ActivityListQuery>,
  ): Promise<{ events: ActivityEventSummary[]; pagination: PaginationMeta }> {
    const qs = buildQueryString({
      page: query?.page,
      limit: query?.limit,
      type: query?.type,
    });
    return this.request(`/api/workspaces/${encodeURIComponent(workspaceId)}/activity${qs}`);
  }

  async listBoardActivity(
    boardId: string,
    query?: Partial<ActivityListQuery>,
  ): Promise<{ events: ActivityEventSummary[]; pagination: PaginationMeta }> {
    const qs = buildQueryString({
      page: query?.page,
      limit: query?.limit,
      type: query?.type,
    });
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/activity${qs}`);
  }

  // ---- Board documents ----

  async getBoardDocument(boardId: string): Promise<BoardDocumentResponse> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/document`);
  }

  async createWsTicket(boardId: string): Promise<CreateWsTicketResponse> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/ws-ticket`, {
      method: "POST",
    });
  }

  async saveBoardDocument(
    boardId: string,
    payload: SaveBoardDocumentRequest,
  ): Promise<SaveBoardDocumentResponse> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/document`, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  }

  // ---- AI jobs ----

  async listAiJobs(
    boardId: string,
    query?: Partial<AiJobListQuery>,
  ): Promise<{ jobs: AiJobSummary[]; pagination: PaginationMeta }> {
    const qs = buildQueryString({
      page: query?.page,
      limit: query?.limit,
      status: query?.status,
      type: query?.type,
    });
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/ai/jobs${qs}`);
  }

  async createAiJob(
    boardId: string,
    input: CreateAiJobRequestInput,
    idempotencyKey?: string,
  ): Promise<{ job: AiJobSummary; replayed: boolean }> {
    const headers: Record<string, string> = {};
    if (idempotencyKey) {
      headers["Idempotency-Key"] = idempotencyKey;
    }
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/ai/jobs`, {
      method: "POST",
      headers,
      body: JSON.stringify(input),
    });
  }

  async getAiJob(boardId: string, jobId: string): Promise<{ job: AiJobSummary }> {
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/ai/jobs/${encodeURIComponent(jobId)}`,
    );
  }

  async cancelAiJob(boardId: string, jobId: string): Promise<{ job: AiJobSummary }> {
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/ai/jobs/${encodeURIComponent(jobId)}/cancel`,
      { method: "POST" },
    );
  }

  async applyAiJob(
    boardId: string,
    jobId: string,
    input: ApplyAiJobRequestInput = {},
    idempotencyKey?: string,
  ): Promise<ApplyAiJobResponse> {
    const headers: Record<string, string> = {};
    if (idempotencyKey) {
      headers["Idempotency-Key"] = idempotencyKey;
    }
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/ai/jobs/${encodeURIComponent(jobId)}/apply`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(input),
      },
    );
  }

  async rejectAiJob(
    boardId: string,
    jobId: string,
    reason?: string,
  ): Promise<{ job: AiJobSummary }> {
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/ai/jobs/${encodeURIComponent(jobId)}/reject`,
      {
        method: "POST",
        body: JSON.stringify(reason ? { reason } : {}),
      },
    );
  }

  async undoAiJob(
    boardId: string,
    jobId: string,
    input: UndoAiJobRequestInput = {},
    idempotencyKey?: string,
  ): Promise<UndoAiJobResponse> {
    const headers: Record<string, string> = {};
    if (idempotencyKey) {
      headers["Idempotency-Key"] = idempotencyKey;
    }
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/ai/jobs/${encodeURIComponent(jobId)}/undo`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(input),
      },
    );
  }
}

export function createMirroApiClient(options?: MirroApiClientOptions): MirroApiClient {
  return new MirroApiClient(options);
}
