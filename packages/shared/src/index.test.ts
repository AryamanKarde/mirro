import { describe, expect, it } from "vitest";
import { BoardRoleSchema, HealthResponseSchema } from "./index.js";

describe("@mirro/shared", () => {
  it("validates board roles", () => {
    expect(BoardRoleSchema.parse("OWNER")).toBe("OWNER");
    expect(BoardRoleSchema.safeParse("ADMIN").success).toBe(false);
  });

  it("validates health response schema", () => {
    const sample = {
      status: "ok" as const,
      service: "api",
      timestamp: new Date().toISOString(),
    };
    expect(HealthResponseSchema.parse(sample)).toEqual(sample);
  });
});
