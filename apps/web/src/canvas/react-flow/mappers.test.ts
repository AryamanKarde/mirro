import type { BoardObject } from "@mirro/canvas-engine";
import { MarkerType } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import { mapBoardObjectsToFlow } from "./mappers.js";

const ts = "2026-12-24T12:00:00.000Z";
const author = "test";

describe("mapBoardObjectsToFlow", () => {
  it("maps stored zIndex, frame child counts, shapes, text, and arrow/line styles accurately", () => {
    const objects: BoardObject[] = [
      {
        id: "frame-1",
        type: "frame",
        title: "Frame",
        x: -100,
        y: -80,
        width: 500,
        height: 300,
        zIndex: -42,
        backgroundColor: "#fff",
        borderColor: "#cbd5e1",
        updatedAt: ts,
        updatedBy: author,
      },
      {
        id: "shape-a",
        type: "shape",
        shapeKind: "rounded_rectangle",
        x: 0,
        y: 0,
        width: 120,
        height: 60,
        zIndex: 7,
        parentId: "frame-1",
        fillColor: "#eef2ff",
        strokeColor: "#6366f1",
        strokeWidth: 2,
        updatedAt: ts,
        updatedBy: author,
      },
      {
        id: "shape-b",
        type: "shape",
        shapeKind: "ellipse",
        x: 200,
        y: 0,
        width: 120,
        height: 60,
        zIndex: 8,
        parentId: "frame-1",
        fillColor: "#f0fdf4",
        strokeColor: "#16a34a",
        strokeWidth: 2,
        updatedAt: ts,
        updatedBy: author,
      },
      {
        id: "note-1",
        type: "sticky_note",
        x: 10,
        y: 100,
        width: 160,
        height: 120,
        zIndex: 12,
        parentId: "frame-1",
        text: "Hello",
        backgroundColor: "#fef08a",
        textColor: "#1e293b",
        updatedAt: ts,
        updatedBy: author,
      },
      {
        id: "text-1",
        type: "text",
        x: 0,
        y: -40,
        width: 200,
        height: 32,
        zIndex: 105,
        text: "Title",
        fontSize: 20,
        color: "#0f172a",
        align: "left",
        updatedAt: ts,
        updatedBy: author,
      },
      {
        id: "conn-anchored",
        type: "connector",
        x: 120,
        y: 30,
        width: 80,
        height: 1,
        zIndex: -5,
        start: { x: 120, y: 30 },
        end: { x: 200, y: 30 },
        sourceId: "shape-a",
        targetId: "shape-b",
        strokeColor: "#475569",
        strokeWidth: 2,
        lineStyle: "dashed",
        startArrow: "open_arrow",
        endArrow: "arrow",
        updatedAt: ts,
        updatedBy: author,
      },
      {
        id: "conn-free",
        type: "connector",
        x: 0,
        y: 250,
        width: 100,
        height: 20,
        zIndex: -3,
        start: { x: 0, y: 250 },
        end: { x: 100, y: 270 },
        strokeColor: "#94a3b8",
        strokeWidth: 2,
        lineStyle: "solid",
        startArrow: "none",
        endArrow: "arrow",
        updatedAt: ts,
        updatedBy: author,
      },
    ];

    const scene = mapBoardObjectsToFlow(objects);

    expect(scene.nodes).toHaveLength(6);
    expect(scene.edges).toHaveLength(1);

    const frameNode = scene.nodes.find((node) => node.id === "frame-1");
    const noteNode = scene.nodes.find((node) => node.id === "note-1");
    const textNode = scene.nodes.find((node) => node.id === "text-1");
    const freeConnNode = scene.nodes.find((node) => node.id === "conn-free");

    expect(frameNode?.zIndex).toBe(-42);
    expect(noteNode?.zIndex).toBe(12);
    expect(textNode?.zIndex).toBe(105);
    expect(freeConnNode?.zIndex).toBe(-3);
    // 3 explicit parentId children + text-1 and conn-anchored geometrically inside frame bounds
    expect(frameNode?.type === "frame" && frameNode.data.childCount).toBe(5);
    expect(frameNode?.position).toEqual({ x: -100, y: -80 });
    expect(freeConnNode?.type).toBe("connector");

    const edge = scene.edges[0];
    expect(edge?.zIndex).toBe(-5);
    expect(edge?.source).toBe("shape-a");
    expect(edge?.target).toBe("shape-b");
    expect(edge?.style?.strokeDasharray).toBe("6 6");
    expect(edge?.markerStart).toEqual({
      type: MarkerType.Arrow,
      color: "#475569",
      width: 16,
      height: 16,
    });
    expect(edge?.markerEnd).toEqual({
      type: MarkerType.ArrowClosed,
      color: "#475569",
      width: 16,
      height: 16,
    });
  });

  it("falls back to a free-floating connector node when anchor IDs are missing", () => {
    const objects: BoardObject[] = [
      {
        id: "conn-orphan",
        type: "connector",
        x: 20,
        y: 40,
        width: 100,
        height: 1,
        zIndex: -100,
        start: { x: 20, y: 40 },
        end: { x: 120, y: 40 },
        sourceId: "missing-a",
        targetId: "missing-b",
        strokeColor: "#64748b",
        strokeWidth: 2,
        lineStyle: "solid",
        startArrow: "none",
        endArrow: "none",
        updatedAt: ts,
        updatedBy: author,
      },
    ];

    const scene = mapBoardObjectsToFlow(objects);
    expect(scene.edges).toHaveLength(0);
    expect(scene.nodes).toHaveLength(1);
    expect(scene.nodes[0]?.type).toBe("connector");
  });
});
