import type { BoardObject } from "@mirro/canvas-engine";
import { describe, expect, it } from "vitest";
import { cloneForClipboard, getPasteOffset, getResizeCursor } from "./interaction-state.js";
import {
  cycleGridMode,
  getNudgeDelta,
  isCreationTool,
  resolveShortcutAction,
  shouldIgnoreRepeat,
} from "./interactions.js";

function makeKey(
  key: string,
  overrides?: Partial<{
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    targetIsEditable: boolean;
    isEditing: boolean;
  }>,
) {
  return {
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    targetIsEditable: false,
    isEditing: false,
    ...overrides,
  };
}

describe("canvas interactions", () => {
  it("resolves tool, creation, edit, clipboard, selection, nudge, and viewport shortcuts accurately", () => {
    expect(resolveShortcutAction(makeKey("v"))).toBe("tool_select");
    expect(resolveShortcutAction(makeKey("H"))).toBe("tool_hand");
    expect(resolveShortcutAction(makeKey("n"))).toBe("tool_sticky_note");
    expect(resolveShortcutAction(makeKey("r"))).toBe("tool_rectangle");
    expect(resolveShortcutAction(makeKey("o"))).toBe("tool_ellipse");
    expect(resolveShortcutAction(makeKey("t"))).toBe("tool_text");
    expect(resolveShortcutAction(makeKey("l"))).toBe("tool_connector");
    expect(resolveShortcutAction(makeKey("f"))).toBe("tool_frame");
    expect(resolveShortcutAction(makeKey("Escape"))).toBe("cancel_tool");
    expect(resolveShortcutAction(makeKey("Delete"))).toBe("delete_selected");
    expect(resolveShortcutAction(makeKey("Backspace"))).toBe("delete_selected");

    // Copy, paste, duplicate, select all with Ctrl and Cmd
    expect(resolveShortcutAction(makeKey("c", { ctrlKey: true }))).toBe("copy_selected");
    expect(resolveShortcutAction(makeKey("c", { metaKey: true }))).toBe("copy_selected");
    expect(resolveShortcutAction(makeKey("v", { ctrlKey: true }))).toBe("paste_clipboard");
    expect(resolveShortcutAction(makeKey("v", { metaKey: true }))).toBe("paste_clipboard");
    expect(resolveShortcutAction(makeKey("d", { ctrlKey: true }))).toBe("duplicate_selected");
    expect(resolveShortcutAction(makeKey("D", { metaKey: true }))).toBe("duplicate_selected");
    expect(resolveShortcutAction(makeKey("a", { ctrlKey: true }))).toBe("select_all");
    expect(resolveShortcutAction(makeKey("a", { metaKey: true }))).toBe("select_all");
    expect(resolveShortcutAction(makeKey("z", { ctrlKey: true }))).toBe("undo");
    expect(resolveShortcutAction(makeKey("Z", { metaKey: true }))).toBe("undo");
    expect(resolveShortcutAction(makeKey("z", { ctrlKey: true, shiftKey: true }))).toBe("redo");
    expect(resolveShortcutAction(makeKey("Z", { metaKey: true, shiftKey: true }))).toBe("redo");
    expect(resolveShortcutAction(makeKey("y", { ctrlKey: true }))).toBe("redo");
    expect(resolveShortcutAction(makeKey("y", { metaKey: true }))).toBe("redo");

    // Arrow nudges
    expect(resolveShortcutAction(makeKey("ArrowUp"))).toBe("nudge_up");
    expect(resolveShortcutAction(makeKey("ArrowDown"))).toBe("nudge_down");
    expect(resolveShortcutAction(makeKey("ArrowLeft"))).toBe("nudge_left");
    expect(resolveShortcutAction(makeKey("ArrowRight"))).toBe("nudge_right");
    expect(resolveShortcutAction(makeKey("ArrowUp", { shiftKey: true }))).toBe("nudge_up_large");
    expect(resolveShortcutAction(makeKey("ArrowDown", { shiftKey: true }))).toBe(
      "nudge_down_large",
    );
    expect(resolveShortcutAction(makeKey("ArrowLeft", { shiftKey: true }))).toBe(
      "nudge_left_large",
    );
    expect(resolveShortcutAction(makeKey("ArrowRight", { shiftKey: true }))).toBe(
      "nudge_right_large",
    );

    expect(getNudgeDelta("nudge_up")).toEqual({ x: 0, y: -1 });
    expect(getNudgeDelta("nudge_right_large")).toEqual({ x: 10, y: 0 });
    expect(getNudgeDelta("tool_select")).toBeNull();

    // Viewport & arrange & help
    expect(resolveShortcutAction(makeKey("+", { ctrlKey: true, shiftKey: true }))).toBe("zoom_in");
    expect(resolveShortcutAction(makeKey("-", { metaKey: true }))).toBe("zoom_out");
    expect(resolveShortcutAction(makeKey("0", { ctrlKey: true }))).toBe("reset_viewport");
    expect(resolveShortcutAction(makeKey("!", { shiftKey: true }))).toBe("fit_to_content");
    expect(resolveShortcutAction(makeKey("1", { ctrlKey: true }))).toBe("fit_to_content");
    expect(resolveShortcutAction(makeKey("]"))).toBe("bring_forward");
    expect(resolveShortcutAction(makeKey("["))).toBe("send_backward");
    expect(resolveShortcutAction(makeKey("]", { ctrlKey: true }))).toBe("bring_to_front");
    expect(resolveShortcutAction(makeKey("[", { metaKey: true }))).toBe("send_to_back");
    expect(resolveShortcutAction(makeKey("?", { shiftKey: true }))).toBe("toggle_shortcuts_help");
  });

  it("ignores shortcuts while typing in editable elements, editing text, or holding Alt", () => {
    expect(resolveShortcutAction(makeKey("h", { targetIsEditable: true }))).toBeNull();
    expect(resolveShortcutAction(makeKey("n", { targetIsEditable: true }))).toBeNull();
    expect(resolveShortcutAction(makeKey("Backspace", { targetIsEditable: true }))).toBeNull();
    expect(resolveShortcutAction(makeKey("c", { ctrlKey: true, targetIsEditable: true }))).toBeNull();
    expect(resolveShortcutAction(makeKey("a", { ctrlKey: true, targetIsEditable: true }))).toBeNull();
    expect(resolveShortcutAction(makeKey("v", { altKey: true }))).toBeNull();

    // Inline editing suppresses all non-Escape actions
    expect(resolveShortcutAction(makeKey("Delete", { isEditing: true }))).toBeNull();
    expect(resolveShortcutAction(makeKey("ArrowRight", { isEditing: true }))).toBeNull();
    expect(resolveShortcutAction(makeKey("d", { ctrlKey: true, isEditing: true }))).toBeNull();
    expect(resolveShortcutAction(makeKey("z", { ctrlKey: true, isEditing: true }))).toBeNull();
    expect(resolveShortcutAction(makeKey("y", { ctrlKey: true, isEditing: true }))).toBeNull();
    expect(resolveShortcutAction(makeKey("z", { ctrlKey: true, targetIsEditable: true }))).toBeNull();
    expect(resolveShortcutAction(makeKey("Escape", { isEditing: true }))).toBe("cancel_tool");
  });

  it("flags auto-repeat suppression correctly", () => {
    expect(shouldIgnoreRepeat("duplicate_selected")).toBe(true);
    expect(shouldIgnoreRepeat("paste_clipboard")).toBe(true);
    expect(shouldIgnoreRepeat("delete_selected")).toBe(true);
    expect(shouldIgnoreRepeat("nudge_right")).toBe(false);
    expect(shouldIgnoreRepeat("nudge_up_large")).toBe(false);
  });

  it("identifies creation tools and cycles grid modes deterministically", () => {
    expect(isCreationTool("select")).toBe(false);
    expect(isCreationTool("hand")).toBe(false);
    expect(isCreationTool("sticky_note")).toBe(true);
    expect(isCreationTool("rectangle")).toBe(true);
    expect(isCreationTool("ellipse")).toBe(true);
    expect(isCreationTool("text")).toBe(true);
    expect(isCreationTool("connector")).toBe(true);
    expect(isCreationTool("frame")).toBe(true);

    expect(cycleGridMode("dots")).toBe("lines");
    expect(cycleGridMode("lines")).toBe("none");
    expect(cycleGridMode("none")).toBe("dots");
  });

  it("provides transient clipboard cloning, cascading offsets, and resize cursors", () => {
    expect(getResizeCursor("nw")).toBe("nwse-resize");
    expect(getResizeCursor("se")).toBe("nwse-resize");
    expect(getResizeCursor("ne")).toBe("nesw-resize");
    expect(getResizeCursor("sw")).toBe("nesw-resize");
    expect(getResizeCursor("n")).toBe("ns-resize");
    expect(getResizeCursor("e")).toBe("ew-resize");

    expect(getPasteOffset(0)).toEqual({ x: 24, y: 24 });
    expect(getPasteOffset(2)).toEqual({ x: 72, y: 72 });

    const note: BoardObject = {
      id: "n1",
      type: "sticky_note",
      x: 10,
      y: 20,
      width: 200,
      height: 160,
      zIndex: 0,
      text: "Original",
      backgroundColor: "#fef08a",
      textColor: "#1e293b",
      updatedAt: "2026-12-25T00:00:00.000Z",
      updatedBy: "u1",
    };

    const clip = cloneForClipboard([note], ["n1"]);
    expect(clip).not.toBeNull();
    expect(clip?.pasteCount).toBe(0);
    expect(clip?.objects[0]).toEqual(note);
    expect(clip?.objects[0]).not.toBe(note);
    expect(cloneForClipboard([note], [])).toBeNull();
  });
});
