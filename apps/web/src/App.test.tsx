import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { App } from "./App.js";

describe("App smoke test", () => {
  it("renders the whiteboard shell, all tools, shortcut tooltips, and viewport controls", () => {
    const html = renderToString(<App />);

    expect(html).toContain("Untitled board");
    expect(html).toContain("Local");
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
    expect(html).toContain("Reset viewport");
  });
});
