import { describe, expect, it } from "vitest";
import { canPerformBoardAction } from "./index.js";

describe("@mirro/permissions", () => {
  it("grants owners full board access", () => {
    expect(canPerformBoardAction("owner", "board:delete")).toBe(true);
    expect(canPerformBoardAction("owner", "board:share")).toBe(true);
  });

  it("restricts viewers to read-only access", () => {
    expect(canPerformBoardAction("viewer", "board:read")).toBe(true);
    expect(canPerformBoardAction("viewer", "board:edit")).toBe(false);
    expect(canPerformBoardAction("viewer", "board:comment")).toBe(false);
  });

  it("allows editors to edit but not delete or share", () => {
    expect(canPerformBoardAction("editor", "board:edit")).toBe(true);
    expect(canPerformBoardAction("editor", "board:delete")).toBe(false);
    expect(canPerformBoardAction("editor", "board:share")).toBe(false);
  });
});
