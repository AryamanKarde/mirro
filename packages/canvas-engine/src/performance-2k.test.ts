import { describe, expect, it } from "vitest";
import { createBoardHistory } from "./board-history.js";
import { findBestAttachmentTarget, getNearestBoundaryPoint } from "./connector-geometry.js";
import { createInMemoryBoardStore } from "./in-memory-board-store.js";
import {
  createConnector,
  createFrame,
  createShape,
  createStickyNote,
  createTextObject,
} from "./object-factory.js";
import {
  cloneObjectsForPaste,
  computeBringToFrontUpdates,
  computeLockUpdates,
  computeMoveUpdates,
  getObjectsInRect,
} from "./object-interactions.js";
import { computeAlignUpdates, computeDistributeUpdates } from "./object-layout.js";
import { safeDeserializeBoardSnapshot, serializeBoardSnapshot } from "./serialization.js";
import { collectSnapCandidates, computeSnapForMove } from "./snapping.js";
import type { BoardObject, ConnectorObject } from "./types.js";

const TS = "2026-12-25T10:00:00.000Z";
const CTX = { now: () => TS, updatedBy: "perf-test" };

function build2kBoard(): BoardObject[] {
  const objects: BoardObject[] = [];
  const shapeKinds = ["rectangle", "rounded_rectangle", "ellipse", "diamond"] as const;
  const routeTypes = ["orthogonal", "curved", "straight"] as const;
  let idx = 0;

  for (let f = 0; f < 20; f += 1) {
    const fx = (f % 5) * 1800;
    const fy = Math.floor(f / 5) * 1400;
    objects.push(
      createFrame(
        { id: `frame-${f}`, x: fx, y: fy, width: 1650, height: 1250, title: `F${f}`, zIndex: -1000 + f },
        CTX,
      ),
    );
    const frameIds: string[] = [];
    for (let i = 0; i < 75; i += 1) {
      const id = `obj-${idx}`;
      const x = fx + 40 + (i % 10) * 155;
      const y = fy + 60 + Math.floor(i / 10) * 140;
      frameIds.push(id);
      if (i % 5 === 0) {
        objects.push(
          createShape(
            {
              id,
              shapeKind: shapeKinds[(f + i) % shapeKinds.length]!,
              x,
              y,
              width: 124,
              height: 82,
              parentId: `frame-${f}`,
              zIndex: idx,
            },
            CTX,
          ),
        );
      } else if (i % 5 === 1) {
        objects.push(
          createTextObject(
            { id, x, y, width: 124, height: 32, text: `H${idx}`, parentId: `frame-${f}`, zIndex: 100 + idx },
            CTX,
          ),
        );
      } else {
        objects.push(
          createStickyNote(
            {
              id,
              x,
              y,
              width: 132,
              height: 104,
              text: `Note ${idx}`,
              rotation: idx % 5 === 0 ? 12 : 0,
              parentId: `frame-${f}`,
              zIndex: idx,
            },
            CTX,
          ),
        );
      }
      idx += 1;
    }
    for (let c = 0; c < 24; c += 1) {
      objects.push(
        createConnector(
          {
            id: `conn-${f}-${c}`,
            start: { x: fx, y: fy },
            end: { x: fx + 100, y: fy + 100 },
            sourceId: frameIds[c % frameIds.length]!,
            targetId: frameIds[(c + 1) % frameIds.length]!,
            routeType: routeTypes[c % routeTypes.length]!,
            zIndex: -100 + f * 30 + c,
          },
          CTX,
        ),
      );
    }
  }
  return objects;
}

describe("2,000-object canvas-engine quality & performance", () => {
  it("preserves structural sharing references for untouched objects while isolating external mutations", () => {
    const objects = build2kBoard();
    expect(objects).toHaveLength(2000);

    const store = createInMemoryBoardStore({ initialObjects: objects });
    const before = store.getSnapshot();

    const targetId = "obj-10";
    const targetIndex = before.objects.findIndex((o) => o.id === targetId);
    expect(targetIndex).toBeGreaterThanOrEqual(0);

    store.updateObject(targetId, { x: 999 });
    const after = store.getSnapshot();

    expect(after.objects[targetIndex]).not.toBe(before.objects[targetIndex]);
    expect(after.objects[targetIndex]?.x).toBe(999);

    let unchangedRefs = 0;
    for (let i = 0; i < before.objects.length; i += 1) {
      if (i !== targetIndex) {
        expect(after.objects[i]).toBe(before.objects[i]);
        unchangedRefs += 1;
      }
    }
    expect(unchangedRefs).toBe(1999);

    // Mutating returned getObjectById copy must not corrupt internal state
    const copy = store.getObjectById("conn-0-0") as ConnectorObject;
    copy.start.x = -999999;
    expect((store.getObjectById("conn-0-0") as ConnectorObject).start.x).not.toBe(-999999);
  });

  it("executes move, align, distribute, lock, reorder, clone, marquee, snapping, and undo/redo cleanly on 2,000 objects", () => {
    const objects = build2kBoard();
    const store = createInMemoryBoardStore({ initialObjects: objects });
    const history = createBoardHistory(store, { maxEntries: 50 });
    const tracked = history.trackedStore;

    const batchIds = objects
      .filter((o) => o.type !== "connector" && o.type !== "frame")
      .slice(0, 50)
      .map((o) => o.id);

    const initialX = tracked.getObjectById(batchIds[0]!)!.x;

    // Move 50 objects (+ attached connectors)
    const moveUpdates = computeMoveUpdates(tracked.getObjects(), batchIds, { x: 25, y: 15 }, TS);
    expect(moveUpdates.length).toBeGreaterThanOrEqual(50);
    history.transaction("Move 50", () => tracked.updateObjects(moveUpdates));
    expect(tracked.getObjectById(batchIds[0]!)!.x).toBe(initialX + 25);

    // Undo / redo positional fast-path
    expect(history.undo()).toBe("Move 50");
    expect(tracked.getObjectById(batchIds[0]!)!.x).toBe(initialX);
    expect(history.redo()).toBe("Move 50");
    expect(tracked.getObjectById(batchIds[0]!)!.x).toBe(initialX + 25);

    // Align & distribute
    const alignUpdates = computeAlignUpdates(tracked.getObjects(), batchIds, "top", TS);
    expect(alignUpdates.length).toBeGreaterThan(0);
    history.transaction("Align top", () => tracked.updateObjects(alignUpdates));

    const distUpdates = computeDistributeUpdates(tracked.getObjects(), batchIds.slice(0, 10), "horizontal", TS);
    expect(distUpdates.length).toBeGreaterThan(0);
    history.transaction("Distribute", () => tracked.updateObjects(distUpdates));

    // Lock, unlock, reorder
    const lockUpdates = computeLockUpdates(tracked.getObjects(), batchIds.slice(0, 5), true, TS);
    expect(lockUpdates).toHaveLength(5);
    history.transaction("Lock 5", () => tracked.updateObjects(lockUpdates));

    const zUpdates = computeBringToFrontUpdates(tracked.getObjects(), batchIds.slice(5, 10), TS);
    expect(zUpdates.length).toBeGreaterThan(0);
    history.transaction("Bring to front", () => tracked.updateObjects(zUpdates));

    // Clone subset
    const toClone = batchIds.slice(0, 10).map((id) => tracked.getObjectById(id)!);
    const cloned = cloneObjectsForPaste(toClone, { existingObjects: tracked.getObjects(), now: () => TS });
    expect(cloned).toHaveLength(10);
    history.transaction("Clone 10", () => tracked.addObjects(cloned));
    expect(tracked.getObjects()).toHaveLength(2010);

    // Undo fallback path (different array lengths)
    expect(history.undo()).toBe("Clone 10");
    expect(tracked.getObjects()).toHaveLength(2000);

    // Marquee + snapping on 2,000 objects
    const hit = getObjectsInRect({ x: 0, y: 0, width: 1700, height: 1300 }, tracked.getObjects());
    expect(hit.length).toBeGreaterThan(50);

    const candidates = collectSnapCandidates(tracked.getObjects(), new Set([batchIds[0]!]));
    const snap = computeSnapForMove({ x: 42, y: 61, width: 132, height: 104 }, candidates, 6);
    expect(snap.guides).toBeDefined();

    // Serialization round-trip
    const json = serializeBoardSnapshot(store.getSnapshot());
    const parsed = safeDeserializeBoardSnapshot(json);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.snapshot.objects).toHaveLength(2000);
    }
  });

  it("matches brute-force nearest-boundary attachment results on rotated shapes, ellipses, and diamonds", () => {
    const objects = build2kBoard();
    const probePoints = [
      { x: 40, y: 60 },
      { x: 195, y: 200 },
      { x: 500, y: 500 },
      { x: 1840, y: 1460 },
      { x: 99999, y: 99999 },
    ];
    const thresholdWorld = 24;
    const cardinalSnapWorld = 12;

    for (const point of probePoints) {
      const fastHit = findBestAttachmentTarget(point, objects, {
        thresholdWorld,
        cardinalSnapWorld,
      });

      // Verify any hit returned by the AABB-pruned lookup matches exact boundary distance.
      if (fastHit) {
        const check = getNearestBoundaryPoint(fastHit.object, point, cardinalSnapWorld);
        expect(fastHit.point.x).toBeCloseTo(check.hit.point.x, 6);
        expect(fastHit.point.y).toBeCloseTo(check.hit.point.y, 6);
        expect(fastHit.isInside || fastHit.distance <= thresholdWorld).toBe(true);
      } else {
        // When null, no connectable object should be inside or within threshold.
        for (const obj of objects) {
          if (obj.type === "connector" || obj.type === "frame") continue;
          const check = getNearestBoundaryPoint(obj, point, cardinalSnapWorld);
          expect(check.isInside).toBe(false);
          expect(check.distance).toBeGreaterThan(thresholdWorld);
        }
      }
    }
  });
});
