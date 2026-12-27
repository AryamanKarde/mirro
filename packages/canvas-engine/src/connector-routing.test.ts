import { describe, expect, it } from "vitest";
import { buildObjectsByIdMap, resolveConnectorEndpoints } from "./connector-geometry.js";
import { routeConnector } from "./connector-routing.js";
import { createConnector, createRectangle } from "./object-factory.js";

const ctx = {
  now: () => "2026-12-25T12:00:00.000Z",
  updatedBy: "route-test",
};

describe("connector-routing", () => {
  it("routes straight connectors directly between exact resolved endpoints", () => {
    const a = createRectangle({ id: "a", x: 0, y: 0, width: 100, height: 80 }, ctx);
    const b = createRectangle({ id: "b", x: 240, y: 120, width: 100, height: 80 }, ctx);
    const conn = createConnector(
      { id: "c", sourceId: "a", targetId: "b", start: { x: 0, y: 0 }, end: { x: 0, y: 0 } },
      ctx,
    );
    const resolved = resolveConnectorEndpoints(conn, buildObjectsByIdMap([a, b, conn]));
    const routed = routeConnector(resolved, { routeType: "straight" });

    expect(routed.routeType).toBe("straight");
    expect(routed.points).toHaveLength(2);
    expect(routed.points[0]).toEqual(resolved.start);
    expect(routed.points[1]).toEqual(resolved.end);
    expect(routed.path).toContain("M ");
    expect(routed.path).toContain(" L ");
  });

  it("routes orthogonal connectors with axis-aligned segments avoiding connected shapes", () => {
    const a = createRectangle({ id: "a", x: 0, y: 0, width: 100, height: 80 }, ctx);
    const b = createRectangle({ id: "b", x: 220, y: 100, width: 100, height: 80 }, ctx);
    const conn = createConnector(
      {
        id: "c",
        sourceId: "a",
        targetId: "b",
        routeType: "orthogonal",
        start: { x: 0, y: 0 },
        end: { x: 0, y: 0 },
        startAnchor: { mode: "fixed", rx: 0, ry: 0.5, side: "left" },
        endAnchor: { mode: "fixed", rx: 1, ry: 0.5, side: "right" },
      },
      ctx,
    );
    const resolved = resolveConnectorEndpoints(conn, buildObjectsByIdMap([a, b, conn]));
    const routed = routeConnector(resolved, {
      routeType: "orthogonal",
      sourceBounds: { x: a.x, y: a.y, width: a.width, height: a.height },
      targetBounds: { x: b.x, y: b.y, width: b.width, height: b.height },
    });

    expect(routed.routeType).toBe("orthogonal");
    expect(routed.points.length).toBeGreaterThanOrEqual(4);
    expect(routed.points[0]).toEqual(resolved.start);
    expect(routed.points[routed.points.length - 1]).toEqual(resolved.end);

    // Every consecutive segment must be strictly horizontal or vertical
    for (let i = 1; i < routed.points.length; i += 1) {
      const prev = routed.points[i - 1]!;
      const curr = routed.points[i]!;
      const isOrtho = Math.abs(prev.x - curr.x) < 0.01 || Math.abs(prev.y - curr.y) < 0.01;
      expect(isOrtho).toBe(true);
    }

    // Expanded bounds must enclose the outer detour around left/right edges
    expect(routed.bounds.x).toBeLessThan(a.x);
    expect(routed.bounds.x + routed.bounds.width).toBeGreaterThan(b.x + b.width);
  });

  it("routes curved connectors using cubic bezier paths with outward tangent bounds", () => {
    const a = createRectangle({ id: "a", x: 0, y: 0, width: 100, height: 80 }, ctx);
    const b = createRectangle({ id: "b", x: 260, y: 120, width: 100, height: 80 }, ctx);
    const conn = createConnector(
      {
        id: "c",
        sourceId: "a",
        targetId: "b",
        routeType: "curved",
        start: { x: 0, y: 0 },
        end: { x: 0, y: 0 },
        startAnchor: { mode: "fixed", rx: 0.5, ry: 0, side: "top" },
        endAnchor: { mode: "fixed", rx: 0.5, ry: 0, side: "top" },
      },
      ctx,
    );
    const resolved = resolveConnectorEndpoints(conn, buildObjectsByIdMap([a, b, conn]));
    const routed = routeConnector(resolved, { routeType: "curved" });

    expect(routed.routeType).toBe("curved");
    expect(routed.path).toContain(" C ");
    // Both ends exit upward, so the curve rises above y=0
    expect(routed.bounds.y).toBeLessThan(0);
  });
});
