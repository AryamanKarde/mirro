import { BoardObjectSchema, BOARD_TEMPLATE_IDS } from "@mirro/shared";
import { describe, expect, it } from "vitest";
import { buildSingleImagePdf } from "./export-pdf.js";
import { exportBoardToSvg } from "./export-svg.js";
import {
  createFrame,
  createShape,
  createStickyNote,
  createTextObject,
  createConnector,
} from "./object-factory.js";
import {
  computeRotationAngleDegrees,
  normalizeRotationDegrees,
  rotatePoint,
  snapRotationDegrees,
} from "./object-interactions.js";
import { safeDeserializeBoardSnapshot } from "./serialization.js";
import { BOARD_TEMPLATES, buildTemplateObjects } from "./templates.js";

const TS = "2026-12-25T12:00:00.000Z";

describe("board templates", () => {
  it("exposes all 6 required templates with valid schema-conforming objects", () => {
    expect(BOARD_TEMPLATES).toHaveLength(6);
    const ids = BOARD_TEMPLATES.map((t) => t.id).sort();
    expect(ids).toEqual([...BOARD_TEMPLATE_IDS].sort());

    for (const template of BOARD_TEMPLATES) {
      const objects = buildTemplateObjects(template.id, {
        now: () => TS,
        updatedBy: "test-user",
      });
      expect(objects.length).toBeGreaterThan(5);
      const seenIds = new Set<string>();
      for (const obj of objects) {
        expect(() => BoardObjectSchema.parse(obj)).not.toThrow();
        expect(seenIds.has(obj.id)).toBe(false);
        seenIds.add(obj.id);
      }
      // Verify referential integrity for parentId, sourceId, targetId inside every template
      for (const obj of objects) {
        if (obj.parentId) {
          expect(seenIds.has(obj.parentId)).toBe(true);
        }
        if (obj.type === "connector") {
          if (obj.sourceId) expect(seenIds.has(obj.sourceId)).toBe(true);
          if (obj.targetId) expect(seenIds.has(obj.targetId)).toBe(true);
        }
      }
    }
  });

  it("creates independent object IDs and references when prefixed for duplication", () => {
    const a = buildTemplateObjects("mind_map", { idPrefix: "copy-a", now: () => TS });
    const b = buildTemplateObjects("mind_map", { idPrefix: "copy-b", now: () => TS });
    const idsA = new Set(a.map((o) => o.id));
    for (const obj of b) {
      expect(idsA.has(obj.id)).toBe(false);
    }
    // Mutating copy B does not affect copy A
    if (b[0] && "title" in b[0]) {
      b[0].title = "Mutated";
    }
    expect("title" in a[0]! ? a[0].title : "").not.toBe("Mutated");
  });
});

describe("SVG & PDF export", () => {
  it("exports full board and selection with formatting, connectors, and XML escaping", () => {
    const ctx = { now: () => TS, updatedBy: "tester" };
    const frame = createFrame({ id: "f1", x: 0, y: 0, width: 500, height: 300, title: `A & <B> "Frame"` }, ctx);
    const note = createStickyNote(
      {
        id: "n1",
        x: 20,
        y: 40,
        width: 320,
        height: 120,
        text: `Bold <script>alert(1)</script>`,
        backgroundColor: "#fef08a",
        rotation: 2,
      },
      ctx,
    );
    const formattedNote = {
      ...note,
      fontWeight: "bold" as const,
      fontStyle: "italic" as const,
      underline: true,
      strikethrough: true,
      align: "center" as const,
    };
    const shape = createShape(
      { id: "s1", shapeKind: "diamond", x: 280, y: 40, width: 150, height: 110, text: "Decision" },
      ctx,
    );
    const text = createTextObject(
      { id: "t1", x: 20, y: 200, width: 220, height: 32, text: "Formatted line", fontSize: 18, align: "right" },
      ctx,
    );
    const conn = createConnector(
      {
        id: "c1",
        start: { x: 200, y: 100 },
        end: { x: 280, y: 95 },
        sourceId: "n1",
        targetId: "s1",
        routeType: "orthogonal",
        lineStyle: "dashed",
        startArrow: "open_arrow",
        endArrow: "arrow",
      },
      ctx,
    );

    const all = [frame, formattedNote, shape, text, conn];
    const full = exportBoardToSvg(all, { scope: "board", title: "My <Board>" });
    expect(full.objectCount).toBe(5);
    expect(full.svg).toContain("<svg");
    expect(full.svg).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(full.svg).not.toContain("<script>");
    expect(full.svg).toContain('font-weight="700"');
    expect(full.svg).toContain('font-style="italic"');
    expect(full.svg).toContain("underline line-through");
    expect(full.svg).toContain('marker-end="url(#arrow-');
    expect(full.svg).toContain('marker-start="url(#arrow-');
    expect(full.svg).toContain('stroke-dasharray="6 6"');
    expect(full.svg).toContain("polygon");

    const sel = exportBoardToSvg(all, { scope: "selection", selectedIds: ["s1"] });
    expect(sel.objectCount).toBe(1);
    expect(sel.svg).toContain("Decision");
    expect(sel.svg).not.toContain("Formatted line");
  });

  it("handles 2,000 objects in SVG export efficiently", () => {
    const ctx = { now: () => TS, updatedBy: "perf" };
    const objects = Array.from({ length: 2000 }, (_, i) =>
      createStickyNote(
        {
          id: `n-${i}`,
          x: (i % 50) * 180,
          y: Math.floor(i / 50) * 150,
          width: 150,
          height: 120,
          text: `Note ${i}`,
        },
        ctx,
      ),
    );
    const start = performance.now();
    const res = exportBoardToSvg(objects);
    const elapsedMs = performance.now() - start;
    expect(res.objectCount).toBe(2000);
    expect(res.svg.length).toBeGreaterThan(100_000);
    expect(elapsedMs).toBeLessThan(2000);
  });

  it("builds a structurally valid single-page PDF 1.4 document", () => {
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    const pdf = buildSingleImagePdf({
      jpegBytes: fakeJpeg,
      widthPx: 3200,
      heightPx: 1800,
      title: "Test (Board)",
    });
    const text = new TextDecoder("latin1").decode(pdf);
    expect(text.startsWith("%PDF-1.4\n")).toBe(true);
    expect(text).toContain("/Filter /DCTDecode");
    expect(text).toContain("/Title (Test \\(Board\\))");
    expect(text).toContain("xref\n0 7\n");
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
  });
});

describe("hardened JSON import validation", () => {
  it("rejects oversized payloads, forbidden prototype keys, and reports dangling references", () => {
    const tooLarge = safeDeserializeBoardSnapshot("x".repeat(200), {}, { maxBytes: 100 });
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) expect(tooLarge.code).toBe("LIMIT_EXCEEDED");

    const protoPayload = `{"version":1,"meta":{"id":"b1","title":"T","createdAt":"${TS}","updatedAt":"${TS}"},"objects":[],"__proto__":{"polluted":true}}`;
    const protoRes = safeDeserializeBoardSnapshot(protoPayload);
    expect(protoRes.ok).toBe(false);

    const danglingPayload = JSON.stringify({
      version: 1,
      meta: { id: "b1", title: "Dangling", createdAt: TS, updatedAt: TS },
      objects: [
        createConnector(
          {
            id: "c-dangling",
            start: { x: 0, y: 0 },
            end: { x: 100, y: 0 },
            sourceId: "missing-src",
            targetId: "missing-tgt",
          },
          { now: () => TS, updatedBy: "u" },
        ),
      ],
    });
    const danglingRes = safeDeserializeBoardSnapshot(danglingPayload);
    expect(danglingRes.ok).toBe(true);
    if (danglingRes.ok) {
      expect(danglingRes.warnings.map((w) => w.code)).toEqual([
        "DANGLING_CONNECTOR_SOURCE",
        "DANGLING_CONNECTOR_TARGET",
      ]);
    }
  });
});

describe("rotation helpers and SVG export", () => {
  it("normalizes, snaps, and computes rotation angles accurately", () => {
    expect(normalizeRotationDegrees(0)).toBe(0);
    expect(normalizeRotationDegrees(-0)).toBe(0);
    expect(normalizeRotationDegrees(360)).toBe(0);
    expect(normalizeRotationDegrees(190)).toBe(-170);
    expect(normalizeRotationDegrees(-190)).toBe(170);
    expect(normalizeRotationDegrees(-180)).toBe(180);

    expect(snapRotationDegrees(1.2, { magneticThreshold: 1.5 })).toBe(0);
    expect(snapRotationDegrees(88.8, { magneticThreshold: 1.5 })).toBe(90);
    expect(snapRotationDegrees(22, { step: 15 })).toBe(15);
    expect(snapRotationDegrees(23, { step: 15 })).toBe(30);

    expect(computeRotationAngleDegrees({ x: 50, y: 50 }, { x: 50, y: 0 })).toBe(0);
    expect(computeRotationAngleDegrees({ x: 50, y: 50 }, { x: 100, y: 50 })).toBe(90);
    expect(computeRotationAngleDegrees({ x: 50, y: 50 }, { x: 50, y: 100 })).toBe(180);
    expect(computeRotationAngleDegrees({ x: 50, y: 50 }, { x: 0, y: 50 })).toBe(-90);

    const rotatedVec = rotatePoint({ x: 10, y: 0 }, Math.PI / 2);
    expect(rotatedVec.x).toBeCloseTo(0, 5);
    expect(rotatedVec.y).toBeCloseTo(10, 5);
  });

  it("exports SVG rotate transforms for rotated shapes and text objects", () => {
    const ctx = { now: () => TS, updatedBy: "tester" };
    const shape = {
      ...createShape({ id: "rs1", shapeKind: "rectangle", x: 10, y: 20, width: 100, height: 60 }, ctx),
      rotation: 30,
    };
    const text = {
      ...createTextObject({ id: "rt1", x: 200, y: 40, width: 120, height: 30, text: "Tilted" }, ctx),
      rotation: -15,
    };
    expect(() => BoardObjectSchema.parse(shape)).not.toThrow();
    expect(() => BoardObjectSchema.parse(text)).not.toThrow();

    const exported = exportBoardToSvg([shape, text], { scope: "board" });
    expect(exported.svg).toContain('transform="rotate(30 60 50)"');
    expect(exported.svg).toContain('transform="rotate(-15 260 55)"');
  });
});
