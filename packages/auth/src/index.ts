/**
 * Authenticated principal contract shared across API and realtime services.
 */
export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
}

export interface AuthenticatedContext {
  user: AuthUser;
  sessionId: string;
}

/**
 * Discriminated board access principal allowing both authenticated users and
 * scoped anonymous share-link guests to flow through one authorization contract.
 */
export type BoardPrincipal =
  | {
      kind: "user";
      user: AuthUser;
      sessionId: string;
    }
  | {
      kind: "share_link";
      shareLinkId: string;
      boardId: string;
    };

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

export * from "./password.js";
export * from "./tokens.js";
