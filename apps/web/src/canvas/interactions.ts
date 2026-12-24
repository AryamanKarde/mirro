import type { GridMode } from "@mirro/canvas-engine";

export type ShortcutAction =
  "tool_select" | "tool_hand" | "zoom_in" | "zoom_out" | "reset_viewport" | "fit_to_content";

export interface ShortcutKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey?: boolean;
  targetIsEditable: boolean;
}

/**
 * Resolves a keyboard event into a whiteboard navigation or tool shortcut action.
 * Returns null when the event originates from an editable control or is unbound.
 */
export function resolveShortcutAction(event: ShortcutKeyEvent): ShortcutAction | null {
  if (event.targetIsEditable || event.altKey) {
    return null;
  }

  const key = event.key.toLowerCase();
  const hasPrimaryModifier = event.ctrlKey || event.metaKey;

  if (hasPrimaryModifier) {
    if (key === "=" || key === "+") {
      return "zoom_in";
    }
    if (key === "-" || key === "_") {
      return "zoom_out";
    }
    if (key === "0") {
      return "reset_viewport";
    }
    if (key === "1") {
      return "fit_to_content";
    }
    return null;
  }

  if (event.shiftKey && event.key === "!") {
    return "fit_to_content";
  }
  if (event.shiftKey && key === "1") {
    return "fit_to_content";
  }

  if (!event.shiftKey) {
    if (key === "v") {
      return "tool_select";
    }
    if (key === "h") {
      return "tool_hand";
    }
  }

  return null;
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
