import { NUDGE_STEP, NUDGE_STEP_LARGE } from "@mirro/canvas-engine";
import type { CreateToolType, GridMode, Point } from "@mirro/canvas-engine";
import type { ToolMode } from "./canvas-adapter.js";

export type ShortcutAction =
  | "tool_select"
  | "tool_hand"
  | "tool_sticky_note"
  | "tool_rectangle"
  | "tool_ellipse"
  | "tool_text"
  | "tool_connector"
  | "tool_frame"
  | "tool_comment"
  | "cancel_tool"
  | "delete_selected"
  | "copy_selected"
  | "paste_clipboard"
  | "duplicate_selected"
  | "select_all"
  | "undo"
  | "redo"
  | "bring_forward"
  | "send_backward"
  | "bring_to_front"
  | "send_to_back"
  | "toggle_shortcuts_help"
  | "nudge_up"
  | "nudge_down"
  | "nudge_left"
  | "nudge_right"
  | "nudge_up_large"
  | "nudge_down_large"
  | "nudge_left_large"
  | "nudge_right_large"
  | "zoom_in"
  | "zoom_out"
  | "reset_viewport"
  | "fit_to_content";

export interface ShortcutKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey?: boolean;
  targetIsEditable: boolean;
  isEditing?: boolean;
}

const CREATION_TOOLS: ReadonlySet<ToolMode> = new Set<CreateToolType>([
  "sticky_note",
  "rectangle",
  "ellipse",
  "text",
  "connector",
  "frame",
]);

/**
 * Returns true when the active toolbar mode creates new board objects on the canvas.
 */
export function isCreationTool(toolMode: ToolMode): toolMode is CreateToolType {
  return CREATION_TOOLS.has(toolMode);
}

/**
 * Resolves a keyboard event into a whiteboard navigation, creation, selection, or edit action.
 * Returns null when the event originates from an editable control, during active inline text
 * editing (except Escape), when Alt is held, or when the key combination is unbound.
 */
export function resolveShortcutAction(event: ShortcutKeyEvent): ShortcutAction | null {
  if (event.targetIsEditable || event.altKey) {
    return null;
  }

  const key = event.key.toLowerCase();
  const hasPrimaryModifier = event.ctrlKey || event.metaKey;

  if (key === "escape") {
    return "cancel_tool";
  }

  if (event.isEditing) {
    return null;
  }

  if (hasPrimaryModifier) {
    switch (key) {
      case "c":
        return !event.shiftKey ? "copy_selected" : null;
      case "v":
        return !event.shiftKey ? "paste_clipboard" : null;
      case "d":
        return !event.shiftKey ? "duplicate_selected" : null;
      case "a":
        return !event.shiftKey ? "select_all" : null;
      case "z":
        return event.shiftKey ? "redo" : "undo";
      case "y":
        return !event.shiftKey ? "redo" : null;
      case "=":
      case "+":
        return "zoom_in";
      case "-":
      case "_":
        return "zoom_out";
      case "0":
        return "reset_viewport";
      case "1":
        return "fit_to_content";
      case "]":
        return !event.shiftKey ? "bring_to_front" : null;
      case "[":
        return !event.shiftKey ? "send_to_back" : null;
      default:
        return null;
    }
  }

  if (key === "delete" || key === "backspace") {
    return "delete_selected";
  }

  switch (key) {
    case "arrowup":
      return event.shiftKey ? "nudge_up_large" : "nudge_up";
    case "arrowdown":
      return event.shiftKey ? "nudge_down_large" : "nudge_down";
    case "arrowleft":
      return event.shiftKey ? "nudge_left_large" : "nudge_left";
    case "arrowright":
      return event.shiftKey ? "nudge_right_large" : "nudge_right";
  }

  if (event.shiftKey && (event.key === "!" || key === "1")) {
    return "fit_to_content";
  }

  if (event.key === "?" || (event.shiftKey && event.key === "/")) {
    return "toggle_shortcuts_help";
  }

  if (!event.shiftKey) {
    switch (key) {
      case "]":
        return "bring_forward";
      case "[":
        return "send_backward";
      case "v":
        return "tool_select";
      case "h":
        return "tool_hand";
      case "n":
        return "tool_sticky_note";
      case "r":
        return "tool_rectangle";
      case "o":
        return "tool_ellipse";
      case "t":
        return "tool_text";
      case "l":
        return "tool_connector";
      case "f":
        return "tool_frame";
      case "c":
        return "tool_comment";
    }
  }

  return null;
}

/**
 * Returns the world-space movement delta for an arrow nudge shortcut action.
 */
export function getNudgeDelta(action: ShortcutAction): Point | null {
  switch (action) {
    case "nudge_up":
      return { x: 0, y: -NUDGE_STEP };
    case "nudge_down":
      return { x: 0, y: NUDGE_STEP };
    case "nudge_left":
      return { x: -NUDGE_STEP, y: 0 };
    case "nudge_right":
      return { x: NUDGE_STEP, y: 0 };
    case "nudge_up_large":
      return { x: 0, y: -NUDGE_STEP_LARGE };
    case "nudge_down_large":
      return { x: 0, y: NUDGE_STEP_LARGE };
    case "nudge_left_large":
      return { x: -NUDGE_STEP_LARGE, y: 0 };
    case "nudge_right_large":
      return { x: NUDGE_STEP_LARGE, y: 0 };
    default:
      return null;
  }
}

const REPEAT_IGNORED_ACTIONS: ReadonlySet<ShortcutAction> = new Set<ShortcutAction>([
  "delete_selected",
  "duplicate_selected",
  "paste_clipboard",
  "copy_selected",
  "select_all",
]);

/**
 * Returns true when key auto-repeat should be ignored for an action to avoid accidental spamming.
 */
export function shouldIgnoreRepeat(action: ShortcutAction): boolean {
  return REPEAT_IGNORED_ACTIONS.has(action);
}

/**
 * Cycles the canvas background grid style between dots, lines, and hidden.
 */
export function cycleGridMode(current: GridMode): GridMode {
  switch (current) {
    case "dots":
      return "lines";
    case "lines":
      return "none";
    case "none":
      return "dots";
  }
}

/**
 * Returns true when an event target is a text input or content-editable element.
 */
export function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object" || !("tagName" in target)) {
    return false;
  }
  const element = target as { tagName?: string; isContentEditable?: boolean };
  const tag = element.tagName?.toUpperCase();
  return (
    tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(element.isContentEditable)
  );
}
