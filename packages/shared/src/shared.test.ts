import { describe, expect, it } from "vitest";
import { boardRoleSchema, createBoardInputSchema, getPortEnv } from "./index.js";

describe("@mirro/shared", () => {
  it("validates board roles", () => {
    expect(boardRoleSchema.parse("editor")).toBe("editor");
    expect(() => boardRoleSchema.parse("superadmin")).toThrow();
  });

  it("validates board creation input", () => {
    const parsed = createBoardInputSchema.parse({
      workspaceId: "ws_123",
      title: "  Architecture Board  ",
    });
    expect(parsed.title).toBe("Architecture Board");
  });

  it("parses valid port env values and falls back when unset", () => {
    const key = "MIRRO_TEST_PORT";
    delete process.env[key];
    expect(getPortEnv(key, 4000)).toBe(4000);
    process.env[key] = "4123";
    expect(getPortEnv(key, 4000)).toBe(4123);
    delete process.env[key];
  });
});
