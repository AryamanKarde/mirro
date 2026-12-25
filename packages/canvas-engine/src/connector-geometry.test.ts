import { describe, expect, it } from "vitest";
import {
  buildObjectsByIdMap,
  computeAttachedConnectorUpdates,
  computeDetachedConnectorUpdatesForDeletedIds,
  findBestAttachmentTarget,
  getCardinalAttachmentPoints,
  getConnectorSnapThresholds,
  getNearestBoundaryPoint,
  intersectRayWithObjectBoundary,
  isPointInsideObject,
  resolveAnchorFromTarget,
  resolveConnectorEndpoints,
} from "./connector-geometry.js";
import { createConnector, createEllipse, createFrame, createRectangle, createShape, createStickyNote } from "./object-factory.js";
import type { BoardObject, ConnectorObject } from "./types.js";

const ctx = {
  now: () => "2026-12-25T12:00:00.000Z",
  updatedBy: "geo-test",
};

describe("connector-geometry", () => {
  it("intersects rectangle boundaries accurately from all four cardinal directions and diagonals", () => {
    const rect = createRectangle({ id: "r", x: 100, y: 100, width: 200, height: 100 }, ctx); // center (200, 150)

    const right = intersectRayWithObjectBoundary(rect, { x: 500, y: 150 });
    expect(right.side).toBe("right");
    expect(right.point).toEqual({ x: 300, y: 150 });
    expect(right.normal).toEqual({ x: 1, y: 0 });

    const left = intersectRayWithObjectBoundary(rect, { x: -100, y: 150 });
    expect(left.side).toBe("left");
    expect(left.point).toEqual({ x: 100, y: 150 });

    const top = intersectRayWithObjectBoundary(rect, { x: 200, y: -50 });
    expect(top.side).toBe("top");
    expect(top.point).toEqual({ x: 200, y: 100 });

    const bottom = intersectRayWithObjectBoundary(rect, { x: 200, y: 400 });
    expect(bottom.side).toBe("bottom");
    expect(bottom.point).toEqual({ x: 200, y: 200 });

    // Diagonal toward (400, 350) hits bottom edge at x=250, y=200 (since halfH/dy < halfW/dx)
    const diag = intersectRayWithObjectBoundary(rect, { x: 400, y: 350 });
    expect(diag.side).toBe("bottom");
    expect(diag.point.x).toBeCloseTo(250, 4);
    expect(diag.point.y).toBeCloseTo(200, 4);
  });

  it("intersects ellipse and circle circumferences precisely with accurate outward normals", () => {
    const circle = createEllipse({ id: "c", x: 0, y: 0, width: 100, height: 100 }, ctx); // center (50, 50), r=50
    const hit45 = intersectRayWithObjectBoundary(circle, { x: 150, y: 150 });
    const expectedOffset = 50 * Math.SQRT1_2;
    expect(hit45.point.x).toBeCloseTo(50 + expectedOffset, 4);
    expect(hit45.point.y).toBeCloseTo(50 + expectedOffset, 4);
    expect(Math.hypot(hit45.point.x - 50, hit45.point.y - 50)).toBeCloseTo(50, 4);
    expect(hit45.normal.x).toBeCloseTo(Math.SQRT1_2, 4);
    expect(hit45.normal.y).toBeCloseTo(Math.SQRT1_2, 4);

    const ellipse = createEllipse({ id: "e", x: 0, y: 0, width: 200, height: 100 }, ctx); // center (100, 50), a=100, b=50
    const hit = intersectRayWithObjectBoundary(ellipse, { x: 200, y: 120 });
    const dx = hit.point.x - 100;
    const dy = hit.point.y - 50;
    expect((dx / 100) ** 2 + (dy / 50) ** 2).toBeCloseTo(1, 6);
    expect(Math.hypot(hit.normal.x, hit.normal.y)).toBeCloseTo(1, 6);
  });

  it("intersects diamond facets and rounded rectangle corners precisely", () => {
    const diamond = createShape(
      { id: "d", shapeKind: "diamond", x: 0, y: 0, width: 100, height: 100 },
      ctx,
    ); // center (50, 50), hw=50, hh=50
    const dHit = intersectRayWithObjectBoundary(diamond, { x: 150, y: 150 });
    expect(Math.abs(dHit.point.x - 50) / 50 + Math.abs(dHit.point.y - 50) / 50).toBeCloseTo(1, 6);
    expect(dHit.point.x).toBeCloseTo(75, 4);
    expect(dHit.point.y).toBeCloseTo(75, 4);

    const rounded = createShape(
      { id: "rr", shapeKind: "rounded_rectangle", x: 0, y: 0, width: 100, height: 100 },
      ctx,
    ); // center (50, 50), corner radius 12 -> corner center (88, 88)
    const rHit = intersectRayWithObjectBoundary(rounded, { x: 150, y: 150 });
    // Must lie strictly inside the unrounded bounding corner (100, 100)
    expect(rHit.point.x).toBeLessThan(100);
    expect(rHit.point.y).toBeLessThan(100);
    expect(Math.hypot(rHit.point.x - 88, rHit.point.y - 88)).toBeCloseTo(12, 4);
  });

  it("supports rotated sticky note boundaries and true shape containment", () => {
    const rotated = createStickyNote(
      { id: "n", x: 0, y: 0, width: 100, height: 100, rotation: 45 },
      ctx,
    ); // center (50, 50), rotated diamond-like square with circumradius 50*sqrt(2)
    const topPort = getCardinalAttachmentPoints(rotated).find((p) => p.side === "bottom" || p.side === "right");
    expect(topPort).toBeDefined();

    // Far right corner after 45deg rotation sits at x = 50 + 50*sqrt(2)
    const rightHit = intersectRayWithObjectBoundary(rotated, { x: 300, y: 50 });
    expect(rightHit.point.x).toBeCloseTo(50 + 50 * Math.SQRT2, 3);
    expect(rightHit.point.y).toBeCloseTo(50, 3);

    const ellipse = createEllipse({ id: "e", x: 0, y: 0, width: 100, height: 100 }, ctx);
    // Corner (2, 2) is inside bounding box but outside the circle circumference
    expect(isPointInsideObject({ x: 2, y: 2 }, ellipse)).toBe(false);
    expect(isPointInsideObject({ x: 50, y: 50 }, ellipse)).toBe(true);
  });

  it("projects nearest boundary points accurately and snaps to cardinal magnets", () => {
    const ellipse = createEllipse({ id: "e", x: 0, y: 0, width: 200, height: 100 }, ctx);

    // Outside point near top-right circumference
    const proj = getNearestBoundaryPoint(ellipse, { x: 180, y: -20 }, 0);
    const dx = proj.hit.point.x - 100;
    const dy = proj.hit.point.y - 50;
    expect((dx / 100) ** 2 + (dy / 50) ** 2).toBeCloseTo(1, 5);
    expect(proj.isInside).toBe(false);

    // Inside point projects outward to ellipse circumference
    const insideProj = getNearestBoundaryPoint(ellipse, { x: 100, y: 55 }, 0);
    expect(insideProj.isInside).toBe(true);
    expect(insideProj.hit.point.x).toBeCloseTo(100, 3);
    expect(insideProj.hit.point.y).toBeCloseTo(100, 3); // closest to bottom (100, 100)

    // Near right cardinal port snaps cleanly
    const snapped = getNearestBoundaryPoint(ellipse, { x: 196, y: 54 }, 12);
    expect(snapped.isCardinalSnap).toBe(true);
    expect(snapped.hit.side).toBe("right");
    expect(snapped.hit.point).toEqual({ x: 200, y: 50 });
  });

  it("prioritizes topmost overlapping target, ignores frames/connectors, and scales snap radius by zoom", () => {
    const frame = createFrame({ id: "f1", x: -100, y: -100, width: 500, height: 500, zIndex: -1000 }, ctx);
    const lower = createRectangle({ id: "lower", x: 0, y: 0, width: 200, height: 200, zIndex: 1 }, ctx);
    const upper = createRectangle({ id: "upper", x: 50, y: 50, width: 100, height: 100, zIndex: 5 }, ctx);
    const objects: BoardObject[] = [frame, lower, upper];

    const insideOverlap = findBestAttachmentTarget({ x: 100, y: 100 }, objects, {
      thresholdWorld: 18,
      cardinalSnapWorld: 10,
    });
    expect(insideOverlap?.objectId).toBe("upper");

    const excluded = findBestAttachmentTarget({ x: 100, y: 100 }, objects, {
      thresholdWorld: 18,
      excludeIds: ["upper"],
    });
    expect(excluded?.objectId).toBe("lower");

    const zoomedOut = getConnectorSnapThresholds(0.5);
    const zoomedIn = getConnectorSnapThresholds(2);
    expect(zoomedOut.thresholdWorld).toBeGreaterThan(zoomedIn.thresholdWorld);

    // Interior drop resolves to auto; cardinal snap resolves to fixed
    const autoAnchor = resolveAnchorFromTarget(insideOverlap!, 10);
    expect(autoAnchor.mode).toBe("auto");

    const edgeHit = findBestAttachmentTarget({ x: 208, y: 100 }, [lower], {
      thresholdWorld: 18,
      cardinalSnapWorld: 12,
    });
    expect(edgeHit?.objectId).toBe("lower");
    expect(edgeHit?.isCardinalSnap).toBe(true);
    expect(resolveAnchorFromTarget(edgeHit!, 12).mode).toBe("fixed");
  });

  it("dynamically updates auto and fixed anchors and skips unrelated connectors", () => {
    const a = createRectangle({ id: "a", x: 0, y: 0, width: 100, height: 80 }, ctx);
    const b = createRectangle({ id: "b", x: 0, y: 200, width: 100, height: 80 }, ctx); // directly below A
    const c = createRectangle({ id: "c", x: 500, y: 0, width: 100, height: 80 }, ctx);
    const d = createRectangle({ id: "d", x: 700, y: 0, width: 100, height: 80 }, ctx);

    const connAB = createConnector(
      {
        id: "conn-ab",
        sourceId: "a",
        targetId: "b",
        start: { x: 0, y: 0 },
        end: { x: 0, y: 0 },
      },
      ctx,
    );
    const connCD = createConnector(
      {
        id: "conn-cd",
        sourceId: "c",
        targetId: "d",
        start: { x: 600, y: 40 },
        end: { x: 700, y: 40 },
      },
      ctx,
    );

    const objects: BoardObject[] = [a, b, c, d, connAB, connCD];
    const resolvedAB = resolveConnectorEndpoints(connAB, buildObjectsByIdMap(objects));
    expect(resolvedAB.startSide).toBe("bottom");
    expect(resolvedAB.endSide).toBe("top");
    expect(resolvedAB.start).toEqual({ x: 50, y: 80 });
    expect(resolvedAB.end).toEqual({ x: 50, y: 200 });

    // Only conn-ab is affected when A changes
    const updates = computeAttachedConnectorUpdates(objects, new Set(["a"]), ctx.now());
    expect(updates.map((u) => u.id)).toEqual(["conn-ab"]);

    // Fixed anchor on top-center stays glued when shape resizes
    const fixedConn: ConnectorObject = createConnector(
      {
        id: "conn-fixed",
        sourceId: "a",
        start: { x: 50, y: 0 },
        end: { x: 300, y: -100 },
        startAnchor: { mode: "fixed", rx: 0.5, ry: 0, side: "top" },
      },
      ctx,
    );
    const resizedA = { ...a, width: 200, height: 120 };
    const fixedResolved = resolveConnectorEndpoints(
      fixedConn,
      buildObjectsByIdMap([resizedA, fixedConn]),
    );
    expect(fixedResolved.start).toEqual({ x: 100, y: 0 });
  });

  it("handles coincident centers safely and detaches deleted endpoints without losing coordinates", () => {
    const a = createRectangle({ id: "a", x: 100, y: 100, width: 100, height: 80 }, ctx);
    const b = createRectangle({ id: "b", x: 100, y: 100, width: 100, height: 80 }, ctx);
    const conn = createConnector(
      {
        id: "c1",
        sourceId: "a",
        targetId: "b",
        start: { x: 200, y: 140 },
        end: { x: 100, y: 140 },
        startAnchor: { mode: "auto", rx: 1, ry: 0.5, side: "right" },
        endAnchor: { mode: "auto", rx: 0, ry: 0.5, side: "left" },
      },
      ctx,
    );
    const resolved = resolveConnectorEndpoints(conn, buildObjectsByIdMap([a, b, conn]));
    expect(Number.isFinite(resolved.start.x)).toBe(true);
    expect(Number.isFinite(resolved.end.x)).toBe(true);

    const detach = computeDetachedConnectorUpdatesForDeletedIds([a, b, conn], ["a"], ctx.now());
    expect(detach).toHaveLength(1);
    expect(detach[0]?.id).toBe("c1");
    expect(detach[0]?.patch).toMatchObject({
      sourceId: undefined,
      startAnchor: undefined,
    });
    expect("targetId" in (detach[0]?.patch ?? {})).toBe(false);
  });
});
