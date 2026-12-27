import type { Point, Rect, Size } from "./geometry.js";
import { SNAP_THRESHOLD_PX } from "./object-defaults.js";
import type { ResizeHandle } from "./object-interactions.js";
import { getBoardObjectBounds } from "./types.js";
import type { BoardObject } from "./types.js";

export interface SnapGuide {
  readonly axis: "vertical" | "horizontal";
  readonly position: number;
  readonly start: number;
  readonly end: number;
}

export interface MoveSnapResult {
  readonly deltaAdjustment: Point;
  readonly guides: readonly SnapGuide[];
}

export interface ResizeSnapResult {
  readonly rect: Rect;
  readonly guides: readonly SnapGuide[];
}

const GUIDE_OVERHANG_WORLD = 12;

/**
 * Converts a screen-pixel snap threshold into world units so snapping feels
 * consistent across zoom levels.
 */
export function getSnapThresholdWorld(
  zoom: number,
  thresholdPx: number = SNAP_THRESHOLD_PX,
): number {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? Math.max(zoom, 0.05) : 1;
  return thresholdPx / safeZoom;
}

/**
 * Collects snap reference rectangles from board objects, excluding the moving/resizing
 * IDs and connectors so alignment guides lock cleanly to boxes, notes, shapes, text, and frames.
 */
export function collectSnapCandidates(
  objects: readonly BoardObject[],
  excludedIds: ReadonlySet<string>,
): Rect[] {
  const candidates: Rect[] = [];
  for (const object of objects) {
    if (object.type === "connector" || excludedIds.has(object.id)) {
      continue;
    }
    candidates.push(getBoardObjectBounds(object));
  }
  return candidates;
}

interface AxisSnapCandidate {
  distance: number;
  adjustment: number;
  position: number;
  spanStart: number;
  spanEnd: number;
}

function getRectEdgesX(rect: Rect): readonly number[] {
  return [rect.x, rect.x + rect.width / 2, rect.x + rect.width];
}

function getRectEdgesY(rect: Rect): readonly number[] {
  return [rect.y, rect.y + rect.height / 2, rect.y + rect.height];
}

function mergeGuideSpan(
  existing: AxisSnapCandidate | null,
  next: AxisSnapCandidate,
  epsilon = 0.5,
): AxisSnapCandidate {
  if (!existing) {
    return next;
  }
  if (Math.abs(next.position - existing.position) <= epsilon && Math.abs(next.adjustment - existing.adjustment) <= epsilon) {
    return {
      ...existing,
      spanStart: Math.min(existing.spanStart, next.spanStart),
      spanEnd: Math.max(existing.spanEnd, next.spanEnd),
    };
  }
  return next.distance < existing.distance ? next : existing;
}

/**
 * Computes edge- and center-snapping adjustment and visual alignment guides
 * for a moving rectangle against stationary candidate rectangles.
 */
export function computeSnapForMove(
  movingRect: Rect,
  candidateRects: readonly Rect[],
  thresholdWorld: number,
): MoveSnapResult {
  if (candidateRects.length === 0 || thresholdWorld <= 0) {
    return { deltaAdjustment: { x: 0, y: 0 }, guides: [] };
  }

  const movingXs = getRectEdgesX(movingRect);
  const movingYs = getRectEdgesY(movingRect);

  let bestX: AxisSnapCandidate | null = null;
  let bestY: AxisSnapCandidate | null = null;

  for (const candidate of candidateRects) {
    const candidateXs = getRectEdgesX(candidate);
    const candidateYs = getRectEdgesY(candidate);

    const crossStartY = Math.min(movingRect.y, candidate.y) - GUIDE_OVERHANG_WORLD;
    const crossEndY =
      Math.max(movingRect.y + movingRect.height, candidate.y + candidate.height) +
      GUIDE_OVERHANG_WORLD;

    for (const mX of movingXs) {
      for (const cX of candidateXs) {
        const diff = cX - mX;
        const distance = Math.abs(diff);
        if (distance <= thresholdWorld) {
          const entry: AxisSnapCandidate = {
            distance,
            adjustment: diff,
            position: cX,
            spanStart: crossStartY,
            spanEnd: crossEndY,
          };
          if (!bestX || distance < bestX.distance - 0.01) {
            bestX = entry;
          } else if (Math.abs(distance - bestX.distance) <= 0.01) {
            bestX = mergeGuideSpan(bestX, entry);
          }
        }
      }
    }

    const crossStartX = Math.min(movingRect.x, candidate.x) - GUIDE_OVERHANG_WORLD;
    const crossEndX =
      Math.max(movingRect.x + movingRect.width, candidate.x + candidate.width) +
      GUIDE_OVERHANG_WORLD;

    for (const mY of movingYs) {
      for (const cY of candidateYs) {
        const diff = cY - mY;
        const distance = Math.abs(diff);
        if (distance <= thresholdWorld) {
          const entry: AxisSnapCandidate = {
            distance,
            adjustment: diff,
            position: cY,
            spanStart: crossStartX,
            spanEnd: crossEndX,
          };
          if (!bestY || distance < bestY.distance - 0.01) {
            bestY = entry;
          } else if (Math.abs(distance - bestY.distance) <= 0.01) {
            bestY = mergeGuideSpan(bestY, entry);
          }
        }
      }
    }
  }

  const guides: SnapGuide[] = [];
  if (bestX) {
    guides.push({
      axis: "vertical",
      position: bestX.position,
      start: bestX.spanStart,
      end: bestX.spanEnd,
    });
  }
  if (bestY) {
    guides.push({
      axis: "horizontal",
      position: bestY.position,
      start: bestY.spanStart,
      end: bestY.spanEnd,
    });
  }

  return {
    deltaAdjustment: {
      x: bestX ? bestX.adjustment : 0,
      y: bestY ? bestY.adjustment : 0,
    },
    guides,
  };
}

/**
 * Snaps only the actively resized edges of a rectangle against stationary candidates,
 * preserving minimum width/height constraints and keeping opposite edges anchored.
 */
export function computeSnapForResize(
  rect: Rect,
  handle: ResizeHandle,
  candidateRects: readonly Rect[],
  thresholdWorld: number,
  minSize: Size,
): ResizeSnapResult {
  if (candidateRects.length === 0 || thresholdWorld <= 0) {
    return { rect, guides: [] };
  }

  const movesWest = handle === "nw" || handle === "w" || handle === "sw";
  const movesEast = handle === "ne" || handle === "e" || handle === "se";
  const movesNorth = handle === "nw" || handle === "n" || handle === "ne";
  const movesSouth = handle === "sw" || handle === "s" || handle === "se";

  let left = rect.x;
  let right = rect.x + rect.width;
  let top = rect.y;
  let bottom = rect.y + rect.height;

  const minWidth = Math.max(1, minSize.width);
  const minHeight = Math.max(1, minSize.height);

  let bestX: AxisSnapCandidate | null = null;
  let bestY: AxisSnapCandidate | null = null;

  for (const candidate of candidateRects) {
    const candidateXs = getRectEdgesX(candidate);
    const candidateYs = getRectEdgesY(candidate);

    const crossStartY = Math.min(top, candidate.y) - GUIDE_OVERHANG_WORLD;
    const crossEndY = Math.max(bottom, candidate.y + candidate.height) + GUIDE_OVERHANG_WORLD;

    if (movesWest) {
      for (const cX of candidateXs) {
        if (cX > right - minWidth) continue;
        const diff = cX - left;
        const distance = Math.abs(diff);
        if (distance <= thresholdWorld && (!bestX || distance < bestX.distance)) {
          bestX = { distance, adjustment: diff, position: cX, spanStart: crossStartY, spanEnd: crossEndY };
        }
      }
    } else if (movesEast) {
      for (const cX of candidateXs) {
        if (cX < left + minWidth) continue;
        const diff = cX - right;
        const distance = Math.abs(diff);
        if (distance <= thresholdWorld && (!bestX || distance < bestX.distance)) {
          bestX = { distance, adjustment: diff, position: cX, spanStart: crossStartY, spanEnd: crossEndY };
        }
      }
    }

    const crossStartX = Math.min(left, candidate.x) - GUIDE_OVERHANG_WORLD;
    const crossEndX = Math.max(right, candidate.x + candidate.width) + GUIDE_OVERHANG_WORLD;

    if (movesNorth) {
      for (const cY of candidateYs) {
        if (cY > bottom - minHeight) continue;
        const diff = cY - top;
        const distance = Math.abs(diff);
        if (distance <= thresholdWorld && (!bestY || distance < bestY.distance)) {
          bestY = { distance, adjustment: diff, position: cY, spanStart: crossStartX, spanEnd: crossEndX };
        }
      }
    } else if (movesSouth) {
      for (const cY of candidateYs) {
        if (cY < top + minHeight) continue;
        const diff = cY - bottom;
        const distance = Math.abs(diff);
        if (distance <= thresholdWorld && (!bestY || distance < bestY.distance)) {
          bestY = { distance, adjustment: diff, position: cY, spanStart: crossStartX, spanEnd: crossEndX };
        }
      }
    }
  }

  const guides: SnapGuide[] = [];
  if (bestX) {
    if (movesWest) {
      left = bestX.position;
    } else if (movesEast) {
      right = bestX.position;
    }
    guides.push({
      axis: "vertical",
      position: bestX.position,
      start: bestX.spanStart,
      end: bestX.spanEnd,
    });
  }
  if (bestY) {
    if (movesNorth) {
      top = bestY.position;
    } else if (movesSouth) {
      bottom = bestY.position;
    }
    guides.push({
      axis: "horizontal",
      position: bestY.position,
      start: bestY.spanStart,
      end: bestY.spanEnd,
    });
  }

  return {
    rect: {
      x: left,
      y: top,
      width: Math.max(minWidth, right - left),
      height: Math.max(minHeight, bottom - top),
    },
    guides,
  };
}
