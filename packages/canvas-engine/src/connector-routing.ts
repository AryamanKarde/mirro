import { clamp, expandRect, getRectBounds } from "./geometry.js";
import type { Point, Rect } from "./geometry.js";
import { CONNECTOR_CORNER_RADIUS, CONNECTOR_ROUTE_CLEARANCE } from "./object-defaults.js";
import type { ConnectorRouteType } from "./types.js";
import type { ResolvedConnectorEndpoints } from "./connector-geometry.js";

const EPSILON = 1e-4;
const OBSTACLE_MARGIN = 6;

export interface ConnectorRouteOptions {
  readonly routeType?: ConnectorRouteType;
  readonly sourceBounds?: Rect | undefined;
  readonly targetBounds?: Rect | undefined;
  readonly clearance?: number;
  readonly cornerRadius?: number;
}

export interface RoutedConnector {
  readonly routeType: ConnectorRouteType;
  readonly path: string;
  readonly points: readonly Point[];
  readonly bounds: Rect;
  readonly labelPoint: Point;
}

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100;
}

function makeBoundsFromPoints(points: readonly Point[]): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const pt of points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }

  if (!Number.isFinite(minX)) {
    return { x: 0, y: 0, width: 1, height: 1 };
  }

  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

function collapsePolyline(points: readonly Point[]): Point[] {
  if (points.length <= 2) {
    return points.map((p) => ({ x: p.x, y: p.y }));
  }

  // First drop duplicate consecutive points.
  const deduped: Point[] = [points[0]!];
  for (let i = 1; i < points.length; i += 1) {
    const prev = deduped[deduped.length - 1]!;
    const curr = points[i]!;
    if (Math.hypot(curr.x - prev.x, curr.y - prev.y) > EPSILON) {
      deduped.push(curr);
    }
  }

  if (deduped.length <= 2) {
    return deduped;
  }

  // Drop collinear intermediate points.
  const result: Point[] = [deduped[0]!];
  for (let i = 1; i < deduped.length - 1; i += 1) {
    const prev = result[result.length - 1]!;
    const curr = deduped[i]!;
    const next = deduped[i + 1]!;
    const sameX = Math.abs(prev.x - curr.x) <= EPSILON && Math.abs(curr.x - next.x) <= EPSILON;
    const sameY = Math.abs(prev.y - curr.y) <= EPSILON && Math.abs(curr.y - next.y) <= EPSILON;
    if (!sameX && !sameY) {
      result.push(curr);
    }
  }
  result.push(deduped[deduped.length - 1]!);
  return result;
}

function orthogonalSegmentHitsRect(a: Point, b: Point, rect: Rect): boolean {
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);

  const rLeft = rect.x;
  const rRight = rect.x + rect.width;
  const rTop = rect.y;
  const rBottom = rect.y + rect.height;

  // Ignore segments that merely lie strictly outside.
  if (maxX <= rLeft || minX >= rRight || maxY <= rTop || minY >= rBottom) {
    return false;
  }
  return true;
}

function countObstacleHits(points: readonly Point[], obstacles: readonly Rect[]): number {
  if (obstacles.length === 0 || points.length < 2) {
    return 0;
  }
  let hits = 0;
  // Skip the first and last stub segments because they start/end right on the object boundary.
  const firstInner = points.length >= 4 ? 1 : 0;
  const lastInner = points.length >= 4 ? points.length - 2 : points.length - 1;
  for (let i = firstInner; i < lastInner; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    for (const obs of obstacles) {
      if (orthogonalSegmentHitsRect(a, b, obs)) {
        hits += 1;
      }
    }
  }
  return hits;
}

function computePolylineLength(points: readonly Point[]): number {
  let length = 0;
  for (let i = 1; i < points.length; i += 1) {
    length += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y);
  }
  return length;
}

function isOutwardAligned(origin: Point, next: Point, normal: Point): boolean {
  const dx = next.x - origin.x;
  const dy = next.y - origin.y;
  if (Math.hypot(dx, dy) <= EPSILON) {
    return true;
  }
  return dx * normal.x + dy * normal.y >= -EPSILON;
}

function buildRoundedOrthogonalPath(points: readonly Point[], radius: number): string {
  if (points.length === 0) {
    return "";
  }
  if (points.length === 1) {
    return `M ${roundCoord(points[0]!.x)} ${roundCoord(points[0]!.y)}`;
  }

  let d = `M ${roundCoord(points[0]!.x)} ${roundCoord(points[0]!.y)}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    const next = points[i + 1]!;

    const len1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const len2 = Math.hypot(next.x - curr.x, next.y - curr.y);
    const r = Math.min(radius, len1 / 2, len2 / 2);

    if (r <= 0.5) {
      d += ` L ${roundCoord(curr.x)} ${roundCoord(curr.y)}`;
      continue;
    }

    const enterX = curr.x + ((prev.x - curr.x) / len1) * r;
    const enterY = curr.y + ((prev.y - curr.y) / len1) * r;
    const exitX = curr.x + ((next.x - curr.x) / len2) * r;
    const exitY = curr.y + ((next.y - curr.y) / len2) * r;

    d += ` L ${roundCoord(enterX)} ${roundCoord(enterY)}`;
    d += ` Q ${roundCoord(curr.x)} ${roundCoord(curr.y)} ${roundCoord(exitX)} ${roundCoord(exitY)}`;
  }

  const last = points[points.length - 1]!;
  d += ` L ${roundCoord(last.x)} ${roundCoord(last.y)}`;
  return d;
}

function getMidpointOfPolyline(points: readonly Point[]): Point {
  const total = computePolylineLength(points);
  if (total <= EPSILON || points.length === 0) {
    return points[0] ?? { x: 0, y: 0 };
  }
  const half = total / 2;
  let walked = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const seg = Math.hypot(b.x - a.x, b.y - a.y);
    if (walked + seg >= half && seg > EPSILON) {
      const t = (half - walked) / seg;
      return {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
      };
    }
    walked += seg;
  }
  return points[points.length - 1]!;
}

function axisStubPoint(point: Point, side: "top" | "right" | "bottom" | "left", clearance: number): Point {
  switch (side) {
    case "top":
      return { x: point.x, y: point.y - clearance };
    case "right":
      return { x: point.x + clearance, y: point.y };
    case "bottom":
      return { x: point.x, y: point.y + clearance };
    case "left":
      return { x: point.x - clearance, y: point.y };
  }
}

function sideAxisNormal(side: "top" | "right" | "bottom" | "left"): Point {
  switch (side) {
    case "top":
      return { x: 0, y: -1 };
    case "right":
      return { x: 1, y: 0 };
    case "bottom":
      return { x: 0, y: 1 };
    case "left":
      return { x: -1, y: 0 };
  }
}

function routeOrthogonal(
  resolved: ResolvedConnectorEndpoints,
  sourceBounds: Rect | undefined,
  targetBounds: Rect | undefined,
  clearance: number,
  cornerRadius: number,
): RoutedConnector {
  const { start, end, startSide, endSide } = resolved;
  const dist = Math.hypot(end.x - start.x, end.y - start.y);
  const effectiveClearance = Math.min(clearance, Math.max(8, dist * 0.45));

  const p0 = axisStubPoint(start, startSide, effectiveClearance);
  const p1 = axisStubPoint(end, endSide, effectiveClearance);
  const startAxisNormal = sideAxisNormal(startSide);
  const endAxisNormal = sideAxisNormal(endSide);

  const obstacles: Rect[] = [];
  if (sourceBounds) {
    obstacles.push(expandRect(sourceBounds, OBSTACLE_MARGIN));
  }
  if (targetBounds) {
    obstacles.push(expandRect(targetBounds, OBSTACLE_MARGIN));
  }

  // Straight shortcut when opposing endpoints align cleanly on the same axis.
  const alignedHorizontally =
    Math.abs(start.y - end.y) <= 1 &&
    ((startSide === "right" && endSide === "left" && start.x < end.x) ||
      (startSide === "left" && endSide === "right" && start.x > end.x));
  const alignedVertically =
    Math.abs(start.x - end.x) <= 1 &&
    ((startSide === "bottom" && endSide === "top" && start.y < end.y) ||
      (startSide === "top" && endSide === "bottom" && start.y > end.y));

  if (alignedHorizontally || alignedVertically) {
    const pts = [start, end];
    return {
      routeType: "orthogonal",
      path: `M ${roundCoord(start.x)} ${roundCoord(start.y)} L ${roundCoord(end.x)} ${roundCoord(end.y)}`,
      points: pts,
      bounds: makeBoundsFromPoints(pts),
      labelPoint: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 },
    };
  }

  const midX = (p0.x + p1.x) / 2;
  const midY = (p0.y + p1.y) / 2;

  const candidatePaths: Point[][] = [
    // 1-bend L-shapes
    [start, p0, { x: p1.x, y: p0.y }, p1, end],
    [start, p0, { x: p0.x, y: p1.y }, p1, end],
    // 2-bend Z-shapes
    [start, p0, { x: midX, y: p0.y }, { x: midX, y: p1.y }, p1, end],
    [start, p0, { x: p0.x, y: midY }, { x: p1.x, y: midY }, p1, end],
    // Direct L-shape without extra stub when unobstructed
    [start, { x: end.x, y: start.y }, end],
    [start, { x: start.x, y: end.y }, end],
  ];

  // Outer perimeter detour U-routes around both connected objects when needed.
  const envelope = getRectBounds(
    [
      ...(sourceBounds ? [sourceBounds] : []),
      ...(targetBounds ? [targetBounds] : []),
      { x: p0.x, y: p0.y, width: 1, height: 1 },
      { x: p1.x, y: p1.y, width: 1, height: 1 },
    ],
  );
  if (envelope) {
    const topY = envelope.y - clearance;
    const bottomY = envelope.y + envelope.height + clearance;
    const leftX = envelope.x - clearance;
    const rightX = envelope.x + envelope.width + clearance;
    candidatePaths.push(
      [start, p0, { x: p0.x, y: topY }, { x: p1.x, y: topY }, p1, end],
      [start, p0, { x: p0.x, y: bottomY }, { x: p1.x, y: bottomY }, p1, end],
      [start, p0, { x: leftX, y: p0.y }, { x: leftX, y: p1.y }, p1, end],
      [start, p0, { x: rightX, y: p0.y }, { x: rightX, y: p1.y }, p1, end],
    );
  }

  let bestPoints = collapsePolyline(candidatePaths[0]!);
  let bestScore = Infinity;

  for (const raw of candidatePaths) {
    const pts = collapsePolyline(raw);
    if (pts.length < 2) {
      continue;
    }
    const hits = countObstacleHits(pts, obstacles);
    const alignedStart = isOutwardAligned(pts[0]!, pts[1]!, startAxisNormal);
    const alignedEnd = isOutwardAligned(pts[pts.length - 1]!, pts[pts.length - 2]!, endAxisNormal);
    const bends = Math.max(0, pts.length - 2);
    const length = computePolylineLength(pts);

    // Strictly penalize cutting through shapes and backtracking into boundary normals.
    const score =
      hits * 1_000_000 +
      (alignedStart ? 0 : 100_000) +
      (alignedEnd ? 0 : 100_000) +
      bends * 80 +
      length;

    if (score < bestScore) {
      bestScore = score;
      bestPoints = pts;
    }
  }

  return {
    routeType: "orthogonal",
    path: buildRoundedOrthogonalPath(bestPoints, cornerRadius),
    points: bestPoints,
    bounds: makeBoundsFromPoints(bestPoints),
    labelPoint: getMidpointOfPolyline(bestPoints),
  };
}

function evalCubicBezier(p0: Point, c1: Point, c2: Point, p3: Point, t: number): Point {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return {
    x: mt2 * mt * p0.x + 3 * mt2 * t * c1.x + 3 * mt * t2 * c2.x + t2 * t * p3.x,
    y: mt2 * mt * p0.y + 3 * mt2 * t * c1.y + 3 * mt * t2 * c2.y + t2 * t * p3.y,
  };
}

function routeCurved(resolved: ResolvedConnectorEndpoints): RoutedConnector {
  const { start, end, startNormal, endNormal } = resolved;
  const dist = Math.hypot(end.x - start.x, end.y - start.y);
  const handleLen = clamp(dist * 0.45, 32, 160);

  const c1: Point = {
    x: start.x + startNormal.x * handleLen,
    y: start.y + startNormal.y * handleLen,
  };
  const c2: Point = {
    x: end.x + endNormal.x * handleLen,
    y: end.y + endNormal.y * handleLen,
  };

  const samples: Point[] = [];
  const sampleCount = 16;
  for (let i = 0; i <= sampleCount; i += 1) {
    samples.push(evalCubicBezier(start, c1, c2, end, i / sampleCount));
  }

  const path = `M ${roundCoord(start.x)} ${roundCoord(start.y)} C ${roundCoord(c1.x)} ${roundCoord(c1.y)} ${roundCoord(c2.x)} ${roundCoord(c2.y)} ${roundCoord(end.x)} ${roundCoord(end.y)}`;

  return {
    routeType: "curved",
    path,
    points: samples,
    bounds: makeBoundsFromPoints(samples),
    labelPoint: evalCubicBezier(start, c1, c2, end, 0.5),
  };
}

/**
 * Generates an SVG path, tight bounding rect, and midpoint label position for a
 * resolved connector using straight, orthogonal (elbow), or curved routing.
 */
export function routeConnector(
  resolved: ResolvedConnectorEndpoints,
  options?: ConnectorRouteOptions,
): RoutedConnector {
  const routeType = options?.routeType ?? "straight";
  const clearance = options?.clearance ?? CONNECTOR_ROUTE_CLEARANCE;
  const cornerRadius = options?.cornerRadius ?? CONNECTOR_CORNER_RADIUS;

  if (routeType === "orthogonal") {
    return routeOrthogonal(
      resolved,
      options?.sourceBounds,
      options?.targetBounds,
      clearance,
      cornerRadius,
    );
  }

  if (routeType === "curved") {
    return routeCurved(resolved);
  }

  const { start, end } = resolved;
  const pts = [start, end];
  return {
    routeType: "straight",
    path: `M ${roundCoord(start.x)} ${roundCoord(start.y)} L ${roundCoord(end.x)} ${roundCoord(end.y)}`,
    points: pts,
    bounds: makeBoundsFromPoints(pts),
    labelPoint: {
      x: (start.x + end.x) / 2,
      y: (start.y + end.y) / 2,
    },
  };
}
