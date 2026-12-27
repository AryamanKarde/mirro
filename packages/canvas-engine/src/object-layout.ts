import type { BoardObjectUpdateEntry } from "./board-store.js";
import { getRectBounds } from "./geometry.js";
import type { Point, Rect } from "./geometry.js";
import { computeConnectorBounds } from "./object-factory.js";
import { isAnchoredConnector } from "./object-interactions.js";
import { getBoardObjectBounds } from "./types.js";
import type { BoardObject } from "./types.js";

export type AlignDirection = "left" | "center" | "right" | "top" | "middle" | "bottom";
export type DistributeAxis = "horizontal" | "vertical";

function applyPerObjectDeltas(
  objects: readonly BoardObject[],
  deltasById: ReadonlyMap<string, Point>,
  now: string,
): BoardObjectUpdateEntry[] {
  if (deltasById.size === 0) {
    return [];
  }

  const objectsById = new Map<string, BoardObject>();
  for (const object of objects) {
    objectsById.set(object.id, object);
  }

  const updates: BoardObjectUpdateEntry[] = [];

  for (const object of objects) {
    if (object.type === "connector") {
      if (isAnchoredConnector(object, objects) && object.sourceId && object.targetId) {
        const sourceDelta = deltasById.get(object.sourceId);
        const targetDelta = deltasById.get(object.targetId);
        if (!sourceDelta && !targetDelta) {
          continue;
        }
        const source = objectsById.get(object.sourceId);
        const target = objectsById.get(object.targetId);
        const dxS = sourceDelta?.x ?? 0;
        const dyS = sourceDelta?.y ?? 0;
        const dxT = targetDelta?.x ?? 0;
        const dyT = targetDelta?.y ?? 0;
        const nextStart: Point = source
          ? { x: source.x + source.width + dxS, y: source.y + source.height / 2 + dyS }
          : { x: object.start.x + dxS, y: object.start.y + dyS };
        const nextEnd: Point = target
          ? { x: target.x + dxT, y: target.y + target.height / 2 + dyT }
          : { x: object.end.x + dxT, y: object.end.y + dyT };
        const bounds = computeConnectorBounds(nextStart, nextEnd);
        updates.push({
          id: object.id,
          patch: {
            start: nextStart,
            end: nextEnd,
            x: bounds.x,
            y: bounds.y,
            width: bounds.width,
            height: bounds.height,
            updatedAt: now,
          },
        });
        continue;
      }

      const delta = deltasById.get(object.id);
      if (!delta || object.locked || (delta.x === 0 && delta.y === 0)) {
        continue;
      }
      const nextStart: Point = { x: object.start.x + delta.x, y: object.start.y + delta.y };
      const nextEnd: Point = { x: object.end.x + delta.x, y: object.end.y + delta.y };
      const bounds = computeConnectorBounds(nextStart, nextEnd);
      updates.push({
        id: object.id,
        patch: {
          start: nextStart,
          end: nextEnd,
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          updatedAt: now,
        },
      });
      continue;
    }

    const delta = deltasById.get(object.id);
    if (!delta || object.locked || (delta.x === 0 && delta.y === 0)) {
      continue;
    }
    updates.push({
      id: object.id,
      patch: {
        x: object.x + delta.x,
        y: object.y + delta.y,
        updatedAt: now,
      },
    });
  }

  return updates;
}

/**
 * Computes atomic alignment updates for 2 or more selected objects.
 * Locked objects stay stationary and serve as reference anchors within the selection bounds.
 */
export function computeAlignUpdates(
  objects: readonly BoardObject[],
  selectedIds: readonly string[],
  direction: AlignDirection,
  now: string = new Date().toISOString(),
): BoardObjectUpdateEntry[] {
  if (selectedIds.length < 2) {
    return [];
  }

  const selectedSet = new Set(selectedIds);
  const selected = objects.filter((object) => selectedSet.has(object.id));
  if (selected.length < 2) {
    return [];
  }

  const boundsById = new Map<string, Rect>();
  const rects: Rect[] = [];
  for (const object of selected) {
    const bounds = getBoardObjectBounds(object);
    boundsById.set(object.id, bounds);
    rects.push(bounds);
  }

  const groupBounds = getRectBounds(rects);
  if (!groupBounds) {
    return [];
  }

  const deltasById = new Map<string, Point>();
  for (const object of selected) {
    if (object.locked) {
      continue;
    }
    if (object.type === "connector" && isAnchoredConnector(object, objects)) {
      continue;
    }
    const rect = boundsById.get(object.id);
    if (!rect) {
      continue;
    }

    let dx = 0;
    let dy = 0;
    switch (direction) {
      case "left":
        dx = groupBounds.x - rect.x;
        break;
      case "center":
        dx = groupBounds.x + groupBounds.width / 2 - (rect.x + rect.width / 2);
        break;
      case "right":
        dx = groupBounds.x + groupBounds.width - (rect.x + rect.width);
        break;
      case "top":
        dy = groupBounds.y - rect.y;
        break;
      case "middle":
        dy = groupBounds.y + groupBounds.height / 2 - (rect.y + rect.height / 2);
        break;
      case "bottom":
        dy = groupBounds.y + groupBounds.height - (rect.y + rect.height);
        break;
    }

    if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) {
      deltasById.set(object.id, {
        x: Math.round(dx * 100) / 100,
        y: Math.round(dy * 100) / 100,
      });
    }
  }

  return applyPerObjectDeltas(objects, deltasById, now);
}

/**
 * Computes atomic even-distribution updates for 3 or more selected objects along an axis.
 * Keeps the outermost two objects fixed and spaces interior unlocked objects evenly.
 * Falls back to equal center spacing when total object size exceeds the available span.
 */
export function computeDistributeUpdates(
  objects: readonly BoardObject[],
  selectedIds: readonly string[],
  axis: DistributeAxis,
  now: string = new Date().toISOString(),
): BoardObjectUpdateEntry[] {
  if (selectedIds.length < 3) {
    return [];
  }

  const selectedSet = new Set(selectedIds);
  const candidates = objects
    .filter(
      (object) =>
        selectedSet.has(object.id) &&
        !(object.type === "connector" && isAnchoredConnector(object, objects)),
    )
    .map((object) => ({ object, bounds: getBoardObjectBounds(object) }));

  if (candidates.length < 3) {
    return [];
  }

  const isHorizontal = axis === "horizontal";
  const sorted = [...candidates].sort((a, b) => {
    const startA = isHorizontal ? a.bounds.x : a.bounds.y;
    const startB = isHorizontal ? b.bounds.x : b.bounds.y;
    if (startA !== startB) {
      return startA - startB;
    }
    const centerA = startA + (isHorizontal ? a.bounds.width : a.bounds.height) / 2;
    const centerB = startB + (isHorizontal ? b.bounds.width : b.bounds.height) / 2;
    if (centerA !== centerB) {
      return centerA - centerB;
    }
    return a.object.id.localeCompare(b.object.id);
  });

  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (!first || !last) {
    return [];
  }

  const minStart = isHorizontal ? first.bounds.x : first.bounds.y;
  const maxEnd = isHorizontal
    ? last.bounds.x + last.bounds.width
    : last.bounds.y + last.bounds.height;
  const span = maxEnd - minStart;
  const totalSize = sorted.reduce(
    (sum, item) => sum + (isHorizontal ? item.bounds.width : item.bounds.height),
    0,
  );
  const gap = (span - totalSize) / (sorted.length - 1);

  const deltasById = new Map<string, Point>();

  if (gap >= 0) {
    let cursor = minStart;
    sorted.forEach((item, index) => {
      const size = isHorizontal ? item.bounds.width : item.bounds.height;
      const currentStart = isHorizontal ? item.bounds.x : item.bounds.y;
      if (index > 0 && index < sorted.length - 1 && !item.object.locked) {
        const delta = Math.round((cursor - currentStart) * 100) / 100;
        if (Math.abs(delta) > 0.01) {
          deltasById.set(item.object.id, isHorizontal ? { x: delta, y: 0 } : { x: 0, y: delta });
        }
      }
      cursor += size + gap;
    });
  } else {
    const firstCenter =
      (isHorizontal ? first.bounds.x + first.bounds.width / 2 : first.bounds.y + first.bounds.height / 2);
    const lastCenter =
      (isHorizontal ? last.bounds.x + last.bounds.width / 2 : last.bounds.y + last.bounds.height / 2);
    const step = (lastCenter - firstCenter) / (sorted.length - 1);

    sorted.forEach((item, index) => {
      if (index === 0 || index === sorted.length - 1 || item.object.locked) {
        return;
      }
      const targetCenter = firstCenter + step * index;
      const currentCenter = isHorizontal
        ? item.bounds.x + item.bounds.width / 2
        : item.bounds.y + item.bounds.height / 2;
      const delta = Math.round((targetCenter - currentCenter) * 100) / 100;
      if (Math.abs(delta) > 0.01) {
        deltasById.set(item.object.id, isHorizontal ? { x: delta, y: 0 } : { x: 0, y: delta });
      }
    });
  }

  return applyPerObjectDeltas(objects, deltasById, now);
}
