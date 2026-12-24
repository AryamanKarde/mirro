import { describe, expect, it } from "vitest";
import { cycleGridMode, resolveShortcutAction } from "./interactions.js";

describe("canvas interactions", () => {
  it("resolves tool and viewport shortcuts accurately", () => {
    expect(
      resolveShortcutAction({
        key: "v",
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        targetIsEditable: false,
      }),
    ).toBe("tool_select");

    expect(
      resolveShortcutAction({
        key: "H",
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        targetIsEditable: false,
      }),
    ).toBe("tool_hand");

    expect(
      resolveShortcutAction({
        key: "+",
        ctrlKey: true,
        metaKey: false,
        shiftKey: true,
        targetIsEditable: false,
      }),
    ).toBe("zoom_in");

    expect(
      resolveShortcutAction({
        key: "-",
        ctrlKey: false,
        metaKey: true,
        shiftKey: false,
        targetIsEditable: false,
      }),
    ).toBe("zoom_out");

    expect(
      resolveShortcutAction({
        key: "0",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        targetIsEditable: false,
      }),
    ).toBe("reset_viewport");

    expect(
      resolveShortcutAction({
        key: "!",
        ctrlKey: false,
        metaKey: false,
        shiftKey: true,
        targetIsEditable: false,
      }),
    ).toBe("fit_to_content");

    expect(
      resolveShortcutAction({
        key: "1",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        targetIsEditable: false,
      }),
    ).toBe("fit_to_content");
  });

  it("ignores shortcuts while typing in editable elements or holding Alt", () => {
    expect(
      resolveShortcutAction({
        key: "h",
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        targetIsEditable: true,
      }),
    ).toBeNull();

    expect(
      resolveShortcutAction({
        key: "v",
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        altKey: true,
        targetIsEditable: false,
      }),
    ).toBeNull();
  });

  it("cycles grid modes deterministically", () => {
    expect(cycleGridMode("dots")).toBe("lines");
    expect(cycleGridMode("lines")).toBe("none");
    expect(cycleGridMode("none")).toBe("dots");
  });
});
