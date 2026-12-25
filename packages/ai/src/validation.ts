import {
  AI_INPUT_LIMITS,
  BrainstormSuggestionsResultSchema,
  ClusterNotesResultSchema,
  DesignCritiqueResultSchema,
  DetectThemesResultSchema,
  ExtractActionItemsResultSchema,
  GenerateDiagramResultSchema,
  SummarizeBoardResultSchema,
  type AiJobResult,
  type AiJobType,
} from "@mirro/shared";
import type { z } from "zod";
import { SAFE_CLUSTER_PALETTE } from "./constants.js";
import type { SanitizedBoardContext } from "./context-sanitizer.js";

export class AiOutputValidationError extends Error {
  public readonly code = "AI_INVALID_OUTPUT";
  public readonly retryable = false;

  constructor(
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "AiOutputValidationError";
  }
}

export const AI_RESULT_SCHEMA_BY_TYPE: Readonly<Record<AiJobType, z.ZodType<AiJobResult>>> = {
  SUMMARIZE_BOARD: SummarizeBoardResultSchema,
  EXTRACT_ACTION_ITEMS: ExtractActionItemsResultSchema,
  CLUSTER_NOTES: ClusterNotesResultSchema,
  GENERATE_DIAGRAM: GenerateDiagramResultSchema,
  DESIGN_CRITIQUE: DesignCritiqueResultSchema,
  DETECT_THEMES: DetectThemesResultSchema,
  BRAINSTORM_SUGGESTIONS: BrainstormSuggestionsResultSchema,
};

/**
 * LLM-facing structured output schemas with the redundant discriminator `type`
 * omitted. This avoids JSON Schema `const` keywords, which some OpenAI-compatible
 * providers (such as Google AI Studio / Gemini) ignore during constrained decoding.
 * The server attaches `type` before running strict `validateAndNormalizeAiResult`.
 */
export const AI_LLM_SCHEMA_BY_TYPE: Readonly<Record<AiJobType, z.ZodType>> = {
  SUMMARIZE_BOARD: SummarizeBoardResultSchema.omit({ type: true }).strict(),
  EXTRACT_ACTION_ITEMS: ExtractActionItemsResultSchema.omit({ type: true }).strict(),
  CLUSTER_NOTES: ClusterNotesResultSchema.omit({ type: true }).strict(),
  GENERATE_DIAGRAM: GenerateDiagramResultSchema.omit({ type: true }).strict(),
  DESIGN_CRITIQUE: DesignCritiqueResultSchema.omit({ type: true }).strict(),
  DETECT_THEMES: DetectThemesResultSchema.omit({ type: true }).strict(),
  BRAINSTORM_SUGGESTIONS: BrainstormSuggestionsResultSchema.omit({ type: true }).strict(),
};

function filterKnownIds(ids: readonly string[], validIds: ReadonlySet<string>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (validIds.has(id) && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

function normalizeSafeColor(colorHex: string, fallbackIndex: number): string {
  if (/^#[0-9a-fA-F]{6}$/.test(colorHex)) {
    return colorHex.toLowerCase();
  }
  return SAFE_CLUSTER_PALETTE[fallbackIndex % SAFE_CLUSTER_PALETTE.length]!;
}

/**
 * Validates raw parsed model output against BOTH the strict Zod schema AND
 * domain-level semantic invariants (object-ID allowlist, unique keys, no dangling
 * edges, no duplicate cluster assignments, coordinate bounds, safe colors).
 */
export function validateAndNormalizeAiResult(
  type: AiJobType,
  rawOutput: unknown,
  context: SanitizedBoardContext,
): AiJobResult {
  const schema = AI_RESULT_SCHEMA_BY_TYPE[type];
  const parsed = schema.safeParse(rawOutput);
  if (!parsed.success) {
    throw new AiOutputValidationError(
      `Model output did not match the strict schema for ${type}.`,
      parsed.error.flatten(),
    );
  }

  const data = parsed.data;
  if (data.type !== type) {
    throw new AiOutputValidationError(
      `Model output type "${data.type}" did not match requested job type "${type}".`,
    );
  }

  switch (data.type) {
    case "SUMMARIZE_BOARD":
      return data;

    case "EXTRACT_ACTION_ITEMS": {
      const seenItemIds = new Set<string>();
      const items = data.items.map((item, idx) => {
        const id = seenItemIds.has(item.id) ? `act-${idx + 1}` : item.id;
        seenItemIds.add(id);
        return {
          ...item,
          id,
          sourceObjectIds: filterKnownIds(item.sourceObjectIds, context.includedObjectIdSet),
        };
      });
      return { ...data, items };
    }

    case "CLUSTER_NOTES": {
      if (context.eligibleStickyNoteIds.length === 0) {
        throw new AiOutputValidationError("No eligible sticky notes were available to cluster.");
      }

      const assigned = new Set<string>();
      const clusters = [];

      for (let i = 0; i < data.clusters.length; i += 1) {
        const rawCluster = data.clusters[i]!;
        const validNoteIds: string[] = [];
        for (const noteId of rawCluster.noteIds) {
          if (context.eligibleStickyNoteIdSet.has(noteId) && !assigned.has(noteId)) {
            assigned.add(noteId);
            validNoteIds.push(noteId);
          }
        }
        if (validNoteIds.length > 0) {
          clusters.push({
            id: rawCluster.id || `cluster-${i + 1}`,
            label: rawCluster.label,
            summary: rawCluster.summary,
            colorHex: normalizeSafeColor(rawCluster.colorHex, i),
            noteIds: validNoteIds,
          });
        }
      }

      if (clusters.length === 0) {
        throw new AiOutputValidationError(
          "AI clustering output did not reference any valid sticky notes on the board.",
        );
      }

      // Any eligible sticky note omitted by the model is preserved in unclusteredNoteIds.
      const unclusteredNoteIds = context.eligibleStickyNoteIds.filter((id) => !assigned.has(id));
      return {
        type: "CLUSTER_NOTES",
        clusters,
        unclusteredNoteIds,
      };
    }

    case "GENERATE_DIAGRAM": {
      if (data.nodes.length > AI_INPUT_LIMITS.maxGeneratedObjects) {
        throw new AiOutputValidationError(
          `Diagram output exceeded maximum node count (${AI_INPUT_LIMITS.maxGeneratedObjects}).`,
        );
      }

      const nodeKeys = new Set<string>();
      const occupiedCells = new Set<string>();
      const nodes = data.nodes.map((node) => {
        if (nodeKeys.has(node.key)) {
          throw new AiOutputValidationError(`Duplicate diagram node key "${node.key}".`);
        }
        nodeKeys.add(node.key);

        let column = Math.max(0, Math.min(20, node.column));
        let row = Math.max(0, Math.min(20, node.row));
        // Prevent overlapping nodes if the model collided two specs onto one grid cell.
        while (occupiedCells.has(`${column}:${row}`)) {
          if (data.direction === "LR") {
            row += 1;
          } else {
            column += 1;
          }
        }
        occupiedCells.add(`${column}:${row}`);

        return {
          ...node,
          column,
          row,
        };
      });

      const validEdges = [];
      for (const edge of data.edges) {
        if (!nodeKeys.has(edge.fromKey) || !nodeKeys.has(edge.toKey)) {
          throw new AiOutputValidationError(
            `Diagram edge references unknown node key (${edge.fromKey} -> ${edge.toKey}).`,
          );
        }
        if (edge.fromKey === edge.toKey) {
          continue; // drop self-loops cleanly
        }
        validEdges.push(edge);
        if (validEdges.length >= AI_INPUT_LIMITS.maxGeneratedEdges) {
          break;
        }
      }

      return {
        ...data,
        nodes,
        edges: validEdges,
      };
    }

    case "DESIGN_CRITIQUE": {
      const seenIssueIds = new Set<string>();
      const issues = data.issues.map((issue, idx) => {
        const id = seenIssueIds.has(issue.id) ? `issue-${idx + 1}` : issue.id;
        seenIssueIds.add(id);
        return {
          ...issue,
          id,
          affectedObjectIds: filterKnownIds(issue.affectedObjectIds, context.includedObjectIdSet),
        };
      });
      return { ...data, issues };
    }

    case "DETECT_THEMES": {
      const seenThemeIds = new Set<string>();
      const themes = data.themes.map((theme, idx) => {
        const id = seenThemeIds.has(theme.id) ? `theme-${idx + 1}` : theme.id;
        seenThemeIds.add(id);
        return {
          ...theme,
          id,
          evidenceObjectIds: filterKnownIds(theme.evidenceObjectIds, context.includedObjectIdSet),
        };
      });
      return { ...data, themes };
    }

    case "BRAINSTORM_SUGGESTIONS": {
      const seenSuggestionIds = new Set<string>();
      const suggestions = data.suggestions.map((suggestion, idx) => {
        const id = seenSuggestionIds.has(suggestion.id) ? `sug-${idx + 1}` : suggestion.id;
        seenSuggestionIds.add(id);
        return {
          ...suggestion,
          id,
          relatedObjectIds: filterKnownIds(suggestion.relatedObjectIds, context.includedObjectIdSet),
        };
      });
      return { ...data, suggestions };
    }
  }
}
