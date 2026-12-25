export interface ShortcutEntry {
  readonly label: string;
  readonly keys: readonly string[];
}

export interface ShortcutCategory {
  readonly title: string;
  readonly items: readonly ShortcutEntry[];
}

/**
 * Single source of truth for categorized shortcut hints rendered in the
 * Keyboard Shortcuts dialog, aligned with interactions.ts bindings.
 */
export const SHORTCUT_CATEGORIES: readonly ShortcutCategory[] = [
  {
    title: "Tools",
    items: [
      { label: "Select", keys: ["V"] },
      { label: "Hand / Pan", keys: ["H"] },
      { label: "Temporary pan", keys: ["Space"] },
      { label: "Sticky note", keys: ["N"] },
      { label: "Rectangle", keys: ["R"] },
      { label: "Ellipse", keys: ["O"] },
      { label: "Text", keys: ["T"] },
      { label: "Connector", keys: ["L"] },
      { label: "Frame", keys: ["F"] },
      { label: "Comment pin", keys: ["C"] },
    ],
  },
  {
    title: "Editing",
    items: [
      { label: "Undo", keys: ["Ctrl", "Z"] },
      { label: "Redo", keys: ["Ctrl", "Shift", "Z"] },
      { label: "Edit text / label", keys: ["Dbl-click"] },
      { label: "Save inline edit", keys: ["Ctrl", "Enter"] },
      { label: "Copy", keys: ["Ctrl", "C"] },
      { label: "Paste", keys: ["Ctrl", "V"] },
      { label: "Duplicate", keys: ["Ctrl", "D"] },
      { label: "Select all", keys: ["Ctrl", "A"] },
      { label: "Add to selection", keys: ["Shift", "Drag"] },
      { label: "Nudge 1px / 10px", keys: ["Arrows", "Shift"] },
      { label: "Delete selected", keys: ["Del"] },
    ],
  },
  {
    title: "Arrange & Snapping",
    items: [
      { label: "Bring forward", keys: ["]"] },
      { label: "Send backward", keys: ["["] },
      { label: "Bring to front", keys: ["Ctrl", "]"] },
      { label: "Send to back", keys: ["Ctrl", "["] },
      { label: "Bypass snapping", keys: ["Alt"] },
    ],
  },
  {
    title: "View & Help",
    items: [
      { label: "Zoom in", keys: ["Ctrl", "+"] },
      { label: "Zoom out", keys: ["Ctrl", "-"] },
      { label: "Reset zoom (100%)", keys: ["Ctrl", "0"] },
      { label: "Fit to content", keys: ["Shift", "1"] },
      { label: "Cancel / Close", keys: ["Esc"] },
      { label: "Keyboard shortcuts", keys: ["?"] },
    ],
  },
];
