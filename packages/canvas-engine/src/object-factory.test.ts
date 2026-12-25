import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONNECTOR,
  DEFAULT_FRAME,
  DEFAULT_SHAPE_DIMENSIONS,
  DEFAULT_SHAPE_STYLES,
  DEFAULT_STICKY_NOTE,
  DEFAULT_TEXT,
  OBJECT_LAYER_BASE,
} from "./object-defaults.js";
import {
  computeConnectorBounds,
  createBoardObjectForTool,
  createConnector,
  createEllipse,
  createFrame,
  createRectangle,
  createStickyNote,
  createTextObject,
  findContainingFrame,
  findObjectAtPoint,
  getFrameChildObjects,
  getNextZIndex,
  normalizeDragRect,
} from "./object-factory.js";
import type { BoardObject, ConnectorObject, ShapeObject } from "./types.js";

function makeContext(existingObjects: readonly BoardObject[] = []) {
  let seq = 0;
  return {
    idGenerator: () => {
      seq += 1;
      return `gen-${seq}`;
    },
    now: () => "2026-12-24T12:00:00.000Z",
    updatedBy: "tester",
    existingObjects,
  };
}

describe("object-factory", () => {
  it("creates every supported object type with expected default styling and metadata", () => {
    const ctx = makeContext();

    const sticky = createStickyNote({ x: 10, y: 20 }, ctx);
    expect(sticky).toMatchObject({
      id: "gen-1",
      type: "sticky_note",
      x: 10,
      y: 20,
      width: DEFAULT_STICKY_NOTE.width,
      height: DEFAULT_STICKY_NOTE.height,
      text: DEFAULT_STICKY_NOTE.text,
      backgroundColor: DEFAULT_STICKY_NOTE.backgroundColor,
      textColor: DEFAULT_STICKY_NOTE.textColor,
      zIndex: OBJECT_LAYER_BASE.sticky_note,
      updatedBy: "tester",
    });

    const rect = createRectangle({ x: 30, y: 40 }, ctx);
    expect(rect).toMatchObject({
      id: "gen-2",
      type: "shape",
      shapeKind: "rectangle",
      width: DEFAULT_SHAPE_DIMENSIONS.rectangle.width,
      height: DEFAULT_SHAPE_DIMENSIONS.rectangle.height,
      fillColor: DEFAULT_SHAPE_STYLES.rectangle.fillColor,
      strokeColor: DEFAULT_SHAPE_STYLES.rectangle.strokeColor,
      strokeWidth: DEFAULT_SHAPE_STYLES.rectangle.strokeWidth,
      zIndex: OBJECT_LAYER_BASE.shape,
    });

    const ellipse = createEllipse({ x: 50, y: 60 }, ctx);
    expect(ellipse).toMatchObject({
      id: "gen-3",
      type: "shape",
      shapeKind: "ellipse",
      width: DEFAULT_SHAPE_DIMENSIONS.ellipse.width,
      height: DEFAULT_SHAPE_DIMENSIONS.ellipse.height,
      fillColor: DEFAULT_SHAPE_STYLES.ellipse.fillColor,
      strokeColor: DEFAULT_SHAPE_STYLES.ellipse.strokeColor,
      strokeWidth: DEFAULT_SHAPE_STYLES.ellipse.strokeWidth,
    });

    const text = createTextObject({ x: 70, y: 80 }, ctx);
    expect(text).toMatchObject({
      id: "gen-4",
      type: "text",
      width: DEFAULT_TEXT.width,
      height: DEFAULT_TEXT.height,
      fontSize: DEFAULT_TEXT.fontSize,
      color: DEFAULT_TEXT.color,
      align: DEFAULT_TEXT.align,
      zIndex: OBJECT_LAYER_BASE.text,
    });

    const connector = createConnector({ start: { x: 0, y: 0 }, end: { x: 100, y: 0 } }, ctx);
    expect(connector).toMatchObject({
      id: "gen-5",
      type: "connector",
      x: 0,
      y: 0,
      width: 100,
      height: 1,
      start: { x: 0, y: 0 },
      end: { x: 100, y: 0 },
      strokeColor: DEFAULT_CONNECTOR.strokeColor,
      strokeWidth: DEFAULT_CONNECTOR.strokeWidth,
      lineStyle: DEFAULT_CONNECTOR.lineStyle,
      startArrow: DEFAULT_CONNECTOR.startArrow,
      endArrow: DEFAULT_CONNECTOR.endArrow,
      zIndex: OBJECT_LAYER_BASE.connector,
    });

    const frame = createFrame({ x: -100, y: -100 }, ctx);
    expect(frame).toMatchObject({
      id: "gen-6",
      type: "frame",
      width: DEFAULT_FRAME.width,
      height: DEFAULT_FRAME.height,
      title: DEFAULT_FRAME.title,
      backgroundColor: DEFAULT_FRAME.backgroundColor,
      borderColor: DEFAULT_FRAME.borderColor,
      zIndex: OBJECT_LAYER_BASE.frame,
    });
  });

  it("generates unique IDs by default", () => {
    const a = createStickyNote({ x: 0, y: 0 });
    const b = createStickyNote({ x: 0, y: 0 });
    expect(a.id).toBeTruthy();
    expect(b.id).toBeTruthy();
    expect(a.id).not.toBe(b.id);
  });

  it("places click-created objects at intended world coordinates", () => {
    const ctx = makeContext();

    const note = createBoardObjectForTool("sticky_note", { start: { x: 300, y: 200 } }, ctx);
    expect(note.x).toBe(300 - DEFAULT_STICKY_NOTE.width / 2);
    expect(note.y).toBe(200 - DEFAULT_STICKY_NOTE.height / 2);

    const text = createBoardObjectForTool("text", { start: { x: 300, y: 200 } }, ctx);
    expect(text.x).toBe(300);
    expect(text.y).toBe(200);

    const rect = createBoardObjectForTool("rectangle", { start: { x: -100, y: -50 } }, ctx);
    expect(rect.type).toBe("shape");
    expect((rect as ShapeObject).shapeKind).toBe("rectangle");
    expect(rect.x).toBe(-100 - DEFAULT_SHAPE_DIMENSIONS.rectangle.width / 2);
    expect(rect.y).toBe(-50 - DEFAULT_SHAPE_DIMENSIONS.rectangle.height / 2);

    const conn = createBoardObjectForTool("connector", { start: { x: 10, y: 20 } }, ctx) as ConnectorObject;
    expect(conn.start).toEqual({ x: 10, y: 20 });
    expect(conn.end).toEqual({ x: 10 + DEFAULT_CONNECTOR.length, y: 20 });
  });

  it("normalizes drag rectangles in any drag direction including negative coordinates", () => {
    expect(normalizeDragRect({ x: 200, y: 150 }, { x: 50, y: 30 })).toEqual({
      x: 50,
      y: 30,
      width: 150,
      height: 120,
    });

    const dragged = createBoardObjectForTool(
      "ellipse",
      { start: { x: 40, y: 20 }, end: { x: -60, y: -80 } },
      makeContext(),
    );
    expect(dragged.x).toBe(-60);
    expect(dragged.y).toBe(-80);
    expect(dragged.width).toBe(100);
    expect(dragged.height).toBe(100);
  });

  it("assigns monotonic zIndex values within separate layer bands", () => {
    const frame1 = createFrame({ id: "f1", x: 0, y: 0 }, makeContext());
    const note1 = createStickyNote({ id: "n1", x: 0, y: 0 }, makeContext([frame1]));
    const shape1 = createRectangle({ id: "s1", x: 0, y: 0 }, makeContext([frame1, note1]));
    const conn1 = createConnector(
      { id: "c1", start: { x: 0, y: 0 }, end: { x: 50, y: 50 } },
      makeContext([frame1, note1, shape1]),
    );
    const text1 = createTextObject(
      { id: "t1", x: 0, y: 0 },
      makeContext([frame1, note1, shape1, conn1]),
    );

    expect(frame1.zIndex).toBeLessThan(conn1.zIndex);
    expect(conn1.zIndex).toBeLessThan(note1.zIndex);
    expect(shape1.zIndex).toBe(note1.zIndex + 1);
    expect(note1.zIndex).toBeLessThan(text1.zIndex);
    expect(getNextZIndex([frame1, note1, shape1, conn1, text1], "frame")).toBe(frame1.zIndex + 1);
  });

  it("assigns parentId when creating inside a frame and snaps connector endpoints", () => {
    const frame = createFrame({ id: "frame-1", x: 0, y: 0, width: 600, height: 400 }, makeContext());
    const rectA = createBoardObjectForTool(
      "rectangle",
      { start: { x: 100, y: 100 }, end: { x: 220, y: 180 } },
      { ...makeContext([frame]), idGenerator: () => "rect-a" },
    );
    const rectB = createBoardObjectForTool(
      "ellipse",
      { start: { x: 340, y: 100 }, end: { x: 460, y: 180 } },
      { ...makeContext([frame, rectA]), idGenerator: () => "rect-b" },
    );
    expect(rectA.parentId).toBe("frame-1");
    expect(rectB.parentId).toBe("frame-1");

    const conn = createBoardObjectForTool(
      "connector",
      { start: { x: 160, y: 140 }, end: { x: 400, y: 140 } },
      { ...makeContext([frame, rectA, rectB]), idGenerator: () => "conn-1" },
    ) as ConnectorObject;

    expect(conn.sourceId).toBe("rect-a");
    expect(conn.targetId).toBe("rect-b");
    expect(conn.parentId).toBe("frame-1");
    expect(conn.startAnchor?.mode).toBe("auto");
    expect(conn.endAnchor?.mode).toBe("auto");
    // Endpoints are snapped onto exact boundaries rather than raw click centers
    expect(conn.start).toEqual({ x: 220, y: 140 });
    expect(conn.end).toEqual({ x: 340, y: 140 });

    // Single-ended connector attaches source while keeping target free-floating
    const singleEnded = createBoardObjectForTool(
      "connector",
      { start: { x: 160, y: 140 }, end: { x: 160, y: 260 } },
      { ...makeContext([frame, rectA, rectB]), idGenerator: () => "conn-single" },
    ) as ConnectorObject;
    expect(singleEnded.sourceId).toBe("rect-a");
    expect(singleEnded.targetId).toBeUndefined();
    expect(singleEnded.start).toEqual({ x: 160, y: 180 });
    expect(singleEnded.end).toEqual({ x: 160, y: 260 });

    const children = getFrameChildObjects("frame-1", [frame, rectA, rectB, conn]);
    expect(children).toHaveLength(3);
    expect(findContainingFrame({ x: 300, y: 200 }, [frame, rectA])?.id).toBe("frame-1");
    expect(
      findObjectAtPoint({ x: 160, y: 140 }, [frame, rectA], { excludeTypes: ["frame"] })?.id,
    ).toBe(rectA.id);
  });

  it("computes positive connector bounds for horizontal, vertical, and reversed endpoints", () => {
    expect(computeConnectorBounds({ x: 100, y: 50 }, { x: 20, y: 50 })).toEqual({
      x: 20,
      y: 50,
      width: 80,
      height: 1,
    });
    expect(computeConnectorBounds({ x: 10, y: 90 }, { x: 10, y: 10 })).toEqual({
      x: 10,
      y: 10,
      width: 1,
      height: 80,
    });
  });
});
