import {
  createInMemoryBoardStore,
  createShape,
  getFrameChildObjects,
} from "@mirro/canvas-engine";
import type { BoardObject } from "@mirro/canvas-engine";
import { describe, expect, it, vi } from "vitest";
import { createLargeBoardObjects } from "../testing/large-board-fixture.js";
import { applyTransientPreviews } from "./drag-gesture.js";
import { createBoardInteractionStore } from "./react-flow/BoardInteractionContext.js";
import {
  computeFrameChildCounts,
  createFlowSceneMapper,
  mapBoardObjectsToFlow,
} from "./react-flow/mappers.js";

describe("selection, movement, and incremental rendering helpers", () => {
  it("notifies only nodes whose selected/dragging/editing flags actually change", () => {
    const store = createBoardInteractionStore();
    const listenerA = vi.fn();
    const listenerB = vi.fn();
    const listenerC = vi.fn();

    const unsubA = store.subscribeNode("a", listenerA);
    store.subscribeNode("b", listenerB);
    store.subscribeNode("c", listenerC);

    // Select A
    store.sync(new Set(["a"]), new Set(), null);
    expect(listenerA).toHaveBeenCalledTimes(1);
    expect(listenerB).toHaveBeenCalledTimes(0);
    expect(listenerC).toHaveBeenCalledTimes(0);
    expect(store.getFlagsMask("a")).toBe(1);

    // Re-syncing identical sets notifies zero nodes
    store.sync(new Set(["a"]), new Set(), null);
    expect(listenerA).toHaveBeenCalledTimes(1);

    // Switch selection A -> B (only A and B notified; C stays untouched)
    store.sync(new Set(["b"]), new Set(), null);
    expect(listenerA).toHaveBeenCalledTimes(2);
    expect(listenerB).toHaveBeenCalledTimes(1);
    expect(listenerC).toHaveBeenCalledTimes(0);

    // Start dragging B and editing C
    store.sync(new Set(["b"]), new Set(["b"]), "c");
    expect(listenerA).toHaveBeenCalledTimes(2);
    expect(listenerB).toHaveBeenCalledTimes(2);
    expect(listenerC).toHaveBeenCalledTimes(1);
    expect(store.getFlagsMask("b")).toBe(3); // selected + dragging
    expect(store.getFlagsMask("c")).toBe(4); // editing

    // Unsubscribe works cleanly
    unsubA();
    store.sync(new Set(["a"]), new Set(), null);
    expect(listenerA).toHaveBeenCalledTimes(2);

    store.clear();
  });

  it("matches brute-force getFrameChildObjects counts across mixed parented and unparented objects", () => {
    const objects = createLargeBoardObjects();
    // Add an unparented shape strictly inside frame-0
    objects.push(
      createShape(
        {
          id: "unparented-in-frame-0",
          shapeKind: "rectangle",
          x: 100,
          y: 100,
          width: 80,
          height: 60,
          zIndex: 5000,
        },
        { now: () => "2026-12-25T10:00:00.000Z", updatedBy: "test" },
      ),
    );

    const fastCounts = computeFrameChildCounts(objects);
    for (const object of objects) {
      if (object.type !== "frame") continue;
      const expected = getFrameChildObjects(object.id, objects).length;
      expect(fastCounts.get(object.id)).toBe(expected);
    }
  });

  it("reuses unchanged MirroNode references across single-object edits in a 2,000-object board", () => {
    const objects = createLargeBoardObjects();
    expect(objects).toHaveLength(2000);

    const store = createInMemoryBoardStore({ initialObjects: objects });
    const mapper = createFlowSceneMapper();

    const scene1 = mapper.map(store.getObjects());
    expect(scene1.nodes).toHaveLength(2000);
    expect(scene1.edges).toHaveLength(0);

    // Identical objects array returns exact same FlowScene reference
    expect(mapper.map(store.getObjects())).toBe(scene1);

    // Move an unattached object (obj-70 is well past connector indices 0..24)
    const movedId = "obj-70";
    store.updateObject(movedId, { x: 5000, y: 5000 });
    const scene2 = mapper.map(store.getObjects());

    let reusedCount = 0;
    const replacedIds: string[] = [];
    for (let i = 0; i < scene1.nodes.length; i += 1) {
      const n1 = scene1.nodes[i]!;
      const n2 = scene2.nodes[i]!;
      if (n1 === n2) {
        reusedCount += 1;
      } else {
        replacedIds.push(n2.id);
      }
    }

    expect(replacedIds).toEqual([movedId]);
    expect(reusedCount).toBe(1999);

    // Verify full equivalence with pure mapBoardObjectsToFlow
    const pureScene = mapBoardObjectsToFlow(store.getObjects());
    expect(pureScene.nodes.find((n) => n.id === movedId)?.position).toEqual({ x: 5000, y: 5000 });
  });

  it("updates only moved objects and attached connectors during 2,000-object drag preview", () => {
    const objects: BoardObject[] = createLargeBoardObjects();
    const movedId = "obj-0"; // connected by conn-0-0
    const preview = applyTransientPreviews(
      objects,
      {
        pointerId: 1,
        startWorld: { x: 0, y: 0 },
        startScreen: { x: 0, y: 0 },
        delta: { x: 40, y: 20 },
        objectIds: [movedId],
        hasMoved: true,
        isShiftClick: false,
        clickedId: movedId,
        clickedLocked: false,
      },
      null,
    );

    const changedIds: string[] = [];
    for (let i = 0; i < objects.length; i += 1) {
      if (preview[i] !== objects[i]) {
        changedIds.push(preview[i]!.id);
      }
    }
    expect(changedIds).toContain(movedId);
    expect(changedIds).toContain("conn-0-0");
    // Over 99% of objects stay reference-identical during single-object drag
    expect(changedIds.length).toBeLessThanOrEqual(5);
  });
});
