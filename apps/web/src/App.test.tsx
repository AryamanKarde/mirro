import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { App } from "./App.js";
import { EmptyBoardState } from "./components/EmptyBoardState.js";
import { KeyboardShortcutsModal } from "./components/KeyboardShortcutsModal.js";

describe("App smoke test", () => {
  it("renders the polished top toolbar, tool rail, navigator, and viewport controls", () => {
    const html = renderToString(<App />);

    expect(html).toContain("Untitled board");
    expect(html).toContain("Local");
    expect(html).toContain("Undo");
    expect(html).toContain("Redo");
    expect(html).toContain("Board menu");
    expect(html).toContain("Snapping on");
    expect(html).toContain("Keyboard shortcuts");
    expect(html).toContain("Navigator");
    expect(html).toContain("react-flow");
    expect(html).toContain("Select (V)");
    expect(html).toContain("Hand / Pan (H)");
    expect(html).toContain("Sticky note (N)");
    expect(html).toContain("Rectangle (R)");
    expect(html).toContain("Ellipse (O)");
    expect(html).toContain("Text (T)");
    expect(html).toContain("Connector (L)");
    expect(html).toContain("Frame (F)");
    expect(html).toContain("tool-tooltip");
    expect(html).toContain("Fit to content");
    expect(html).toContain("Open zoom menu");
  });

  it("renders the empty-board onboarding state and keyboard shortcuts dialog", () => {
    const emptyHtml = renderToString(
      <EmptyBoardState
        onQuickAdd={() => {}}
        onLoadSampleBoard={() => {}}
        onOpenShortcuts={() => {}}
      />,
    );
    expect(emptyHtml).toContain("Start your blank board");
    expect(emptyHtml).toContain("Load sample board");

    const modalHtml = renderToString(
      <KeyboardShortcutsModal isOpen onClose={() => {}} />,
    );
    expect(modalHtml).toContain("Keyboard shortcuts");
    expect(modalHtml).toContain("Bring to front");
    expect(modalHtml).toContain("Bypass snapping");
  });
});
