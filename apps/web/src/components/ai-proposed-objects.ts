import type { AiJobResult, CritiqueApplyMode } from "@mirro/shared";

export interface ProposedObjectEntry {
  readonly id: string;
  readonly label: string;
  readonly meta?: string;
  readonly swatch?: string;
}

export interface ProposedObjectGroup {
  readonly key: string;
  readonly heading: string;
  readonly count: number;
  readonly items: readonly ProposedObjectEntry[];
}

export interface ProposedObjectsBreakdown {
  readonly groups: readonly ProposedObjectGroup[];
  readonly createsCount: number;
  readonly movesCount: number;
  readonly commentsCount: number;
}

/**
 * Pure helper that derives a complete, human-readable breakdown of every frame,
 * node/shape, connector/edge, sticky-note card, moved note, and critique comment
 * that will be applied from an `AiJobResult`.
 */
export function describeProposedObjects(
  result: AiJobResult,
  options?: {
    readonly selectedItemIds?: readonly string[];
    readonly applyMode?: CritiqueApplyMode;
  },
): ProposedObjectsBreakdown {
  const filterSet =
    options?.selectedItemIds && options.selectedItemIds.length > 0
      ? new Set(options.selectedItemIds)
      : null;

  switch (result.type) {
    case "GENERATE_DIAGRAM": {
      const labelByKey = new Map(result.nodes.map((node) => [node.key, node.label]));
      const frameGroup: ProposedObjectGroup = {
        key: "frame",
        heading: "Frame",
        count: 1,
        items: [{ id: "frame-diagram", label: result.title, meta: result.direction }],
      };
      const nodeGroup: ProposedObjectGroup = {
        key: "nodes",
        heading: "Nodes / Shapes",
        count: result.nodes.length,
        items: result.nodes.map((node) => ({
          id: `node-${node.key}`,
          label: node.label,
          meta: `${node.kind.replace("_", " ")} · (${node.column}, ${node.row})`,
        })),
      };
      const edgeGroup: ProposedObjectGroup = {
        key: "edges",
        heading: "Connectors / Edges",
        count: result.edges.length,
        items: result.edges.map((edge, idx) => {
          const from = labelByKey.get(edge.fromKey) ?? edge.fromKey;
          const to = labelByKey.get(edge.toKey) ?? edge.toKey;
          const metaParts: string[] = [edge.lineStyle];
          if (edge.label) {
            metaParts.push(edge.label);
          }
          return {
            id: `edge-${idx}`,
            label: `${from} → ${to}`,
            meta: metaParts.join(" · "),
          };
        }),
      };
      const groups = [frameGroup, nodeGroup, ...(edgeGroup.count > 0 ? [edgeGroup] : [])];
      return {
        groups,
        createsCount: 1 + result.nodes.length + result.edges.length,
        movesCount: 0,
        commentsCount: 0,
      };
    }

    case "CLUSTER_NOTES": {
      const clusterGroup: ProposedObjectGroup = {
        key: "clusters",
        heading: "Cluster Frames",
        count: result.clusters.length,
        items: result.clusters.map((cluster) => ({
          id: `cluster-${cluster.id}`,
          label: cluster.label,
          meta: `${cluster.noteIds.length} note${cluster.noteIds.length === 1 ? "" : "s"}`,
          swatch: cluster.colorHex,
        })),
      };
      const movedItems: ProposedObjectEntry[] = [];
      for (const cluster of result.clusters) {
        for (const noteId of cluster.noteIds) {
          movedItems.push({
            id: `move-${noteId}`,
            label: noteId,
            meta: `→ ${cluster.label}`,
          });
        }
      }
      const movedGroup: ProposedObjectGroup = {
        key: "moves",
        heading: "Moved Sticky Notes",
        count: movedItems.length,
        items: movedItems,
      };
      return {
        groups: [clusterGroup, ...(movedGroup.count > 0 ? [movedGroup] : [])],
        createsCount: result.clusters.length,
        movesCount: movedItems.length,
        commentsCount: 0,
      };
    }

    case "SUMMARIZE_BOARD": {
      const cards: ProposedObjectEntry[] = [
        { id: "card-overview", label: "Overview", meta: "sticky note" },
      ];
      if (result.keyPoints.length > 0) {
        cards.push({
          id: "card-keypoints",
          label: `Key Points (${result.keyPoints.length})`,
          meta: "sticky note",
        });
      }
      if (result.openQuestions.length > 0) {
        cards.push({
          id: "card-questions",
          label: `Open Questions (${result.openQuestions.length})`,
          meta: "sticky note",
        });
      }
      result.boardSections.forEach((sec, idx) => {
        cards.push({ id: `card-sec-${idx}`, label: sec.heading, meta: "sticky note" });
      });
      return {
        groups: [
          {
            key: "frame",
            heading: "Frame",
            count: 1,
            items: [{ id: "frame-summary", label: `AI Summary: ${result.title}` }],
          },
          { key: "cards", heading: "Sticky Notes", count: cards.length, items: cards },
        ],
        createsCount: 1 + cards.length,
        movesCount: 0,
        commentsCount: 0,
      };
    }

    case "EXTRACT_ACTION_ITEMS": {
      const items = filterSet ? result.items.filter((item) => filterSet.has(item.id)) : result.items;
      if (items.length === 0) {
        return { groups: [], createsCount: 0, movesCount: 0, commentsCount: 0 };
      }
      return {
        groups: [
          {
            key: "frame",
            heading: "Frame",
            count: 1,
            items: [{ id: "frame-actions", label: "AI Action Items" }],
          },
          {
            key: "cards",
            heading: "Sticky Notes",
            count: items.length,
            items: items.map((item) => ({
              id: `card-${item.id}`,
              label: item.title,
              meta: item.suggestedOwner ? `${item.priority} · ${item.suggestedOwner}` : item.priority,
            })),
          },
        ],
        createsCount: 1 + items.length,
        movesCount: 0,
        commentsCount: 0,
      };
    }

    case "DESIGN_CRITIQUE": {
      const applyMode = options?.applyMode ?? "both";
      const addToBoard = applyMode !== "comments";
      const addComments = applyMode !== "board";
      const issues = filterSet ? result.issues.filter((i) => filterSet.has(i.id)) : result.issues;

      const groups: ProposedObjectGroup[] = [];
      let createsCount = 0;
      let commentsCount = 0;

      if (addToBoard) {
        const cards: ProposedObjectEntry[] = [
          {
            id: "card-score",
            label: `Critique Score: ${result.overallScore}/10`,
            meta: "sticky note",
          },
        ];
        if (result.strengths.length > 0 && !filterSet) {
          cards.push({
            id: "card-strengths",
            label: `Strengths (${result.strengths.length})`,
            meta: "sticky note",
          });
        }
        for (const issue of issues) {
          cards.push({
            id: `card-${issue.id}`,
            label: issue.title,
            meta: `${issue.severity} · sticky note`,
          });
        }
        groups.push({
          key: "frame",
          heading: "Frame",
          count: 1,
          items: [{ id: "frame-critique", label: "AI Design Critique" }],
        });
        groups.push({
          key: "cards",
          heading: "Sticky Notes",
          count: cards.length,
          items: cards,
        });
        createsCount = 1 + cards.length;
      }

      if (addComments) {
        const commentItems: ProposedObjectEntry[] =
          issues.length > 0
            ? issues.map((issue) => ({
                id: `comment-${issue.id}`,
                label: issue.title,
                meta:
                  issue.affectedObjectIds.length > 0
                    ? `${issue.severity} · pin on ${issue.affectedObjectIds[0]}`
                    : `${issue.severity} · canvas pin`,
              }))
            : [
                {
                  id: "comment-summary",
                  label: `Critique Score: ${result.overallScore}/10`,
                  meta: "canvas pin",
                },
              ];
        groups.push({
          key: "comments",
          heading: "Board Comments",
          count: commentItems.length,
          items: commentItems,
        });
        commentsCount = commentItems.length;
      }

      return {
        groups,
        createsCount,
        movesCount: 0,
        commentsCount,
      };
    }

    case "DETECT_THEMES": {
      const themes = filterSet ? result.themes.filter((t) => filterSet.has(t.id)) : result.themes;
      const cards: ProposedObjectEntry[] = themes.map((theme) => ({
        id: `card-${theme.id}`,
        label: theme.name,
        meta: `${theme.frequency} · ${theme.sentiment}`,
      }));
      if (result.patterns.length > 0 && !filterSet) {
        cards.push({
          id: "card-patterns",
          label: `Patterns (${result.patterns.length})`,
          meta: "sticky note",
        });
      }
      if (result.gaps.length > 0 && !filterSet) {
        cards.push({
          id: "card-gaps",
          label: `Gaps & Blind Spots (${result.gaps.length})`,
          meta: "sticky note",
        });
      }
      if (cards.length === 0) {
        return { groups: [], createsCount: 0, movesCount: 0, commentsCount: 0 };
      }
      return {
        groups: [
          {
            key: "frame",
            heading: "Frame",
            count: 1,
            items: [{ id: "frame-themes", label: "AI Themes & Patterns" }],
          },
          { key: "cards", heading: "Sticky Notes", count: cards.length, items: cards },
        ],
        createsCount: 1 + cards.length,
        movesCount: 0,
        commentsCount: 0,
      };
    }

    case "BRAINSTORM_SUGGESTIONS": {
      const suggestions = filterSet
        ? result.suggestions.filter((s) => filterSet.has(s.id))
        : result.suggestions;
      const cards: ProposedObjectEntry[] = suggestions.map((s) => ({
        id: `card-${s.id}`,
        label: s.title,
        meta: s.category.replace("_", " "),
      }));
      if (result.recommendedNextSteps.length > 0 && !filterSet) {
        cards.push({
          id: "card-next-steps",
          label: `Next Steps (${result.recommendedNextSteps.length})`,
          meta: "sticky note",
        });
      }
      if (cards.length === 0) {
        return { groups: [], createsCount: 0, movesCount: 0, commentsCount: 0 };
      }
      return {
        groups: [
          {
            key: "frame",
            heading: "Frame",
            count: 1,
            items: [{ id: "frame-brainstorm", label: "AI Brainstorm Suggestions" }],
          },
          { key: "cards", heading: "Sticky Notes", count: cards.length, items: cards },
        ],
        createsCount: 1 + cards.length,
        movesCount: 0,
        commentsCount: 0,
      };
    }
  }
}
