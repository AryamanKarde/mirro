import { AI_INPUT_LIMITS, type AiJobType } from "@mirro/shared";
import type { z } from "zod";
import { SAFE_CLUSTER_PALETTE } from "./constants.js";

export type JsonExtractionResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason: string };

/**
 * Normalizes `message.content` across OpenAI and OpenAI-compatible providers
 * (handles both plain strings and array content-part payloads).
 */
export function extractCompletionText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === "string") {
      parts.push(part);
    } else if (part && typeof part === "object") {
      const record = part as { type?: unknown; text?: unknown };
      if ((record.type === "text" || record.type === undefined) && typeof record.text === "string") {
        parts.push(record.text);
      }
    }
  }
  return parts.join("\n");
}

function tryParseJson(raw: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

function findBalancedJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start === -1) {
    return null;
  }
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }
  return null;
}

/**
 * Extracts a JSON payload from raw model output, tolerating markdown code fences
 * and brief leading/trailing prose emitted by non-strict or open-weights models.
 */
export function extractJsonPayload(rawText: string): JsonExtractionResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, reason: "AI provider returned no structured output." };
  }

  const direct = tryParseJson(trimmed);
  if (direct.ok) {
    return direct;
  }

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenceMatch?.[1]) {
    const fenced = tryParseJson(fenceMatch[1].trim());
    if (fenced.ok) {
      return fenced;
    }
  }

  const balanced = findBalancedJsonObject(trimmed);
  if (balanced) {
    const extracted = tryParseJson(balanced);
    if (extracted.ok) {
      return extracted;
    }
  }

  return { ok: false, reason: "AI provider returned malformed JSON." };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function clampString(value: unknown, maxLen: number): unknown {
  if (typeof value !== "string") {
    return value;
  }
  const trimmed = value.trim();
  if (trimmed.length <= maxLen) {
    return trimmed;
  }
  const slice = trimmed.slice(0, Math.max(0, maxLen - 1));
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace > maxLen * 0.6 ? slice.slice(0, lastSpace) : slice;
  return `${cut.trimEnd()}…`;
}

function clampStringArray(value: unknown, maxItems: number, maxItemLen: number): unknown[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: unknown[] = [];
  for (const entry of value) {
    if (out.length >= maxItems) {
      break;
    }
    if (typeof entry === "string") {
      const trimmed = clampString(entry, maxItemLen);
      if (typeof trimmed === "string" && trimmed.length > 0) {
        out.push(trimmed);
      }
    } else {
      out.push(entry);
    }
  }
  return out;
}

function clampInt(value: unknown, min: number, max: number): unknown {
  const num =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim().length > 0
        ? Number(value.trim())
        : Number.NaN;
  if (!Number.isFinite(num)) {
    return value;
  }
  return Math.max(min, Math.min(max, Math.round(num)));
}

function normalizeNullableString(value: unknown, maxLen: number): unknown {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    return value;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return clampString(trimmed, maxLen);
}

function normalizeEnumString(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }
  return value.trim().toLowerCase();
}

function normalizeHexColor(value: unknown, index: number): string {
  if (typeof value === "string") {
    const trimmed = value.trim();
    const match6 = /^#?([0-9a-fA-F]{6})$/.exec(trimmed);
    if (match6?.[1]) {
      return `#${match6[1].toLowerCase()}`;
    }
    const match3 = /^#?([0-9a-fA-F]{3})$/.exec(trimmed);
    if (match3?.[1]) {
      const [r, g, b] = match3[1].split("");
      return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
    }
  }
  return SAFE_CLUSTER_PALETTE[index % SAFE_CLUSTER_PALETTE.length]!;
}

function ensureId(value: unknown, fallbackPrefix: string, index: number): string {
  if (typeof value === "string" && value.trim().length > 0) {
    return clampString(value, 64) as string;
  }
  return `${fallbackPrefix}-${index + 1}`;
}

/**
 * Normalizes benign model-level formatting quirks (missing defaultable arrays/nulls,
 * float scores/grid coords, hex shorthand, enum casing, over-long strings) BEFORE
 * strict Zod validation.
 *
 * Security invariant: preserves all unknown keys on objects so prompt-injection
 * fields (e.g. `injectedToolCall`) still fail `.strict()` Zod validation.
 */
export function coerceModelOutputForType(type: AiJobType, raw: unknown): unknown {
  if (!isPlainRecord(raw)) {
    return raw;
  }

  const out: Record<string, unknown> = { ...raw };

  switch (type) {
    case "SUMMARIZE_BOARD": {
      out.title = clampString(out.title, 160);
      out.overview = clampString(out.overview, 2000);
      out.keyPoints = clampStringArray(out.keyPoints, 20, 400);
      out.openQuestions = clampStringArray(out.openQuestions, 15, 400);
      out.boardSections = Array.isArray(out.boardSections)
        ? out.boardSections.slice(0, 12).map((sec) =>
            isPlainRecord(sec)
              ? {
                  ...sec,
                  heading: clampString(sec.heading, 120),
                  summary: clampString(sec.summary, 600),
                }
              : sec,
          )
        : [];
      return out;
    }

    case "EXTRACT_ACTION_ITEMS": {
      out.items = Array.isArray(out.items)
        ? out.items.slice(0, 40).map((item, idx) =>
            isPlainRecord(item)
              ? {
                  ...item,
                  id: ensureId(item.id, "act", idx),
                  title: clampString(item.title, 160),
                  description: clampString(item.description, 600),
                  priority: normalizeEnumString(item.priority),
                  suggestedOwner: normalizeNullableString(item.suggestedOwner, 120),
                  sourceObjectIds: clampStringArray(item.sourceObjectIds, 20, 160),
                }
              : item,
          )
        : [];
      return out;
    }

    case "CLUSTER_NOTES": {
      const rawClusters = Array.isArray(out.clusters) ? out.clusters.slice(0, 20) : [];
      const coercedClusters = rawClusters.map((cluster, idx) =>
        isPlainRecord(cluster)
          ? {
              ...cluster,
              id: ensureId(cluster.id, "cluster", idx),
              label: clampString(cluster.label, 120),
              summary: clampString(cluster.summary, 400),
              colorHex: normalizeHexColor(cluster.colorHex, idx),
              noteIds: clampStringArray(cluster.noteIds, 100, 160),
            }
          : cluster,
      );
      const nonEmpty = coercedClusters.filter(
        (c) => !isPlainRecord(c) || (Array.isArray(c.noteIds) && c.noteIds.length > 0),
      );
      out.clusters = nonEmpty.length > 0 ? nonEmpty : coercedClusters;
      out.unclusteredNoteIds = clampStringArray(out.unclusteredNoteIds, 200, 160);
      return out;
    }

    case "GENERATE_DIAGRAM": {
      out.title = clampString(out.title, 160);
      if (typeof out.direction === "string") {
        const dir = out.direction.trim().toUpperCase();
        out.direction = dir === "TD" ? "TB" : dir;
      }
      out.nodes = Array.isArray(out.nodes)
        ? out.nodes.slice(0, AI_INPUT_LIMITS.maxGeneratedObjects).map((node) =>
            isPlainRecord(node)
              ? {
                  ...node,
                  key: clampString(node.key, 64),
                  label: clampString(node.label, 120),
                  kind: normalizeEnumString(node.kind),
                  column: clampInt(node.column, 0, 20),
                  row: clampInt(node.row, 0, 20),
                  description: normalizeNullableString(node.description, 300),
                }
              : node,
          )
        : [];
      out.edges = Array.isArray(out.edges)
        ? out.edges.slice(0, AI_INPUT_LIMITS.maxGeneratedEdges).map((edge) =>
            isPlainRecord(edge)
              ? {
                  ...edge,
                  fromKey: clampString(edge.fromKey, 64),
                  toKey: clampString(edge.toKey, 64),
                  label: normalizeNullableString(edge.label, 80),
                  lineStyle:
                    edge.lineStyle === undefined
                      ? "solid"
                      : normalizeEnumString(edge.lineStyle),
                }
              : edge,
          )
        : [];
      return out;
    }

    case "DESIGN_CRITIQUE": {
      out.overallScore = clampInt(out.overallScore, 1, 10);
      out.summary = clampString(out.summary, 1500);
      out.strengths = clampStringArray(out.strengths, 15, 400);
      out.issues = Array.isArray(out.issues)
        ? out.issues.slice(0, 25).map((issue, idx) =>
            isPlainRecord(issue)
              ? {
                  ...issue,
                  id: ensureId(issue.id, "issue", idx),
                  severity: normalizeEnumString(issue.severity),
                  category: clampString(issue.category, 80),
                  title: clampString(issue.title, 160),
                  description: clampString(issue.description, 800),
                  recommendation: clampString(issue.recommendation, 800),
                  affectedObjectIds: clampStringArray(issue.affectedObjectIds, 20, 160),
                }
              : issue,
          )
        : [];
      return out;
    }

    case "DETECT_THEMES": {
      out.summary = clampString(out.summary, 1500);
      out.themes = Array.isArray(out.themes)
        ? out.themes.slice(0, 20).map((theme, idx) =>
            isPlainRecord(theme)
              ? {
                  ...theme,
                  id: ensureId(theme.id, "theme", idx),
                  name: clampString(theme.name, 120),
                  description: clampString(theme.description, 600),
                  frequency: normalizeEnumString(theme.frequency),
                  sentiment: normalizeEnumString(theme.sentiment),
                  evidenceObjectIds: clampStringArray(theme.evidenceObjectIds, 25, 160),
                }
              : theme,
          )
        : [];
      out.patterns = clampStringArray(out.patterns, 15, 400);
      out.gaps = clampStringArray(out.gaps, 15, 400);
      return out;
    }

    case "BRAINSTORM_SUGGESTIONS": {
      out.summary = clampString(out.summary, 1500);
      out.suggestions = Array.isArray(out.suggestions)
        ? out.suggestions.slice(0, 20).map((suggestion, idx) => {
            if (!isPlainRecord(suggestion)) {
              return suggestion;
            }
            const rawCat =
              typeof suggestion.category === "string"
                ? suggestion.category.trim().toLowerCase().replace(/[\s-]+/g, "_")
                : suggestion.category;
            return {
              ...suggestion,
              id: ensureId(suggestion.id, "sug", idx),
              category: rawCat,
              title: clampString(suggestion.title, 160),
              prompt: clampString(suggestion.prompt, 500),
              rationale: clampString(suggestion.rationale, 600),
              relatedObjectIds: clampStringArray(suggestion.relatedObjectIds, 20, 160),
            };
          })
        : [];
      out.recommendedNextSteps = clampStringArray(out.recommendedNextSteps, 10, 400);
      return out;
    }
  }
}

/**
 * Formats Zod validation issues into a compact, PII-free summary of field paths
 * and issue codes for repair prompts and diagnostic logging.
 */
export function formatZodIssueSummary(error: z.ZodError, maxIssues = 6): string {
  return error.issues
    .slice(0, maxIssues)
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "<root>";
      return `${path}: ${issue.code}`;
    })
    .join("; ");
}
