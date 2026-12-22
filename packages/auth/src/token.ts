import type { BoardRole, EntityId } from "@mirro/shared";

/**
 * Placeholder principal contract shared by the API and Realtime services.
 * Full authentication (signing, verification, session storage) is not yet implemented.
 */
export interface AuthPrincipal {
  userId: EntityId;
  email?: string;
  boardRole?: BoardRole;
}

/**
 * Extracts a raw Bearer token from an Authorization header value without verifying it.
 */
export function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) {
    return null;
  }
  const [scheme, token] = authorizationHeader.trim().split(/\s+/);
  if (!scheme || scheme.toLowerCase() !== "bearer" || !token) {
    return null;
  }
  return token;
}
