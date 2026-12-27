import type { BoardObjectUpdateEntry } from "./board-store.js";
import { clamp, getRectCenter } from "./geometry.js";
import type { Point, Rect } from "./geometry.js";
import {
  CONNECTOR_CARDINAL_SNAP_PX,
  CONNECTOR_SNAP_THRESHOLD_PX,
  ROUNDED_RECT_CORNER_RADIUS,
} from "./object-defaults.js";
import { routeConnector } from "./connector-routing.js";
import type {
  BoardObject,
  ConnectorAnchor,
  ConnectorAnchorSide,
  ConnectorObject,
  ShapeKind,
} from "./types.js";

const EPSILON = 1e-6;
const CHANGE_EPSILON = 0.01;
const DEG_TO_RAD = Math.PI / 180;

export interface ObjectShapeGeometry {
  readonly shapeKind: ShapeKind;
  readonly center: Point;
  readonly width: number;
  readonly height: number;
  readonly halfWidth: number;
  readonly halfHeight: number;
  readonly cornerRadius: number;
  readonly rotationRad: number;
}

export interface BoundaryHit {
  readonly point: Point;
  readonly normal: Point;
  readonly side: ConnectorAnchorSide;
  readonly anchor: ConnectorAnchor;
}

export interface CardinalAttachmentPoint extends BoundaryHit {
  readonly side: ConnectorAnchorSide;
}

export interface AttachmentTarget extends BoundaryHit {
  readonly objectId: string;
  readonly object: BoardObject;
  readonly isInside: boolean;
  readonly isCardinalSnap: boolean;
  readonly distance: number;
}

export interface FindAttachmentTargetOptions {
  readonly thresholdWorld: number;
  readonly cardinalSnapWorld?: number;
  readonly excludeIds?: ReadonlySet<string> | readonly string[];
  readonly includeFrames?: boolean;
}

export interface ResolvedConnectorEndpoints {
  readonly start: Point;
  readonly end: Point;
  readonly startNormal: Point;
  readonly endNormal: Point;
  readonly startSide: ConnectorAnchorSide;
  readonly endSide: ConnectorAnchorSide;
  readonly sourceObject: BoardObject | null;
  readonly targetObject: BoardObject | null;
  readonly sourceResolved: boolean;
  readonly targetResolved: boolean;
}

/**
 * Returns true when an object type can receive connector attachments.
 * Frames are excluded by default so connectors attach cleanly to child shapes.
 */
export function isConnectableObject(object: BoardObject, includeFrames = false): boolean {
  if (object.type === "connector") {
    return false;
  }
  if (object.type === "frame" && !includeFrames) {
    return false;
  }
  return true;
}

/**
 * Returns an object's clockwise rotation angle in radians around its center.
 */
export function getObjectRotationRadians(object: BoardObject): number {
  if (object.type === "sticky_note" && typeof object.rotation === "number" && Number.isFinite(object.rotation)) {
    return object.rotation * DEG_TO_RAD;
  }
  const maybeRotation = (object as { rotation?: unknown }).rotation;
  if (typeof maybeRotation === "number" && Number.isFinite(maybeRotation)) {
    return maybeRotation * DEG_TO_RAD;
  }
  return 0;
}

/**
 * Extracts normalized geometric shape descriptors for any non-connector board object.
 */
export function getObjectShapeGeometry(object: BoardObject): ObjectShapeGeometry {
  const halfWidth = Math.max(0.5, object.width / 2);
  const halfHeight = Math.max(0.5, object.height / 2);
  const shapeKind: ShapeKind = object.type === "shape" ? object.shapeKind : "rectangle";
  const cornerRadius =
    shapeKind === "rounded_rectangle"
      ? Math.min(ROUNDED_RECT_CORNER_RADIUS, halfWidth, halfHeight)
      : 0;
  return {
    shapeKind,
    center: getRectCenter({ x: object.x, y: object.y, width: object.width, height: object.height }),
    width: Math.max(1, object.width),
    height: Math.max(1, object.height),
    halfWidth,
    halfHeight,
    cornerRadius,
    rotationRad: getObjectRotationRadians(object),
  };
}

function rotateVec(vec: Point, rad: number): Point {
  if (Math.abs(rad) < EPSILON) {
    return { x: vec.x, y: vec.y };
  }
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: vec.x * cos - vec.y * sin,
    y: vec.x * sin + vec.y * cos,
  };
}

function worldToLocal(worldPoint: Point, geom: ObjectShapeGeometry): Point {
  const dx = worldPoint.x - geom.center.x;
  const dy = worldPoint.y - geom.center.y;
  return rotateVec({ x: dx, y: dy }, -geom.rotationRad);
}

function localToWorld(localPoint: Point, geom: ObjectShapeGeometry): Point {
  const rotated = rotateVec(localPoint, geom.rotationRad);
  return {
    x: geom.center.x + rotated.x,
    y: geom.center.y + rotated.y,
  };
}

function normalizeVec(vec: Point, fallback: Point = { x: 1, y: 0 }): Point {
  const len = Math.hypot(vec.x, vec.y);
  if (len < EPSILON) {
    return { x: fallback.x, y: fallback.y };
  }
  return { x: vec.x / len, y: vec.y / len };
}

export function getSideNormal(side: ConnectorAnchorSide): Point {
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

export function getDominantSide(normal: Point): ConnectorAnchorSide {
  if (Math.abs(normal.x) >= Math.abs(normal.y)) {
    return normal.x >= 0 ? "right" : "left";
  }
  return normal.y >= 0 ? "bottom" : "top";
}

function localPointToAnchor(
  local: Point,
  geom: ObjectShapeGeometry,
  mode: "auto" | "fixed",
  side: ConnectorAnchorSide,
): ConnectorAnchor {
  return {
    mode,
    rx: clamp((local.x + geom.halfWidth) / geom.width, 0, 1),
    ry: clamp((local.y + geom.halfHeight) / geom.height, 0, 1),
    side,
  };
}

function anchorToLocalPoint(anchor: ConnectorAnchor, geom: ObjectShapeGeometry): Point {
  return {
    x: clamp(anchor.rx, 0, 1) * geom.width - geom.halfWidth,
    y: clamp(anchor.ry, 0, 1) * geom.height - geom.halfHeight,
  };
}

function buildBoundaryHit(
  localPoint: Point,
  localNormal: Point,
  geom: ObjectShapeGeometry,
  mode: "auto" | "fixed",
): BoundaryHit {
  const unitLocalNormal = normalizeVec(localNormal);
  const worldNormal = normalizeVec(rotateVec(unitLocalNormal, geom.rotationRad));
  const side = getDominantSide(worldNormal);
  const localSide = getDominantSide(unitLocalNormal);
  return {
    point: localToWorld(localPoint, geom),
    normal: worldNormal,
    side,
    anchor: localPointToAnchor(localPoint, geom, mode, localSide),
  };
}

function isLocalPointInside(local: Point, geom: ObjectShapeGeometry): boolean {
  const ax = Math.abs(local.x);
  const ay = Math.abs(local.y);
  const { halfWidth: hw, halfHeight: hh, cornerRadius: r } = geom;

  switch (geom.shapeKind) {
    case "rectangle":
      return ax <= hw + EPSILON && ay <= hh + EPSILON;

    case "rounded_rectangle": {
      if (ax > hw + EPSILON || ay > hh + EPSILON) {
        return false;
      }
      const ix = hw - r;
      const iy = hh - r;
      if (ax <= ix || ay <= iy) {
        return true;
      }
      const cx = ax - ix;
      const cy = ay - iy;
      return cx * cx + cy * cy <= r * r + EPSILON;
    }

    case "ellipse": {
      const nx = local.x / hw;
      const ny = local.y / hh;
      return nx * nx + ny * ny <= 1 + EPSILON;
    }

    case "diamond":
      return ax / hw + ay / hh <= 1 + EPSILON;
  }
}

/**
 * Returns true when a world-space point lies inside or on an object's true geometric boundary
 * (accounting for ellipses, diamonds, rounded corners, and rotation).
 */
export function isPointInsideObject(worldPoint: Point, object: BoardObject): boolean {
  const geom = getObjectShapeGeometry(object);
  const local = worldToLocal(worldPoint, geom);
  return isLocalPointInside(local, geom);
}

function intersectRayLocal(
  dx: number,
  dy: number,
  geom: ObjectShapeGeometry,
): { point: Point; normal: Point } {
  const { halfWidth: hw, halfHeight: hh, cornerRadius: r, shapeKind } = geom;
  const len = Math.hypot(dx, dy);
  const ux = len > EPSILON ? dx / len : 1;
  const uy = len > EPSILON ? dy / len : 0;

  switch (shapeKind) {
    case "rectangle": {
      const tx = Math.abs(ux) > EPSILON ? hw / Math.abs(ux) : Infinity;
      const ty = Math.abs(uy) > EPSILON ? hh / Math.abs(uy) : Infinity;
      const t = Math.min(tx, ty);
      const px = ux * t;
      const py = uy * t;
      const normal: Point =
        tx <= ty ? { x: ux >= 0 ? 1 : -1, y: 0 } : { x: 0, y: uy >= 0 ? 1 : -1 };
      return { point: { x: px, y: py }, normal };
    }

    case "rounded_rectangle": {
      const tx = Math.abs(ux) > EPSILON ? hw / Math.abs(ux) : Infinity;
      const ty = Math.abs(uy) > EPSILON ? hh / Math.abs(uy) : Infinity;
      const rectT = Math.min(tx, ty);
      const rx = ux * rectT;
      const ry = uy * rectT;
      const ix = hw - r;
      const iy = hh - r;

      if (r > EPSILON && Math.abs(rx) > ix && Math.abs(ry) > iy) {
        const cx = rx >= 0 ? ix : -ix;
        const cy = ry >= 0 ? iy : -iy;
        // Solve |(t * u) - c|^2 = r^2 with |u| = 1
        const b = -2 * (ux * cx + uy * cy);
        const c = cx * cx + cy * cy - r * r;
        const disc = Math.max(0, b * b - 4 * c);
        const t = (-b + Math.sqrt(disc)) / 2;
        const px = ux * t;
        const py = uy * t;
        return {
          point: { x: px, y: py },
          normal: normalizeVec({ x: px - cx, y: py - cy }, { x: ux, y: uy }),
        };
      }

      const normal: Point =
        tx <= ty ? { x: ux >= 0 ? 1 : -1, y: 0 } : { x: 0, y: uy >= 0 ? 1 : -1 };
      return { point: { x: rx, y: ry }, normal };
    }

    case "ellipse": {
      const denom = Math.hypot(ux / hw, uy / hh);
      const t = denom > EPSILON ? 1 / denom : hw;
      const px = ux * t;
      const py = uy * t;
      const grad = { x: px / (hw * hw), y: py / (hh * hh) };
      return {
        point: { x: px, y: py },
        normal: normalizeVec(grad, { x: ux, y: uy }),
      };
    }

    case "diamond": {
      const denom = Math.abs(ux) / hw + Math.abs(uy) / hh;
      const t = denom > EPSILON ? 1 / denom : hw;
      const px = ux * t;
      const py = uy * t;
      const sx = Math.abs(px) > EPSILON ? (px > 0 ? 1 : -1) : ux >= 0 ? 1 : -1;
      const sy = Math.abs(py) > EPSILON ? (py > 0 ? 1 : -1) : uy >= 0 ? 1 : -1;
      return {
        point: { x: px, y: py },
        normal: normalizeVec({ x: sx / hw, y: sy / hh }, { x: ux, y: uy }),
      };
    }
  }
}

/**
 * Intersects a ray originating at the object's center pointing toward `towardWorld`
 * with the object's exact geometric boundary (rectangle, rounded rect, ellipse, or diamond).
 */
export function intersectRayWithObjectBoundary(
  object: BoardObject,
  towardWorld: Point,
  fallbackSide: ConnectorAnchorSide = "right",
  mode: "auto" | "fixed" = "auto",
): BoundaryHit {
  const geom = getObjectShapeGeometry(object);
  const localTarget = worldToLocal(towardWorld, geom);
  let dx = localTarget.x;
  let dy = localTarget.y;
  if (Math.hypot(dx, dy) < EPSILON) {
    const fallbackWorld = getSideNormal(fallbackSide);
    const fallbackLocal = rotateVec(fallbackWorld, -geom.rotationRad);
    dx = fallbackLocal.x;
    dy = fallbackLocal.y;
  }
  const hit = intersectRayLocal(dx, dy, geom);
  return buildBoundaryHit(hit.point, hit.normal, geom, mode);
}

function closestPointOnSegment(point: Point, a: Point, b: Point): { point: Point; distSq: number } {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abLenSq = abx * abx + aby * aby;
  const t = abLenSq > EPSILON ? clamp(((point.x - a.x) * abx + (point.y - a.y) * aby) / abLenSq, 0, 1) : 0;
  const px = a.x + abx * t;
  const py = a.y + aby * t;
  const dx = point.x - px;
  const dy = point.y - py;
  return { point: { x: px, y: py }, distSq: dx * dx + dy * dy };
}

function nearestLocalOnRectangle(
  lx: number,
  ly: number,
  hw: number,
  hh: number,
): { point: Point; normal: Point } {
  const inside = Math.abs(lx) <= hw && Math.abs(ly) <= hh;
  if (!inside) {
    const px = clamp(lx, -hw, hw);
    const py = clamp(ly, -hh, hh);
    const dx = lx - px;
    const dy = ly - py;
    return {
      point: { x: px, y: py },
      normal: normalizeVec({ x: dx, y: dy }, { x: px >= 0 ? 1 : -1, y: 0 }),
    };
  }

  const distRight = hw - lx;
  const distLeft = lx + hw;
  const distBottom = hh - ly;
  const distTop = ly + hh;
  const minDist = Math.min(distRight, distLeft, distBottom, distTop);

  if (minDist === distRight) {
    return { point: { x: hw, y: ly }, normal: { x: 1, y: 0 } };
  }
  if (minDist === distLeft) {
    return { point: { x: -hw, y: ly }, normal: { x: -1, y: 0 } };
  }
  if (minDist === distBottom) {
    return { point: { x: lx, y: hh }, normal: { x: 0, y: 1 } };
  }
  return { point: { x: lx, y: -hh }, normal: { x: 0, y: -1 } };
}

function nearestLocalOnEllipse(
  lx: number,
  ly: number,
  a: number,
  b: number,
): { point: Point; normal: Point } {
  const sx = lx < 0 ? -1 : 1;
  const sy = ly < 0 ? -1 : 1;
  const px = Math.abs(lx);
  const py = Math.abs(ly);

  if (Math.abs(a - b) < EPSILON) {
    const len = Math.hypot(px, py);
    if (len < EPSILON) {
      return { point: { x: sx * a, y: 0 }, normal: { x: sx, y: 0 } };
    }
    const nx = (sx * px) / len;
    const ny = (sy * py) / len;
    return { point: { x: nx * a, y: ny * a }, normal: { x: nx, y: ny } };
  }

  // Evolute-based fixed-point iteration for high-precision closest point on ellipse.
  let tx = Math.SQRT1_2;
  let ty = Math.SQRT1_2;
  const a2 = a * a;
  const b2 = b * b;

  for (let i = 0; i < 8; i += 1) {
    const x = a * tx;
    const y = b * ty;
    const ex = ((a2 - b2) * tx * tx * tx) / a;
    const ey = ((b2 - a2) * ty * ty * ty) / b;
    const rx = x - ex;
    const ry = y - ey;
    const qx = px - ex;
    const qy = py - ey;
    const r = Math.hypot(rx, ry);
    const q = Math.hypot(qx, qy);
    if (q < EPSILON) {
      break;
    }
    let nextTx = clamp(((qx * r) / q + ex) / a, 0, 1);
    let nextTy = clamp(((qy * r) / q + ey) / b, 0, 1);
    const tLen = Math.hypot(nextTx, nextTy);
    if (tLen < EPSILON) {
      break;
    }
    nextTx /= tLen;
    nextTy /= tLen;
    tx = nextTx;
    ty = nextTy;
  }

  // Compare converged point with axis extrema to guard against evolute stationary points.
  const candidates: Point[] = [
    { x: a * tx, y: b * ty },
    { x: a, y: 0 },
    { x: 0, y: b },
  ];

  let best = candidates[0]!;
  let bestDistSq = Infinity;
  for (const cand of candidates) {
    const dSq = (cand.x - px) * (cand.x - px) + (cand.y - py) * (cand.y - py);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      best = cand;
    }
  }

  const finalX = sx * best.x;
  const finalY = sy * best.y;
  const grad = { x: finalX / a2, y: finalY / b2 };
  return {
    point: { x: finalX, y: finalY },
    normal: normalizeVec(grad, { x: sx, y: 0 }),
  };
}

function nearestLocalOnBoundary(
  local: Point,
  geom: ObjectShapeGeometry,
): { point: Point; normal: Point } {
  const { halfWidth: hw, halfHeight: hh, cornerRadius: r, shapeKind } = geom;

  switch (shapeKind) {
    case "rectangle":
      return nearestLocalOnRectangle(local.x, local.y, hw, hh);

    case "rounded_rectangle": {
      if (r <= EPSILON) {
        return nearestLocalOnRectangle(local.x, local.y, hw, hh);
      }
      const ix = hw - r;
      const iy = hh - r;
      const ax = Math.abs(local.x);
      const ay = Math.abs(local.y);

      if (ax > ix && ay > iy) {
        const sx = local.x < 0 ? -1 : 1;
        const sy = local.y < 0 ? -1 : 1;
        const ux = ax - ix;
        const uy = ay - iy;
        const len = Math.hypot(ux, uy);
        const dirX = len > EPSILON ? ux / len : Math.SQRT1_2;
        const dirY = len > EPSILON ? uy / len : Math.SQRT1_2;
        return {
          point: { x: sx * (ix + dirX * r), y: sy * (iy + dirY * r) },
          normal: { x: sx * dirX, y: sy * dirY },
        };
      }

      return nearestLocalOnRectangle(local.x, local.y, hw, hh);
    }

    case "ellipse":
      return nearestLocalOnEllipse(local.x, local.y, hw, hh);

    case "diamond": {
      const top: Point = { x: 0, y: -hh };
      const right: Point = { x: hw, y: 0 };
      const bottom: Point = { x: 0, y: hh };
      const left: Point = { x: -hw, y: 0 };

      const edges: readonly { a: Point; b: Point; normal: Point }[] = [
        { a: top, b: right, normal: normalizeVec({ x: 1 / hw, y: -1 / hh }) },
        { a: right, b: bottom, normal: normalizeVec({ x: 1 / hw, y: 1 / hh }) },
        { a: bottom, b: left, normal: normalizeVec({ x: -1 / hw, y: 1 / hh }) },
        { a: left, b: top, normal: normalizeVec({ x: -1 / hw, y: -1 / hh }) },
      ];

      let bestPoint = edges[0]!.a;
      let bestNormal = edges[0]!.normal;
      let bestDistSq = Infinity;

      for (const edge of edges) {
        const res = closestPointOnSegment(local, edge.a, edge.b);
        if (res.distSq < bestDistSq) {
          bestDistSq = res.distSq;
          bestPoint = res.point;
          bestNormal = edge.normal;
        }
      }

      return { point: bestPoint, normal: bestNormal };
    }
  }
}

/**
 * Returns the 4 cardinal attachment ports (top, right, bottom, left) lying on the
 * object's exact geometric boundary in world coordinates.
 */
export function getCardinalAttachmentPoints(object: BoardObject): readonly CardinalAttachmentPoint[] {
  const geom = getObjectShapeGeometry(object);
  const specs: readonly { side: ConnectorAnchorSide; local: Point; normal: Point }[] = [
    { side: "top", local: { x: 0, y: -geom.halfHeight }, normal: { x: 0, y: -1 } },
    { side: "right", local: { x: geom.halfWidth, y: 0 }, normal: { x: 1, y: 0 } },
    { side: "bottom", local: { x: 0, y: geom.halfHeight }, normal: { x: 0, y: 1 } },
    { side: "left", local: { x: -geom.halfWidth, y: 0 }, normal: { x: -1, y: 0 } },
  ];

  return specs.map((spec) => ({
    side: spec.side,
    point: localToWorld(spec.local, geom),
    normal: normalizeVec(rotateVec(spec.normal, geom.rotationRad)),
    anchor: localPointToAnchor(spec.local, geom, "fixed", spec.side),
  }));
}

/**
 * Projects any world-space point onto the nearest point on an object's exact boundary,
 * optionally snapping onto one of the 4 cardinal attachment ports when within range.
 */
export function getNearestBoundaryPoint(
  object: BoardObject,
  worldPoint: Point,
  cardinalSnapWorld = 0,
): { hit: BoundaryHit; isCardinalSnap: boolean; distance: number; isInside: boolean } {
  const geom = getObjectShapeGeometry(object);
  const local = worldToLocal(worldPoint, geom);
  const isInside = isLocalPointInside(local, geom);

  if (cardinalSnapWorld > 0) {
    const cardinals = getCardinalAttachmentPoints(object);
    let bestPort: CardinalAttachmentPoint | null = null;
    let bestPortDist = Infinity;
    for (const port of cardinals) {
      const dist = Math.hypot(worldPoint.x - port.point.x, worldPoint.y - port.point.y);
      if (dist <= cardinalSnapWorld && dist < bestPortDist) {
        bestPortDist = dist;
        bestPort = port;
      }
    }
    if (bestPort) {
      return {
        hit: {
          point: bestPort.point,
          normal: bestPort.normal,
          side: bestPort.side,
          anchor: bestPort.anchor,
        },
        isCardinalSnap: true,
        distance: bestPortDist,
        isInside,
      };
    }
  }

  const nearest = nearestLocalOnBoundary(local, geom);
  const hit = buildBoundaryHit(nearest.point, nearest.normal, geom, "fixed");
  const distance = Math.hypot(worldPoint.x - hit.point.x, worldPoint.y - hit.point.y);

  return {
    hit,
    isCardinalSnap: false,
    distance,
    isInside,
  };
}

/**
 * Computes the best attachment target near or under `worldPoint`, prioritizing
 * the topmost containing object when overlapping, or the closest boundary within
 * `thresholdWorld` when hovering near shapes.
 */
export function findBestAttachmentTarget(
  worldPoint: Point,
  objects: readonly BoardObject[],
  options: FindAttachmentTargetOptions,
): AttachmentTarget | null {
  const thresholdWorld = Math.max(0, options.thresholdWorld);
  const cardinalSnapWorld = options.cardinalSnapWorld ?? 0;
  const excludeSet =
    options.excludeIds === undefined
      ? null
      : options.excludeIds instanceof Set
        ? options.excludeIds
        : new Set(options.excludeIds);

  let bestInside: AttachmentTarget | null = null;
  let bestOutside: AttachmentTarget | null = null;

  for (const object of objects) {
    if (!isConnectableObject(object, options.includeFrames)) {
      continue;
    }
    if (excludeSet?.has(object.id)) {
      continue;
    }

    // Cheap conservative bounding-box reject before exact boundary/evolute math.
    const halfW = Math.max(0.5, object.width / 2);
    const halfH = Math.max(0.5, object.height / 2);
    const cx = object.x + halfW;
    const cy = object.y + halfH;
    const rotationRad = getObjectRotationRadians(object);
    let rejectHalfW = halfW;
    let rejectHalfH = halfH;
    if (Math.abs(rotationRad) > EPSILON) {
      const radius = Math.hypot(halfW, halfH);
      rejectHalfW = radius;
      rejectHalfH = radius;
    }
    const dxBox = Math.max(0, Math.abs(worldPoint.x - cx) - rejectHalfW);
    const dyBox = Math.max(0, Math.abs(worldPoint.y - cy) - rejectHalfH);
    const rejectLimit = thresholdWorld + cardinalSnapWorld + 1;
    if (dxBox * dxBox + dyBox * dyBox > rejectLimit * rejectLimit) {
      continue;
    }

    const projected = getNearestBoundaryPoint(object, worldPoint, cardinalSnapWorld);
    if (projected.isInside) {
      const candidate: AttachmentTarget = {
        objectId: object.id,
        object,
        point: projected.hit.point,
        normal: projected.hit.normal,
        side: projected.hit.side,
        anchor: projected.hit.anchor,
        isInside: true,
        isCardinalSnap: projected.isCardinalSnap,
        distance: projected.distance,
      };
      if (
        !bestInside ||
        object.zIndex > bestInside.object.zIndex ||
        (object.zIndex === bestInside.object.zIndex && candidate.distance < bestInside.distance)
      ) {
        bestInside = candidate;
      }
      continue;
    }

    if (projected.distance <= thresholdWorld) {
      const candidate: AttachmentTarget = {
        objectId: object.id,
        object,
        point: projected.hit.point,
        normal: projected.hit.normal,
        side: projected.hit.side,
        anchor: projected.hit.anchor,
        isInside: false,
        isCardinalSnap: projected.isCardinalSnap,
        distance: projected.distance,
      };
      if (
        !bestOutside ||
        candidate.distance < bestOutside.distance - CHANGE_EPSILON ||
        (Math.abs(candidate.distance - bestOutside.distance) <= CHANGE_EPSILON &&
          object.zIndex > bestOutside.object.zIndex)
      ) {
        bestOutside = candidate;
      }
    }
  }

  // If the cursor is outside every shape, snap to the nearest boundary within threshold.
  if (!bestInside) {
    return bestOutside;
  }

  // When inside an object, let a cardinal port snap on the topmost object win immediately,
  // and only prefer an outside object if it sits strictly closer and has higher zIndex.
  if (
    bestOutside &&
    bestOutside.isCardinalSnap &&
    !bestInside.isCardinalSnap &&
    bestOutside.object.zIndex >= bestInside.object.zIndex
  ) {
    return bestOutside;
  }

  return bestInside;
}

/**
 * Returns the zoom-independent default snap thresholds in world units.
 */
export function getConnectorSnapThresholds(zoom: number): {
  thresholdWorld: number;
  cardinalSnapWorld: number;
} {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? Math.max(zoom, 0.05) : 1;
  return {
    thresholdWorld: CONNECTOR_SNAP_THRESHOLD_PX / safeZoom,
    cardinalSnapWorld: CONNECTOR_CARDINAL_SNAP_PX / safeZoom,
  };
}

/**
 * Determines the anchor to store when dropping a connector endpoint onto a target:
 * snapping to a cardinal port or boundary edge pins a `fixed` normalized anchor,
 * while dropping inside a shape's interior uses `auto` dynamic side selection.
 */
export function resolveAnchorFromTarget(
  target: AttachmentTarget,
  cardinalSnapWorld: number,
  edgePinBandWorld: number = Math.max(12, cardinalSnapWorld * 1.4),
): ConnectorAnchor {
  if (target.isCardinalSnap || !target.isInside || target.distance <= edgePinBandWorld) {
    return {
      mode: "fixed",
      rx: target.anchor.rx,
      ry: target.anchor.ry,
      ...(target.anchor.side ? { side: target.anchor.side } : {}),
    };
  }
  return {
    mode: "auto",
    rx: target.anchor.rx,
    ry: target.anchor.ry,
    ...(target.anchor.side ? { side: target.anchor.side } : {}),
  };
}

function resolveFixedAnchorOnObject(object: BoardObject, anchor: ConnectorAnchor): BoundaryHit {
  const geom = getObjectShapeGeometry(object);
  const local = anchorToLocalPoint(anchor, geom);
  const nearest = nearestLocalOnBoundary(local, geom);
  return buildBoundaryHit(nearest.point, nearest.normal, geom, "fixed");
}

function getObjectCenter(object: BoardObject): Point {
  return {
    x: object.x + object.width / 2,
    y: object.y + object.height / 2,
  };
}

/**
 * Resolves exact world-space start/end points, outward normals, and cardinal sides
 * for any connector (both anchored, single-ended, or free-floating).
 */
export function resolveConnectorEndpoints(
  connector: ConnectorObject,
  objectsById: ReadonlyMap<string, BoardObject>,
): ResolvedConnectorEndpoints {
  const rawSource = connector.sourceId ? objectsById.get(connector.sourceId) : undefined;
  const rawTarget = connector.targetId ? objectsById.get(connector.targetId) : undefined;
  const source = rawSource && rawSource.type !== "connector" ? rawSource : null;
  const target = rawTarget && rawTarget.type !== "connector" ? rawTarget : null;

  const startIsFixed = connector.startAnchor?.mode === "fixed" && connector.startAnchor !== undefined;
  const endIsFixed = connector.endAnchor?.mode === "fixed" && connector.endAnchor !== undefined;

  if (source && target) {
    const sourceCenter = getObjectCenter(source);
    const targetCenter = getObjectCenter(target);

    if (startIsFixed && endIsFixed) {
      const startHit = resolveFixedAnchorOnObject(source, connector.startAnchor!);
      const endHit = resolveFixedAnchorOnObject(target, connector.endAnchor!);
      return {
        start: startHit.point,
        end: endHit.point,
        startNormal: startHit.normal,
        endNormal: endHit.normal,
        startSide: startHit.side,
        endSide: endHit.side,
        sourceObject: source,
        targetObject: target,
        sourceResolved: true,
        targetResolved: true,
      };
    }

    if (startIsFixed) {
      const startHit = resolveFixedAnchorOnObject(source, connector.startAnchor!);
      const endHit = intersectRayWithObjectBoundary(target, startHit.point, "left", "auto");
      return {
        start: startHit.point,
        end: endHit.point,
        startNormal: startHit.normal,
        endNormal: endHit.normal,
        startSide: startHit.side,
        endSide: endHit.side,
        sourceObject: source,
        targetObject: target,
        sourceResolved: true,
        targetResolved: true,
      };
    }

    if (endIsFixed) {
      const endHit = resolveFixedAnchorOnObject(target, connector.endAnchor!);
      const startHit = intersectRayWithObjectBoundary(source, endHit.point, "right", "auto");
      return {
        start: startHit.point,
        end: endHit.point,
        startNormal: startHit.normal,
        endNormal: endHit.normal,
        startSide: startHit.side,
        endSide: endHit.side,
        sourceObject: source,
        targetObject: target,
        sourceResolved: true,
        targetResolved: true,
      };
    }

    // Both auto: ray-cast from each center toward the opposite center.
    const dx = targetCenter.x - sourceCenter.x;
    const dy = targetCenter.y - sourceCenter.y;
    const fallbackStartSide: ConnectorAnchorSide =
      Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? "right" : "left") : dy >= 0 ? "bottom" : "top";
    const fallbackEndSide: ConnectorAnchorSide =
      fallbackStartSide === "right"
        ? "left"
        : fallbackStartSide === "left"
          ? "right"
          : fallbackStartSide === "bottom"
            ? "top"
            : "bottom";

    const startHit = intersectRayWithObjectBoundary(source, targetCenter, fallbackStartSide, "auto");
    const endHit = intersectRayWithObjectBoundary(target, sourceCenter, fallbackEndSide, "auto");

    return {
      start: startHit.point,
      end: endHit.point,
      startNormal: startHit.normal,
      endNormal: endHit.normal,
      startSide: startHit.side,
      endSide: endHit.side,
      sourceObject: source,
      targetObject: target,
      sourceResolved: true,
      targetResolved: true,
    };
  }

  if (source) {
    const endPoint = { x: connector.end.x, y: connector.end.y };
    const startHit = startIsFixed
      ? resolveFixedAnchorOnObject(source, connector.startAnchor!)
      : intersectRayWithObjectBoundary(source, endPoint, "right", "auto");
    const endNormal = normalizeVec(
      { x: startHit.point.x - endPoint.x, y: startHit.point.y - endPoint.y },
      { x: -startHit.normal.x, y: -startHit.normal.y },
    );
    return {
      start: startHit.point,
      end: endPoint,
      startNormal: startHit.normal,
      endNormal,
      startSide: startHit.side,
      endSide: getDominantSide(endNormal),
      sourceObject: source,
      targetObject: null,
      sourceResolved: true,
      targetResolved: false,
    };
  }

  if (target) {
    const startPoint = { x: connector.start.x, y: connector.start.y };
    const endHit = endIsFixed
      ? resolveFixedAnchorOnObject(target, connector.endAnchor!)
      : intersectRayWithObjectBoundary(target, startPoint, "left", "auto");
    const startNormal = normalizeVec(
      { x: endHit.point.x - startPoint.x, y: endHit.point.y - startPoint.y },
      { x: -endHit.normal.x, y: -endHit.normal.y },
    );
    return {
      start: startPoint,
      end: endHit.point,
      startNormal,
      endNormal: endHit.normal,
      startSide: getDominantSide(startNormal),
      endSide: endHit.side,
      sourceObject: null,
      targetObject: target,
      sourceResolved: false,
      targetResolved: true,
    };
  }

  const startPoint = { x: connector.start.x, y: connector.start.y };
  const endPoint = { x: connector.end.x, y: connector.end.y };
  const forward = normalizeVec({ x: endPoint.x - startPoint.x, y: endPoint.y - startPoint.y }, { x: 1, y: 0 });
  const backward = { x: -forward.x, y: -forward.y };

  return {
    start: startPoint,
    end: endPoint,
    startNormal: forward,
    endNormal: backward,
    startSide: getDominantSide(forward),
    endSide: getDominantSide(backward),
    sourceObject: null,
    targetObject: null,
    sourceResolved: false,
    targetResolved: false,
  };
}

/**
 * Helper converting an object list into a lookup map for efficient batch connector resolution.
 */
export function buildObjectsByIdMap(objects: readonly BoardObject[]): Map<string, BoardObject> {
  const map = new Map<string, BoardObject>();
  for (const object of objects) {
    map.set(object.id, object);
  }
  return map;
}

/**
 * Returns the world-space bounding rect of an object or null if unavailable.
 */
export function getObjectRectOrUndefined(object: BoardObject | null): Rect | undefined {
  if (!object || object.type === "connector") {
    return undefined;
  }
  return {
    x: object.x,
    y: object.y,
    width: object.width,
    height: object.height,
  };
}

/**
 * Computes connector update entries only for connectors referencing at least one
 * ID in `affectedObjectIds`. Unrelated connectors are skipped completely.
 */
export function computeAttachedConnectorUpdates(
  objects: readonly BoardObject[],
  affectedObjectIds: ReadonlySet<string>,
  now: string = new Date().toISOString(),
  updatedObjectsById?: ReadonlyMap<string, BoardObject>,
): BoardObjectUpdateEntry[] {
  if (affectedObjectIds.size === 0) {
    return [];
  }

  const lookup = updatedObjectsById ?? buildObjectsByIdMap(objects);
  const updates: BoardObjectUpdateEntry[] = [];

  for (const object of objects) {
    if (object.type !== "connector") {
      continue;
    }
    const sourceAffected = Boolean(object.sourceId && affectedObjectIds.has(object.sourceId));
    const targetAffected = Boolean(object.targetId && affectedObjectIds.has(object.targetId));
    if (!sourceAffected && !targetAffected) {
      continue;
    }

    const resolved = resolveConnectorEndpoints(object, lookup);
    if (!resolved.sourceResolved && !resolved.targetResolved) {
      continue;
    }

    const routed = routeConnector(resolved, {
      routeType: object.routeType ?? "straight",
      sourceBounds: getObjectRectOrUndefined(resolved.sourceObject),
      targetBounds: getObjectRectOrUndefined(resolved.targetObject),
    });

    const changed =
      Math.abs(resolved.start.x - object.start.x) > CHANGE_EPSILON ||
      Math.abs(resolved.start.y - object.start.y) > CHANGE_EPSILON ||
      Math.abs(resolved.end.x - object.end.x) > CHANGE_EPSILON ||
      Math.abs(resolved.end.y - object.end.y) > CHANGE_EPSILON ||
      Math.abs(routed.bounds.x - object.x) > CHANGE_EPSILON ||
      Math.abs(routed.bounds.y - object.y) > CHANGE_EPSILON ||
      Math.abs(routed.bounds.width - object.width) > CHANGE_EPSILON ||
      Math.abs(routed.bounds.height - object.height) > CHANGE_EPSILON;

    if (!changed) {
      continue;
    }

    updates.push({
      id: object.id,
      patch: {
        start: resolved.start,
        end: resolved.end,
        x: routed.bounds.x,
        y: routed.bounds.y,
        width: routed.bounds.width,
        height: routed.bounds.height,
        updatedAt: now,
      },
    });
  }

  return updates;
}

/**
 * Computes connector patches detaching any endpoints referencing deleted objects,
 * while preserving the connector's last known world coordinates.
 */
export function computeDetachedConnectorUpdatesForDeletedIds(
  objects: readonly BoardObject[],
  deletedIds: ReadonlySet<string> | readonly string[],
  now: string = new Date().toISOString(),
): BoardObjectUpdateEntry[] {
  const deletedSet = deletedIds instanceof Set ? deletedIds : new Set(deletedIds);
  if (deletedSet.size === 0) {
    return [];
  }

  const updates: BoardObjectUpdateEntry[] = [];
  for (const object of objects) {
    if (object.type !== "connector" || deletedSet.has(object.id)) {
      continue;
    }
    const detachSource = Boolean(object.sourceId && deletedSet.has(object.sourceId));
    const detachTarget = Boolean(object.targetId && deletedSet.has(object.targetId));
    if (!detachSource && !detachTarget) {
      continue;
    }

    updates.push({
      id: object.id,
      patch: {
        ...(detachSource ? { sourceId: undefined, startAnchor: undefined } : {}),
        ...(detachTarget ? { targetId: undefined, endAnchor: undefined } : {}),
        updatedAt: now,
      },
    });
  }

  return updates;
}
