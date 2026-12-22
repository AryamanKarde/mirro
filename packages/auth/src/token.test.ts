import { describe, expect, it } from "vitest";
import { extractBearerToken } from "./index.js";

describe("@mirro/auth", () => {
  it("extracts bearer token from a valid header", () => {
    expect(extractBearerToken("Bearer abc123")).toBe("abc123");
    expect(extractBearerToken("bearer token-xyz")).toBe("token-xyz");
  });

  it("returns null for missing or non-bearer headers", () => {
    expect(extractBearerToken(undefined)).toBeNull();
    expect(extractBearerToken("Basic abc")).toBeNull();
    expect(extractBearerToken("Bearer")).toBeNull();
  });
});
