import { describe, expect, it } from "vitest";
import {
  assertStrongJwtSecret,
  extractBearerToken,
  generateOpaqueToken,
  hashOpaqueToken,
  hashPassword,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
} from "./index.js";

const TEST_SECRET = "test-secret-key-with-at-least-32-characters-long";

describe("@mirro/auth", () => {
  it("hashes and verifies passwords with Argon2id", async () => {
    const hash = await hashPassword("correct-horse-battery-staple");
    expect(hash).toMatch(/^\$argon2id\$/);
    expect(hash).not.toContain("correct-horse-battery-staple");
    expect(await verifyPassword(hash, "correct-horse-battery-staple")).toBe(true);
    expect(await verifyPassword(hash, "wrong-password")).toBe(false);
    expect(await verifyPassword("not-a-valid-hash", "password")).toBe(false);
  });

  it("generates unique opaque tokens and deterministic SHA-256 hashes", () => {
    const a = generateOpaqueToken();
    const b = generateOpaqueToken();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(40);

    const h1 = hashOpaqueToken(a);
    const h2 = hashOpaqueToken(a);
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
    expect(h1).not.toBe(a);
  });

  it("signs and verifies JWT access tokens bound to session id", async () => {
    const signed = await signAccessToken({
      userId: "user-123",
      sessionId: "sess-456",
      secret: TEST_SECRET,
      expiresInSeconds: 900,
      issuer: "mirro",
      audience: "mirro-api",
    });

    const claims = await verifyAccessToken(signed.token, {
      secret: TEST_SECRET,
      issuer: "mirro",
      audience: "mirro-api",
    });

    expect(claims.sub).toBe("user-123");
    expect(claims.sid).toBe("sess-456");
    expect(claims.jti).toBe(signed.jti);
    expect(claims.iss).toBe("mirro");
    expect(claims.aud).toBe("mirro-api");

    await expect(
      verifyAccessToken(signed.token, {
        secret: "wrong-secret-key-with-at-least-32-characters",
        issuer: "mirro",
        audience: "mirro-api",
      }),
    ).rejects.toThrow();

    await expect(
      verifyAccessToken(signed.token, {
        secret: TEST_SECRET,
        issuer: "other-issuer",
        audience: "mirro-api",
      }),
    ).rejects.toThrow();
  });

  it("rejects expired JWT access tokens", async () => {
    const signed = await signAccessToken({
      userId: "user-123",
      sessionId: "sess-456",
      secret: TEST_SECRET,
      expiresInSeconds: -10,
      issuer: "mirro",
      audience: "mirro-api",
    });

    await expect(
      verifyAccessToken(signed.token, {
        secret: TEST_SECRET,
        issuer: "mirro",
        audience: "mirro-api",
      }),
    ).rejects.toThrow();
  });

  it("extracts bearer tokens safely", () => {
    expect(extractBearerToken("Bearer abc.def.ghi")).toBe("abc.def.ghi");
    expect(extractBearerToken("bearer   xyz  ")).toBe("xyz");
    expect(extractBearerToken("Basic abc")).toBeNull();
    expect(extractBearerToken("Bearer")).toBeNull();
    expect(extractBearerToken(undefined)).toBeNull();
  });

  it("enforces strong JWT secrets in production", () => {
    expect(() => assertStrongJwtSecret("", "production")).toThrow();
    expect(() =>
      assertStrongJwtSecret("replace-with-a-secure-random-secret", "production"),
    ).toThrow();
    expect(() => assertStrongJwtSecret("short-secret-1234", "production")).toThrow();
    expect(assertStrongJwtSecret(TEST_SECRET, "production")).toBe(TEST_SECRET);
  });
});
