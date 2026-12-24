import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { App } from "./App.js";

describe("App smoke test", () => {
  it("renders the whiteboard shell, React Flow canvas, and toolbar without throwing", () => {
    const html = renderToString(<App />);

    expect(html).toContain("Untitled board");
    expect(html).toContain("Local");
    expect(html).toContain("react-flow");
    expect(html).toContain("Fit to content");
    expect(html).toContain("Reset viewport");
  });
});
