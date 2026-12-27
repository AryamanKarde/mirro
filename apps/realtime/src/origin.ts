/**
 * Normalizes an origin string for strict allowlist comparison.
 */
export function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, "").toLowerCase();
}

/**
 * Validates a WebSocket HTTP Upgrade Origin header against the configured allowlist.
 * Missing Origin headers are rejected unless explicitly permitted (e.g. dev/test).
 */
export function isAllowedOrigin(
  originHeader: string | undefined,
  allowedOrigins: readonly string[],
  allowMissingOrigin: boolean,
): boolean {
  if (!originHeader || originHeader.trim() === "") {
    return allowMissingOrigin;
  }

  const normalized = normalizeOrigin(originHeader);
  for (const allowed of allowedOrigins) {
    if (normalizeOrigin(allowed) === normalized) {
      return true;
    }
  }
  return false;
}
