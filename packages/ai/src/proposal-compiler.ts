import {
  DEFAULT_CONNECTOR,
  DEFAULT_FRAME,
  DEFAULT_SHAPE_DIMENSIONS,
  DEFAULT_SHAPE_STYLES,
  DEFAULT_STICKY_NOTE,
  OBJECT_LAYER_BASE,
  computeConnectorBounds,
  getBoardObjectBounds,
  getRectBounds,
} from "@mirro/canvas-engine";
import {
  TRANSACTION_ORIGINS,
  applyBoardDocMutation,
  createObjects,
  deleteObjects,
  listBoardObjectsFromDoc,
  moveObjects,
  updateObjects,
} from "@mirro/crdt";
import type {
  AiJobResult,
  AiJobUndoData,
  AiObjectUndoPatch,
  AiProposedOperationsSummary,
  BoardObject,
  ConnectorObject,
  DiagramNodeKind,
  FrameObject,
  ShapeKind,
  ShapeObject,
  StickyNoteObject,
} from "@mirro/shared";
import { randomUUID } from "node:crypto";
import type * as Y from "yjs";

const CLUSTER_PADDING = 36;
const CLUSTER_HEADER_HEIGHT = 56;
const CLUSTER_GAP_X = 64;
const CLUSTER_GAP_Y = 64;
const STICKY_GAP = 24;

const DIAGRAM_CELL_W = 240;
const DIAGRAM_CELL_H = 156;
const DIAGRAM_PADDING = 48;
const DIAGRAM_HEADER_HEIGHT = 52;
const BOARD_OFFSET_GAP = 96;

export interface ApplyAiResultContext {
  readonly appliedById: string;
  readonly jobId: string;
  readonly selectedItemIds?: readonly string[];
  readonly now?: string;
}

export interface ApplyAiResultOutput {
  readonly update: Uint8Array;
  readonly createdObjectIds: string[];
  readonly updatedObjectIds: string[];
  readonly previousObjects: AiObjectUndoPatch[];
  readonly summary: AiProposedOperationsSummary;
}

export interface RevertAiResultContext {
  readonly revertedById: string;
  readonly jobId: string;
  readonly now?: string;
}

export interface RevertAiResultOutput {
  readonly update: Uint8Array;
  readonly deletedObjectIds: string[];
  readonly restoredObjectIds: string[];
  readonly skippedObjectIds: string[];
}

function makeId(prefix: string): string {
  return `ai-${prefix}-${randomUUID().slice(0, 8)}`;
}

function hexToSoftRgba(hex: string, alpha = 0.1): string {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) {
    return DEFAULT_FRAME.backgroundColor;
  }
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    return DEFAULT_FRAME.backgroundColor;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function computeNextBandZIndex(objects: readonly BoardObject[], type: BoardObject["type"]): number {
  const base = OBJECT_LAYER_BASE[type];
  let max = base - 1;
  for (const obj of objects) {
    if (obj.type === type && obj.zIndex > max) {
      max = obj.zIndex;
    }
  }
  return max + 1;
}

function computeOpenAreaOrigin(objects: readonly BoardObject[]): { x: number; y: number } {
  if (objects.length === 0) {
    return { x: 80, y: 80 };
  }
  const bounds = getRectBounds(objects.map(getBoardObjectBounds));
  if (!bounds) {
    return { x: 80, y: 80 };
  }
  return {
    x: Math.round(bounds.x + bounds.width + BOARD_OFFSET_GAP),
    y: Math.round(bounds.y),
  };
}

function mapDiagramKindToShape(kind: DiagramNodeKind): {
  shapeKind: ShapeKind;
  fillColor: string;
  strokeColor: string;
  strokeWidth: number;
  textColor: string;
} {
  switch (kind) {
    case "decision":
      return { shapeKind: "diamond", ...DEFAULT_SHAPE_STYLES.diamond };
    case "start_end":
      return { shapeKind: "ellipse", ...DEFAULT_SHAPE_STYLES.ellipse };
    case "database":
      return {
        shapeKind: "rounded_rectangle",
        fillColor: "#f3e8ff",
        strokeColor: "#7c3aed",
        strokeWidth: 2,
        textColor: "#4c1d95",
      };
    case "service":
      return {
        shapeKind: "rounded_rectangle",
        fillColor: "#e0f2fe",
        strokeColor: "#0284c7",
        strokeWidth: 2,
        textColor: "#0c4a6e",
      };
    case "note":
      return {
        shapeKind: "rectangle",
        fillColor: "#fef9c3",
        strokeColor: "#ca8a04",
        strokeWidth: 2,
        textColor: "#713f12",
      };
    case "process":
    default:
      return { shapeKind: "rounded_rectangle", ...DEFAULT_SHAPE_STYLES.rounded_rectangle };
  }
}

interface CardSpec {
  readonly text: string;
  readonly backgroundColor: string;
}

function buildCardsForAnalysisResult(
  result: Exclude<AiJobResult, { type: "CLUSTER_NOTES" | "GENERATE_DIAGRAM" }>,
  selectedItemIds?: readonly string[],
): { frameTitle: string; cards: CardSpec[] } {
  const filterSet = selectedItemIds && selectedItemIds.length > 0 ? new Set(selectedItemIds) : null;

  switch (result.type) {
    case "SUMMARIZE_BOARD": {
      const cards: CardSpec[] = [
        { text: `Overview\n\n${result.overview}`, backgroundColor: "#bfdbfe" },
      ];
      if (result.keyPoints.length > 0) {
        cards.push({
          text: `Key Points\n\n${result.keyPoints.map((p) => `• ${p}`).join("\n")}`,
          backgroundColor: "#fef08a",
        });
      }
      if (result.openQuestions.length > 0) {
        cards.push({
          text: `Open Questions\n\n${result.openQuestions.map((q) => `• ${q}`).join("\n")}`,
          backgroundColor: "#fecdd3",
        });
      }
      for (const section of result.boardSections) {
        cards.push({
          text: `${section.heading}\n\n${section.summary}`,
          backgroundColor: "#bbf7d0",
        });
      }
      return { frameTitle: `AI Summary: ${result.title}`, cards };
    }

    case "EXTRACT_ACTION_ITEMS": {
      const items = filterSet ? result.items.filter((i) => filterSet.has(i.id)) : result.items;
      const cards: CardSpec[] = items.map((item) => {
        const owner = item.suggestedOwner ? `\nOwner: ${item.suggestedOwner}` : "";
        const bg =
          item.priority === "high"
            ? "#fecdd3"
            : item.priority === "medium"
              ? "#fef08a"
              : "#bbf7d0";
        return {
          text: `[${item.priority.toUpperCase()}] ${item.title}\n\n${item.description}${owner}`,
          backgroundColor: bg,
        };
      });
      return { frameTitle: "AI Action Items", cards };
    }

    case "DESIGN_CRITIQUE": {
      const issues = filterSet ? result.issues.filter((i) => filterSet.has(i.id)) : result.issues;
      const cards: CardSpec[] = [
        {
          text: `Critique Score: ${result.overallScore}/10\n\n${result.summary}`,
          backgroundColor: "#e9d5ff",
        },
      ];
      if (result.strengths.length > 0 && !filterSet) {
        cards.push({
          text: `Strengths\n\n${result.strengths.map((s) => `• ${s}`).join("\n")}`,
          backgroundColor: "#bbf7d0",
        });
      }
      for (const issue of issues) {
        const bg =
          issue.severity === "critical"
            ? "#fecdd3"
            : issue.severity === "warning"
              ? "#fed7aa"
              : "#bfdbfe";
        cards.push({
          text: `[${issue.severity.toUpperCase()}] ${issue.title}\n${issue.description}\n\nFix: ${issue.recommendation}`,
          backgroundColor: bg,
        });
      }
      return { frameTitle: "AI Design Critique", cards };
    }

    case "DETECT_THEMES": {
      const themes = filterSet ? result.themes.filter((t) => filterSet.has(t.id)) : result.themes;
      const cards: CardSpec[] = themes.map((theme) => ({
        text: `${theme.name} (${theme.frequency})\nSentiment: ${theme.sentiment}\n\n${theme.description}`,
        backgroundColor: "#bfdbfe",
      }));
      if (result.patterns.length > 0 && !filterSet) {
        cards.push({
          text: `Patterns\n\n${result.patterns.map((p) => `• ${p}`).join("\n")}`,
          backgroundColor: "#e9d5ff",
        });
      }
      if (result.gaps.length > 0 && !filterSet) {
        cards.push({
          text: `Gaps & Blind Spots\n\n${result.gaps.map((g) => `• ${g}`).join("\n")}`,
          backgroundColor: "#fed7aa",
        });
      }
      return { frameTitle: "AI Themes & Patterns", cards };
    }

    case "BRAINSTORM_SUGGESTIONS": {
      const suggestions = filterSet
        ? result.suggestions.filter((s) => filterSet.has(s.id))
        : result.suggestions;
      const cards: CardSpec[] = suggestions.map((s) => ({
        text: `[${s.category}] ${s.title}\n\n${s.prompt}\n\nWhy: ${s.rationale}`,
        backgroundColor: "#fef08a",
      }));
      if (result.recommendedNextSteps.length > 0 && !filterSet) {
        cards.push({
          text: `Next Steps\n\n${result.recommendedNextSteps.map((step) => `• ${step}`).join("\n")}`,
          backgroundColor: "#bbf7d0",
        });
      }
      return { frameTitle: "AI Brainstorm Suggestions", cards };
    }
  }
}

/**
 * Computes lightweight preview counts so the UI can show what an AI proposal
 * will create or move before the user approves it.
 */
export function summarizeProposedOperations(
  result: AiJobResult,
  currentObjects: readonly BoardObject[],
): AiProposedOperationsSummary {
  const existingIds = new Set(currentObjects.map((o) => o.id));
  switch (result.type) {
    case "CLUSTER_NOTES": {
      const moveCount = result.clusters.reduce(
        (sum, cluster) => sum + cluster.noteIds.filter((id) => existingIds.has(id)).length,
        0,
      );
      return {
        createsCount: result.clusters.length,
        movesCount: moveCount,
        updatesCount: moveCount,
        clusterCount: result.clusters.length,
      };
    }
    case "GENERATE_DIAGRAM":
      return {
        createsCount: 1 + result.nodes.length + result.edges.length,
        movesCount: 0,
        updatesCount: 0,
        nodeCount: result.nodes.length,
        edgeCount: result.edges.length,
      };
    case "SUMMARIZE_BOARD": {
      const cards = buildCardsForAnalysisResult(result).cards.length;
      return { createsCount: 1 + cards, movesCount: 0, updatesCount: 0, itemCount: cards };
    }
    case "EXTRACT_ACTION_ITEMS": {
      const itemCount = result.items.length;
      return {
        createsCount: itemCount > 0 ? 1 + itemCount : 0,
        movesCount: 0,
        updatesCount: 0,
        itemCount,
      };
    }
    case "DESIGN_CRITIQUE": {
      const cards = buildCardsForAnalysisResult(result).cards.length;
      return { createsCount: 1 + cards, movesCount: 0, updatesCount: 0, itemCount: result.issues.length };
    }
    case "DETECT_THEMES": {
      const cards = buildCardsForAnalysisResult(result).cards.length;
      return { createsCount: 1 + cards, movesCount: 0, updatesCount: 0, itemCount: result.themes.length };
    }
    case "BRAINSTORM_SUGGESTIONS": {
      const cards = buildCardsForAnalysisResult(result).cards.length;
      return {
        createsCount: 1 + cards,
        movesCount: 0,
        updatesCount: 0,
        itemCount: result.suggestions.length,
      };
    }
  }
}

/**
 * Compiles a validated `AiJobResult` into normal board objects and applies them
 * atomically inside a single Yjs transaction using `packages/crdt` with origin
 * `TRANSACTION_ORIGINS.AI_WORKER`.
 */
export function applyAiResultToDoc(
  doc: Y.Doc,
  result: AiJobResult,
  context: ApplyAiResultContext,
): ApplyAiResultOutput {
  const now = context.now ?? new Date().toISOString();
  const origin = {
    source: TRANSACTION_ORIGINS.AI_WORKER,
    label: `ai:${result.type}:${context.jobId}`,
    actorId: context.appliedById,
  } as const;

  const existingObjects = listBoardObjectsFromDoc(doc);
  const existingById = new Map(existingObjects.map((o) => [o.id, o]));
  const createdObjects: BoardObject[] = [];
  const moveTargets: { id: string; x: number; y: number }[] = [];
  const parentUpdates: { id: string; patch: Record<string, unknown> }[] = [];

  let nextFrameZ = computeNextBandZIndex(existingObjects, "frame");
  let nextShapeZ = computeNextBandZIndex(existingObjects, "shape");
  let nextStickyZ = computeNextBandZIndex(existingObjects, "sticky_note");
  let nextConnectorZ = computeNextBandZIndex(existingObjects, "connector");

  if (result.type === "CLUSTER_NOTES") {
    const referencedNoteObjects: BoardObject[] = [];
    for (const cluster of result.clusters) {
      for (const noteId of cluster.noteIds) {
        const obj = existingById.get(noteId);
        if (obj && obj.type === "sticky_note") {
          referencedNoteObjects.push(obj);
        }
      }
    }
    const anchorBounds =
      referencedNoteObjects.length > 0
        ? getRectBounds(referencedNoteObjects.map(getBoardObjectBounds))
        : null;
    const startOrigin = anchorBounds
      ? { x: Math.round(anchorBounds.x), y: Math.round(anchorBounds.y) }
      : computeOpenAreaOrigin(existingObjects);

    const maxClustersPerRow = Math.min(3, Math.max(1, result.clusters.length));
    let cursorX = startOrigin.x;
    let cursorY = startOrigin.y;
    let rowMaxHeight = 0;

    result.clusters.forEach((cluster, index) => {
      const notes = cluster.noteIds
        .map((id) => existingById.get(id))
        .filter((obj): obj is StickyNoteObject => Boolean(obj && obj.type === "sticky_note"));
      if (notes.length === 0) {
        return;
      }

      const cols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(notes.length))));
      const rows = Math.ceil(notes.length / cols);
      const cellW = Math.max(
        DEFAULT_STICKY_NOTE.width,
        ...notes.map((n) => Math.round(n.width)),
      );
      const cellH = Math.max(
        DEFAULT_STICKY_NOTE.height,
        ...notes.map((n) => Math.round(n.height)),
      );

      const frameW = CLUSTER_PADDING * 2 + cols * cellW + (cols - 1) * STICKY_GAP;
      const frameH =
        CLUSTER_HEADER_HEIGHT + CLUSTER_PADDING + rows * cellH + (rows - 1) * STICKY_GAP;

      if (index > 0 && index % maxClustersPerRow === 0) {
        cursorX = startOrigin.x;
        cursorY += rowMaxHeight + CLUSTER_GAP_Y;
        rowMaxHeight = 0;
      }

      const frameId = makeId("frame");
      const frame: FrameObject = {
        id: frameId,
        type: "frame",
        x: cursorX,
        y: cursorY,
        width: frameW,
        height: frameH,
        zIndex: nextFrameZ++,
        title: cluster.label,
        backgroundColor: hexToSoftRgba(cluster.colorHex, 0.08),
        borderColor: cluster.colorHex,
        updatedAt: now,
        updatedBy: context.appliedById,
      };
      createdObjects.push(frame);

      notes.forEach((note, noteIdx) => {
        const col = noteIdx % cols;
        const row = Math.floor(noteIdx / cols);
        moveTargets.push({
          id: note.id,
          x: cursorX + CLUSTER_PADDING + col * (cellW + STICKY_GAP),
          y: cursorY + CLUSTER_HEADER_HEIGHT + row * (cellH + STICKY_GAP),
        });
        parentUpdates.push({
          id: note.id,
          patch: {
            parentId: frameId,
            updatedAt: now,
            updatedBy: context.appliedById,
          },
        });
      });

      cursorX += frameW + CLUSTER_GAP_X;
      rowMaxHeight = Math.max(rowMaxHeight, frameH);
    });
  } else if (result.type === "GENERATE_DIAGRAM") {
    const originPos = computeOpenAreaOrigin(existingObjects);
    const maxCol = Math.max(0, ...result.nodes.map((n) => n.column));
    const maxRow = Math.max(0, ...result.nodes.map((n) => n.row));
    const frameW = DIAGRAM_PADDING * 2 + (maxCol + 1) * DIAGRAM_CELL_W;
    const frameH = DIAGRAM_HEADER_HEIGHT + DIAGRAM_PADDING + (maxRow + 1) * DIAGRAM_CELL_H;

    const frameId = makeId("frame");
    const frame: FrameObject = {
      id: frameId,
      type: "frame",
      x: originPos.x,
      y: originPos.y,
      width: frameW,
      height: frameH,
      zIndex: nextFrameZ++,
      title: result.title,
      backgroundColor: DEFAULT_FRAME.backgroundColor,
      borderColor: "#6366f1",
      updatedAt: now,
      updatedBy: context.appliedById,
    };
    createdObjects.push(frame);

    const shapeByKey = new Map<string, ShapeObject>();
    for (const node of result.nodes) {
      const style = mapDiagramKindToShape(node.kind);
      const dims = DEFAULT_SHAPE_DIMENSIONS[style.shapeKind];
      const cellCenterX =
        originPos.x + DIAGRAM_PADDING + node.column * DIAGRAM_CELL_W + DIAGRAM_CELL_W / 2;
      const cellCenterY =
        originPos.y + DIAGRAM_HEADER_HEIGHT + node.row * DIAGRAM_CELL_H + DIAGRAM_CELL_H / 2;

      const shape: ShapeObject = {
        id: makeId("node"),
        type: "shape",
        shapeKind: style.shapeKind,
        x: Math.round(cellCenterX - dims.width / 2),
        y: Math.round(cellCenterY - dims.height / 2),
        width: dims.width,
        height: dims.height,
        zIndex: nextShapeZ++,
        parentId: frameId,
        fillColor: style.fillColor,
        strokeColor: style.strokeColor,
        strokeWidth: style.strokeWidth,
        text: node.description ? `${node.label}\n${node.description}` : node.label,
        textColor: style.textColor,
        updatedAt: now,
        updatedBy: context.appliedById,
      };
      shapeByKey.set(node.key, shape);
      createdObjects.push(shape);
    }

    for (const edge of result.edges) {
      const from = shapeByKey.get(edge.fromKey);
      const to = shapeByKey.get(edge.toKey);
      if (!from || !to) {
        continue;
      }

      const horizontal = Math.abs(to.x - from.x) >= Math.abs(to.y - from.y);
      const start = horizontal
        ? to.x >= from.x
          ? { x: from.x + from.width, y: from.y + from.height / 2 }
          : { x: from.x, y: from.y + from.height / 2 }
        : to.y >= from.y
          ? { x: from.x + from.width / 2, y: from.y + from.height }
          : { x: from.x + from.width / 2, y: from.y };
      const end = horizontal
        ? to.x >= from.x
          ? { x: to.x, y: to.y + to.height / 2 }
          : { x: to.x + to.width, y: to.y + to.height / 2 }
        : to.y >= from.y
          ? { x: to.x + to.width / 2, y: to.y }
          : { x: to.x + to.width / 2, y: to.y + to.height };

      const bounds = computeConnectorBounds(start, end);
      const connector: ConnectorObject = {
        id: makeId("edge"),
        type: "connector",
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        zIndex: nextConnectorZ++,
        parentId: frameId,
        start,
        end,
        strokeColor: DEFAULT_CONNECTOR.strokeColor,
        strokeWidth: DEFAULT_CONNECTOR.strokeWidth,
        lineStyle: edge.lineStyle,
        startArrow: "none",
        endArrow: "arrow",
        sourceId: from.id,
        targetId: to.id,
        routeType: "orthogonal",
        updatedAt: now,
        updatedBy: context.appliedById,
      };
      createdObjects.push(connector);
    }
  } else {
    const { frameTitle, cards } = buildCardsForAnalysisResult(result, context.selectedItemIds);
    if (cards.length > 0) {
      const originPos = computeOpenAreaOrigin(existingObjects);
      const cols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(cards.length))));
      const rows = Math.ceil(cards.length / cols);
      const noteW = 240;
      const noteH = 190;
      const frameW = CLUSTER_PADDING * 2 + cols * noteW + (cols - 1) * STICKY_GAP;
      const frameH =
        CLUSTER_HEADER_HEIGHT + CLUSTER_PADDING + rows * noteH + (rows - 1) * STICKY_GAP;

      const frameId = makeId("frame");
      const frame: FrameObject = {
        id: frameId,
        type: "frame",
        x: originPos.x,
        y: originPos.y,
        width: frameW,
        height: frameH,
        zIndex: nextFrameZ++,
        title: frameTitle,
        backgroundColor: DEFAULT_FRAME.backgroundColor,
        borderColor: "#3b5bfd",
        updatedAt: now,
        updatedBy: context.appliedById,
      };
      createdObjects.push(frame);

      cards.forEach((card, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const note: StickyNoteObject = {
          id: makeId("note"),
          type: "sticky_note",
          x: originPos.x + CLUSTER_PADDING + col * (noteW + STICKY_GAP),
          y: originPos.y + CLUSTER_HEADER_HEIGHT + row * (noteH + STICKY_GAP),
          width: noteW,
          height: noteH,
          zIndex: nextStickyZ++,
          parentId: frameId,
          text: card.text,
          backgroundColor: card.backgroundColor,
          textColor: DEFAULT_STICKY_NOTE.textColor,
          rotation: 0,
          updatedAt: now,
          updatedBy: context.appliedById,
        };
        createdObjects.push(note);
      });
    }
  }

  // Snapshot pre-apply fields for objects modified by this AI operation so any
  // authorized collaborator can undo without clobbering unrelated concurrent edits.
  const modifiedIds = new Set<string>([
    ...moveTargets.map((t) => t.id),
    ...parentUpdates.map((u) => u.id),
  ]);
  const previousObjects: AiObjectUndoPatch[] = [];
  for (const id of modifiedIds) {
    const current = existingById.get(id);
    if (!current) {
      continue;
    }
    previousObjects.push({
      id: current.id,
      x: current.x,
      y: current.y,
      parentId: current.parentId ?? null,
      updatedAt: current.updatedAt,
      updatedBy: current.updatedBy,
    });
  }

  // Apply all mutations in ONE atomic Yjs transaction through packages/crdt.
  const combined = applyBoardDocMutation(doc, origin, () => {
    if (createdObjects.length > 0) {
      createObjects(doc, createdObjects, origin);
    }
    if (moveTargets.length > 0) {
      moveObjects(doc, moveTargets, origin, { actorId: context.appliedById, now });
    }
    if (parentUpdates.length > 0) {
      updateObjects(doc, parentUpdates, origin);
    }
  });

  return {
    update: combined,
    createdObjectIds: createdObjects.map((o) => o.id),
    updatedObjectIds: Array.from(modifiedIds),
    previousObjects,
    summary: summarizeProposedOperations(result, existingObjects),
  };
}

/**
 * Reverts a previously applied AI job atomically inside a single Yjs transaction
 * through `packages/crdt`. Deletes objects created by the job (skipping any that
 * were already deleted) and restores only AI-modified fields on existing objects
 * (`x`, `y`, `parentId`, metadata) so concurrent text/style edits are preserved.
 */
export function revertAiResultInDoc(
  doc: Y.Doc,
  undoData: Pick<AiJobUndoData, "createdObjectIds" | "previousObjects">,
  context: RevertAiResultContext,
): RevertAiResultOutput {
  const now = context.now ?? new Date().toISOString();
  const origin = {
    source: TRANSACTION_ORIGINS.AI_WORKER,
    label: `ai-undo:${context.jobId}`,
    actorId: context.revertedById,
  } as const;

  const existingById = new Map(listBoardObjectsFromDoc(doc).map((o) => [o.id, o]));
  const createdToDelete: string[] = [];
  const patchesToRestore: { id: string; patch: Record<string, unknown> }[] = [];
  const skippedObjectIds: string[] = [];

  for (const id of new Set(undoData.createdObjectIds)) {
    if (existingById.has(id)) {
      createdToDelete.push(id);
    } else {
      skippedObjectIds.push(id);
    }
  }

  const createdSet = new Set(undoData.createdObjectIds);
  for (const prev of undoData.previousObjects) {
    if (createdSet.has(prev.id)) {
      continue;
    }
    const current = existingById.get(prev.id);
    if (!current) {
      skippedObjectIds.push(prev.id);
      continue;
    }
    const patch: Record<string, unknown> = {
      x: prev.x,
      y: prev.y,
      parentId: prev.parentId === null ? undefined : prev.parentId,
      updatedAt: now,
      updatedBy: context.revertedById,
    };
    if (current.type === "connector") {
      const dx = prev.x - current.x;
      const dy = prev.y - current.y;
      patch["start"] = { x: current.start.x + dx, y: current.start.y + dy };
      patch["end"] = { x: current.end.x + dx, y: current.end.y + dy };
    }
    patchesToRestore.push({ id: prev.id, patch });
  }

  const update = applyBoardDocMutation(doc, origin, () => {
    if (createdToDelete.length > 0) {
      deleteObjects(doc, createdToDelete, origin);
    }
    if (patchesToRestore.length > 0) {
      updateObjects(doc, patchesToRestore, origin);
    }
  });

  return {
    update,
    deletedObjectIds: createdToDelete,
    restoredObjectIds: patchesToRestore.map((p) => p.id),
    skippedObjectIds,
  };
}
