import { describe, expect, it } from "vitest";
import { canPerformBoardAction } from "./index.js";

describe("@mirro/permissions", () => {
  it("grants owners full board permissions", () => {
    expect(canPerformBoardAction("OWNER", "board:manage_members")).toBe(true);
    expect(canPerformBoardAction("OWNER", "board:delete")).toBe(true);
  });

  it("restricts viewers to read-only access", () => {
    expect(canPerformBoardAction("VIEWER", "board:read")).toBe(true);
    expect(canPerformBoardAction("VIEWER", "board:comment")).toBe(false);
    expect(canPerformBoardAction("VIEWER", "board:write")).toBe(false);
  });

  it("allows commenters to read and comment only", () => {
    expect(canPerformBoardAction("COMMENTER", "board:comment")).toBe(true);
    expect(canPerformBoardAction("COMMENTER", "board:write")).toBe(false);
  });

  it("allows editors to write without managing members", () => {
    expect(canPerformBoardAction("EDITOR", "board:write")).toBe(true);
    expect(canPerformBoardAction("EDITOR", "board:manage_members")).toBe(false);
  });
});
