import { createHash, randomBytes, randomUUID } from "node:crypto";
import { SignJWT, jwtVerify, type JWTPayload } from "jose";

const MIN_SECRET_LENGTH = 32;
const PLACEHOLDER_SECRETS = new Set([
  "replace-with-a-secure-random-secret",
  "secret",
  "changeme",
  "development",
]);

export interface AccessTokenClaims {
  typ?: "access";
  sub: string;
  sid: string;
  jti: string;
  iss: string;
  aud: string;
  iat: number;
  exp: number;
}

export interface ShareLinkTokenClaims {
  typ: "share_link";
  sub: string;
  slid: string;
  bid: string;
  jti: string;
  iss: string;
  aud: string;
  iat: number;
  exp: number;
}

export interface SignShareLinkTokenOptions {
  shareLinkId: string;
  boardId: string;
  secret: string;
  expiresInSeconds: number;
  issuer: string;
  audience: string;
}

export interface SignAccessTokenOptions {
  userId: string;
  sessionId: string;
  secret: string;
  expiresInSeconds: number;
  issuer: string;
  audience: string;
}

export interface SignedAccessToken {
  token: string;
  jti: string;
  expiresAt: Date;
  expiresInSeconds: number;
}

export interface VerifyAccessTokenOptions {
  secret: string;
  issuer: string;
  audience: string;
}

export function assertStrongJwtSecret(secret: string | undefined, nodeEnv?: string): string {
  const value = secret?.trim() ?? "";
  if (!value) {
    throw new Error("AUTH_TOKEN_SECRET must be set.");
  }
  if (nodeEnv === "production" && PLACEHOLDER_SECRETS.has(value)) {
    throw new Error("AUTH_TOKEN_SECRET cannot use a placeholder value in production.");
  }
  if (nodeEnv === "production" && value.length < MIN_SECRET_LENGTH) {
    throw new Error(`AUTH_TOKEN_SECRET must be at least ${MIN_SECRET_LENGTH} characters in production.`);
  }
  if (value.length < 16) {
    throw new Error("AUTH_TOKEN_SECRET must be at least 16 characters.");
  }
  return value;
}

function encodeSecret(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

/**
 * Generates a cryptographically strong opaque token (base64url-encoded).
 */
export function generateOpaqueToken(byteLength = 32): string {
  return randomBytes(byteLength).toString("base64url");
}

/**
 * Hashes an opaque token (refresh token, invitation token, share link token)
 * using SHA-256 before storing or querying in PostgreSQL.
 */
export function hashOpaqueToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * Signs a short-lived HS256 JWT access token bound to a server-side session ID.
 * Deliberately excludes roles/permissions so authorization always reflects live DB state.
 */
export async function signAccessToken(
  options: SignAccessTokenOptions,
): Promise<SignedAccessToken> {
  const jti = randomUUID();
  const nowSeconds = Math.floor(Date.now() / 1000);
  const expSeconds = nowSeconds + options.expiresInSeconds;

  const token = await new SignJWT({ typ: "access", sid: options.sessionId })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(options.userId)
    .setJti(jti)
    .setIssuer(options.issuer)
    .setAudience(options.audience)
    .setIssuedAt(nowSeconds)
    .setExpirationTime(expSeconds)
    .sign(encodeSecret(options.secret));

  return {
    token,
    jti,
    expiresAt: new Date(expSeconds * 1000),
    expiresInSeconds: options.expiresInSeconds,
  };
}

function extractRequiredClaim(payload: JWTPayload, key: string): string {
  const value = payload[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Invalid token: missing claim "${key}"`);
  }
  return value;
}

/**
 * Signs a short-lived, board-scoped share-link access token for anonymous guests.
 * Deliberately excludes roles/permissions so live DB checks remain authoritative.
 */
export async function signShareLinkToken(
  options: SignShareLinkTokenOptions,
): Promise<SignedAccessToken> {
  const jti = randomUUID();
  const nowSeconds = Math.floor(Date.now() / 1000);
  const expSeconds = nowSeconds + options.expiresInSeconds;

  const token = await new SignJWT({
    typ: "share_link",
    slid: options.shareLinkId,
    bid: options.boardId,
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(`share_link:${options.shareLinkId}`)
    .setJti(jti)
    .setIssuer(options.issuer)
    .setAudience(options.audience)
    .setIssuedAt(nowSeconds)
    .setExpirationTime(expSeconds)
    .sign(encodeSecret(options.secret));

  return {
    token,
    jti,
    expiresAt: new Date(expSeconds * 1000),
    expiresInSeconds: options.expiresInSeconds,
  };
}

/**
 * Verifies an HS256 JWT access token and rejects share-link tokens so guest
 * tokens can never authenticate user-only API endpoints.
 */
export async function verifyAccessToken(
  token: string,
  options: VerifyAccessTokenOptions,
): Promise<AccessTokenClaims> {
  const { payload } = await jwtVerify(token, encodeSecret(options.secret), {
    algorithms: ["HS256"],
    issuer: options.issuer,
    audience: options.audience,
  });

  if (payload.typ !== undefined && payload.typ !== "access") {
    throw new Error("Invalid access token type");
  }

  const sub = extractRequiredClaim(payload, "sub");
  const sid = extractRequiredClaim(payload, "sid");
  const jti = extractRequiredClaim(payload, "jti");
  const iss = extractRequiredClaim(payload, "iss");
  const aud = typeof payload.aud === "string" ? payload.aud : options.audience;

  if (typeof payload.iat !== "number" || typeof payload.exp !== "number") {
    throw new Error("Invalid access token: missing temporal claims");
  }

  return {
    typ: "access",
    sub,
    sid,
    jti,
    iss,
    aud,
    iat: payload.iat,
    exp: payload.exp,
  };
}

/**
 * Verifies a board-scoped share-link JWT and rejects normal user access tokens.
 */
export async function verifyShareLinkToken(
  token: string,
  options: VerifyAccessTokenOptions,
): Promise<ShareLinkTokenClaims> {
  const { payload } = await jwtVerify(token, encodeSecret(options.secret), {
    algorithms: ["HS256"],
    issuer: options.issuer,
    audience: options.audience,
  });

  if (payload.typ !== "share_link") {
    throw new Error("Invalid share-link token type");
  }

  const sub = extractRequiredClaim(payload, "sub");
  const slid = extractRequiredClaim(payload, "slid");
  const bid = extractRequiredClaim(payload, "bid");
  const jti = extractRequiredClaim(payload, "jti");
  const iss = extractRequiredClaim(payload, "iss");
  const aud = typeof payload.aud === "string" ? payload.aud : options.audience;

  if (typeof payload.iat !== "number" || typeof payload.exp !== "number") {
    throw new Error("Invalid share-link token: missing temporal claims");
  }

  return {
    typ: "share_link",
    sub,
    slid,
    bid,
    jti,
    iss,
    aud,
    iat: payload.iat,
    exp: payload.exp,
  };
}
