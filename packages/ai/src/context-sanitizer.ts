import {
  AI_INPUT_LIMITS,
  type AiJobType,
  type BoardObject,
} from "@mirro/shared";

// Strip ASCII control characters except tab, LF, and CR.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

// Neutralize closing/opening delimiter sequences inside untrusted content
// so board notes or prompts cannot break out of structured prompt blocks.
const DELIMITER_TAGS_RE = /<\/?\s*(board_data|user_request|system_instructions)\s*>/gi;

export interface SanitizedBoardContext {
  readonly boardTitle: string;
  readonly serializedContext: string;
  readonly includedObjectIds: readonly string[];
  readonly includedObjectIdSet: ReadonlySet<string>;
  readonly eligibleStickyNoteIds: readonly string[];
  readonly eligibleStickyNoteIdSet: ReadonlySet<string>;
  readonly totalBoardObjects: number;
  readonly truncated: boolean;
  readonly omittedCount: number;
}

export interface BuildBoardContextOptions {
  readonly type: AiJobType;
  readonly boardTitle?: string;
  readonly selectedObjectIds?: readonly string[];
  readonly maxObjects?: number;
  readonly maxTextPerObjectChars?: number;
  readonly maxTotalContextChars?: number;
}

interface MinimalContextObject {
  id: string;
  type: BoardObject["type"];
  text?: string;
  title?: string;
  shapeKind?: string;
  sourceId?: string;
  targetId?: string;
  parentId?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

/**
 * Sanitizes untrusted text originating from board objects or user prompts before
 * embedding it into model messages.
 */
export function sanitizeUntrustedText(raw: string, maxChars: number): string {
  const cleaned = raw
    .replace(CONTROL_CHARS_RE, "")
    .replace(DELIMITER_TAGS_RE, "[removed-tag]")
    .trim();
  if (cleaned.length <= maxChars) {
    return cleaned;
  }
  return `${cleaned.slice(0, Math.max(0, maxChars - 1))}…`;
}

function includeSpatialCoords(type: AiJobType): boolean {
  return type === "CLUSTER_NOTES" || type === "DESIGN_CRITIQUE";
}

function toMinimalObject(
  object: BoardObject,
  maxTextChars: number,
  withCoords: boolean,
): MinimalContextObject {
  const item: MinimalContextObject = {
    id: object.id,
    type: object.type,
  };

  if (withCoords) {
    item.x = Math.round(object.x);
    item.y = Math.round(object.y);
    item.w = Math.round(object.width);
    item.h = Math.round(object.height);
  }

  if (object.parentId) {
    item.parentId = object.parentId;
  }

  switch (object.type) {
    case "sticky_note":
      item.text = sanitizeUntrustedText(object.text, maxTextChars);
      break;
    case "shape":
      item.shapeKind = object.shapeKind;
      if (object.text) {
        item.text = sanitizeUntrustedText(object.text, maxTextChars);
      }
      break;
    case "text":
      item.text = sanitizeUntrustedText(object.text, maxTextChars);
      break;
    case "frame":
      item.title = sanitizeUntrustedText(object.title, maxTextChars);
      break;
    case "connector":
      if (object.sourceId) item.sourceId = object.sourceId;
      if (object.targetId) item.targetId = object.targetId;
      break;
  }

  return item;
}

/**
 * Serializes only the minimal, sanitized subset of board objects needed for an AI job.
 * Never includes user emails, tokens, permissions, internal metadata, or other boards' data.
 */
export function buildBoardContextForAi(
  objects: readonly BoardObject[],
  options: BuildBoardContextOptions,
): SanitizedBoardContext {
  const maxObjects = options.maxObjects ?? AI_INPUT_LIMITS.maxObjectsInContext;
  const maxTextChars = options.maxTextPerObjectChars ?? AI_INPUT_LIMITS.maxTextPerObjectChars;
  const maxTotalChars = options.maxTotalContextChars ?? AI_INPUT_LIMITS.maxTotalContextChars;
  const withCoords = includeSpatialCoords(options.type);
  const selectedSet = new Set(options.selectedObjectIds ?? []);

  // Filter target pool:
  // - If user selected objects, prioritize strictly those IDs.
  // - For CLUSTER_NOTES, include only sticky notes.
  // - For GENERATE_DIAGRAM, board context is optional/lightweight (titles + labels).
  let candidates: BoardObject[];
  if (selectedSet.size > 0) {
    candidates = objects.filter((obj) => selectedSet.has(obj.id));
  } else {
    candidates = [...objects];
  }

  if (options.type === "CLUSTER_NOTES") {
    candidates = candidates.filter((obj) => obj.type === "sticky_note");
  }

  // Deterministic ordering so context is stable across retries and tests.
  candidates.sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));

  const includedObjects: MinimalContextObject[] = [];
  const includedObjectIds: string[] = [];
  const eligibleStickyNoteIds: string[] = [];

  let charBudgetUsed = 2; // opening + closing array brackets
  let truncated = false;

  for (const obj of candidates) {
    if (includedObjects.length >= maxObjects) {
      truncated = true;
      break;
    }

    const minimal = toMinimalObject(obj, maxTextChars, withCoords);
    const serializedEntry = JSON.stringify(minimal);
    const entryCost = serializedEntry.length + (includedObjects.length > 0 ? 1 : 0);

    if (includedObjects.length > 0 && charBudgetUsed + entryCost > maxTotalChars) {
      truncated = true;
      break;
    }

    includedObjects.push(minimal);
    includedObjectIds.push(obj.id);
    if (obj.type === "sticky_note") {
      eligibleStickyNoteIds.push(obj.id);
    }
    charBudgetUsed += entryCost;
  }

  const omittedCount = Math.max(0, candidates.length - includedObjects.length);
  const boardTitle = sanitizeUntrustedText(options.boardTitle ?? "Untitled board", 120);
  const serializedContext = JSON.stringify({
    boardTitle,
    objectCount: includedObjects.length,
    truncated,
    omittedCount,
    objects: includedObjects,
  });

  return {
    boardTitle,
    serializedContext,
    includedObjectIds,
    includedObjectIdSet: new Set(includedObjectIds),
    eligibleStickyNoteIds,
    eligibleStickyNoteIdSet: new Set(eligibleStickyNoteIds),
    totalBoardObjects: objects.length,
    truncated,
    omittedCount,
  };
}

/**
 * Wraps untrusted board JSON and optional user instructions in explicitly
 * delimited data tags so prompt injection attempts cannot impersonate system instructions.
 */
export function buildDelimitedUserMessage(input: {
  readonly serializedContext: string;
  readonly userPrompt?: string | null;
  readonly instructionSummary: string;
}): string {
  const parts: string[] = [input.instructionSummary];

  if (input.userPrompt && input.userPrompt.trim().length > 0) {
    const safePrompt = sanitizeUntrustedText(input.userPrompt, AI_INPUT_LIMITS.maxPromptChars);
    parts.push(`<user_request>\n${safePrompt}\n</user_request>`);
  }

  parts.push(`<board_data>\n${input.serializedContext}\n</board_data>`);
  return parts.join("\n\n");
}
