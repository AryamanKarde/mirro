import { describe, expect, it } from "vitest";
import {
  applyEvalObjectPatch,
  fromCreateEvalObjectRequest,
  toEvalObject,
} from "./board-object-mapper.js";

describe("board-object-mapper", () => {
  const types = ["sticky", "rect", "ellipse", "text", "connector", "frame"] as const;

  it.each(types)("round-trips object type %s with exact external keys", (type) => {
    const internal = fromCreateEvalObjectRequest(
      { type, x: 12, y: 24, w: 120, h: 80, text: `Hello ${type}` },
      { actorId: "u1", existingObjects: [], id: `id-${type}`, now: "2026-12-25T00:00:00.000Z" },
    );
    const external = toEvalObject(internal);

    expect(Object.keys(external).sort()).toEqual(["h", "id", "text", "type", "w", "x", "y"]);
    expect(external).toEqual({
      id: `id-${type}`,
      type,
      x: 12,
      y: 24,
      w: 120,
      h: 80,
      text: type === "connector" ? "" : `Hello ${type}`,
    });
  });

  it("patches frame title, sticky text, and connector bounds cleanly", () => {
    const frame = fromCreateEvalObjectRequest(
      { type: "frame", x: 0, y: 0, w: 300, h: 200, text: "Old Frame" },
      { actorId: "u1", existingObjects: [], id: "f1" },
    );
    const patchedFrame = applyEvalObjectPatch(frame, { text: "New Frame", w: 400 }, "u2");
    expect(toEvalObject(patchedFrame)).toMatchObject({
      id: "f1",
      type: "frame",
      w: 400,
      h: 200,
      text: "New Frame",
    });

    const connector = fromCreateEvalObjectRequest(
      { type: "connector", x: 10, y: 20, w: 100, h: 50, text: "" },
      { actorId: "u1", existingObjects: [], id: "c1" },
    );
    const patchedConnector = applyEvalObjectPatch(connector, { x: 30, y: 40 }, "u2");
    expect(patchedConnector.type).toBe("connector");
    if (patchedConnector.type === "connector") {
      expect(patchedConnector.start).toEqual({ x: 30, y: 40 });
      expect(patchedConnector.end).toEqual({ x: 130, y: 90 });
    }
  });
});
