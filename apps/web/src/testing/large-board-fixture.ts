import {
  SERIALIZED_BOARD_VERSION,
  createConnector,
  createFrame,
  createShape,
  createStickyNote,
  createTextObject,
} from "@mirro/canvas-engine";
import type { BoardObject, SerializedBoard } from "@mirro/canvas-engine";

export const LARGE_BOARD_ID = "mirro-foundation-board";
export const LARGE_BOARD_TIMESTAMP = "2026-12-25T10:00:00.000Z";

export interface LargeBoardFixtureOptions {
  readonly frameCount?: number;
  readonly itemsPerFrame?: number;
  readonly connectorsPerFrame?: number;
  readonly rotatedNoteInterval?: number;
}

/**
 * Generates a deterministic ~2,000-object whiteboard fixture containing frames,
 * sticky notes (some rotated), shapes (rectangle/rounded_rectangle/ellipse/diamond),
 * text objects, and attached connectors across straight, orthogonal, and curved routes.
 *
 * Defaults: 20 frames + (20 * 75 = 1,500) items + (20 * 24 = 480) connectors = 2,000 objects.
 */
export function createLargeBoardObjects(options?: LargeBoardFixtureOptions): BoardObject[] {
  const frameCount = options?.frameCount ?? 20;
  const itemsPerFrame = options?.itemsPerFrame ?? 75;
  const connectorsPerFrame = options?.connectorsPerFrame ?? 24;
  const rotatedNoteInterval = options?.rotatedNoteInterval ?? 5;

  const ctx = {
    now: () => LARGE_BOARD_TIMESTAMP,
    updatedBy: "fixture-generator",
  };

  const objects: BoardObject[] = [];
  let itemIndex = 0;

  const shapeKinds = ["rectangle", "rounded_rectangle", "ellipse", "diamond"] as const;
  const noteColors = ["#fef08a", "#bfdbfe", "#bbf7d0", "#fecdd3", "#fed7aa", "#e9d5ff"] as const;
  const routeTypes = ["orthogonal", "curved", "straight"] as const;

  for (let f = 0; f < frameCount; f += 1) {
    const colFrame = f % 5;
    const rowFrame = Math.floor(f / 5);
    const fx = colFrame * 1800;
    const fy = rowFrame * 1400;
    const frameId = `frame-${f}`;

    objects.push(
      createFrame(
        {
          id: frameId,
          x: fx,
          y: fy,
          width: 1650,
          height: 1250,
          title: `Cluster ${f + 1}`,
          zIndex: -1000 + f,
        },
        ctx,
      ),
    );

    const frameItemIds: string[] = [];
    for (let i = 0; i < itemsPerFrame; i += 1) {
      const col = i % 10;
      const row = Math.floor(i / 10);
      const x = fx + 40 + col * 155;
      const y = fy + 60 + row * 140;
      const id = `obj-${itemIndex}`;
      frameItemIds.push(id);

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
              text: `S-${itemIndex}`,
              parentId: frameId,
              zIndex: itemIndex,
            },
            ctx,
          ),
        );
      } else if (i % 5 === 1) {
        objects.push(
          createTextObject(
            {
              id,
              x,
              y,
              width: 124,
              height: 36,
              text: `Heading ${itemIndex}`,
              fontSize: 15,
              parentId: frameId,
              zIndex: 100 + itemIndex,
            },
            ctx,
          ),
        );
      } else {
        const rotation =
          rotatedNoteInterval > 0 && itemIndex % rotatedNoteInterval === 0
            ? ((itemIndex % 7) - 3) * 0.8
            : 0;
        objects.push(
          createStickyNote(
            {
              id,
              x,
              y,
              width: 132,
              height: 104,
              text: `Note ${itemIndex}\nItem in cluster ${f + 1}`,
              backgroundColor: noteColors[itemIndex % noteColors.length]!,
              rotation,
              parentId: frameId,
              zIndex: itemIndex,
            },
            ctx,
          ),
        );
      }

      itemIndex += 1;
    }

    for (let c = 0; c < connectorsPerFrame; c += 1) {
      const sourceId = frameItemIds[c % frameItemIds.length]!;
      const targetId = frameItemIds[(c + 1) % frameItemIds.length]!;
      const routeType = routeTypes[c % routeTypes.length]!;

      objects.push(
        createConnector(
          {
            id: `conn-${f}-${c}`,
            start: { x: fx + 40, y: fy + 60 },
            end: { x: fx + 195, y: fy + 60 },
            sourceId,
            targetId,
            routeType,
            zIndex: -100 + f * 30 + c,
          },
          ctx,
        ),
      );
    }
  }

  return objects;
}

export function createLargeBoardSnapshot(options?: LargeBoardFixtureOptions): SerializedBoard {
  return {
    version: SERIALIZED_BOARD_VERSION,
    meta: {
      id: LARGE_BOARD_ID,
      title: "2,000-Object Performance Board",
      createdAt: LARGE_BOARD_TIMESTAMP,
      updatedAt: LARGE_BOARD_TIMESTAMP,
    },
    objects: createLargeBoardObjects(options),
  };
}
