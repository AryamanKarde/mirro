import type { BoardRole } from "@mirro/shared";

/**
 * Authenticated principal contract shared across API and realtime services.
 * Full JWT issuance, verification, and session handling will be implemented later.
 */
export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
}

export interface AuthTokenPayload {
  sub: string;
  email: string;
  iat: number;
  exp: number;
}

export interface BoardAccessContext {
  userId: string;
  boardId: string;
  role: BoardRole;
}

/**
 * Extracts a Bearer token string from an Authorization header if present.
 * Does NOT verify or trust the token.
 */
export function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) {
    return null;
  }

  const [scheme, token] = authorizationHeader.trim().split(/\s+/);
  if (scheme?.toLowerCase() !== "bearer" || !token) {
    return null;
  }

  return token;
}
