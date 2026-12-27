import type { AiJobSummary } from "@mirro/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AiJobsController } from "../ai/useAiJobs.js";
import { describeProposedObjects } from "./ai-proposed-objects.js";
import { AiPanel } from "./AiPanel.js";

function makeController(overrides?: Partial<AiJobsController>): AiJobsController {
  return {
    jobs: [],
    selectedJob: null,
    activeCount: 0,
    isLoadingList: false,
    isSubmitting: false,
    isApplying: false,
    error: null,
    errorCode: null,
    refreshJobs: vi.fn(async () => {}),
    selectJob: vi.fn(),
    clearError: vi.fn(),
    createJob: vi.fn(async () => null),
    cancelJob: vi.fn(async () => {}),
    applyJob: vi.fn(async () => true),
    rejectJob: vi.fn(async () => {}),
    rerunJob: vi.fn(async () => null),
    ...overrides,
  };
}

const completedClusterJob: AiJobSummary = {
  id: "job-1",
  boardId: "board-1",
  requestedBy: { id: "u1", displayName: "Alice" },
  type: "CLUSTER_NOTES",
  status: "COMPLETED",
  decision: "PENDING_REVIEW",
  prompt: null,
  selectedObjectIds: ["n1", "n2"],
  baseBoardVersion: 2,
  currentBoardVersion: 4,
  isStale: true,
  requiresApproval: true,
  progressMessage: "Ready for review",
  result: {
    type: "CLUSTER_NOTES",
    clusters: [
      {
        id: "c1",
        label: "Performance",
        summary: "Latency notes",
        colorHex: "#6366f1",
        noteIds: ["n1", "n2"],
      },
    ],
    unclusteredNoteIds: [],
  },
  proposedOperations: {
    createsCount: 1,
    movesCount: 2,
    updatesCount: 2,
    clusterCount: 1,
  },
  errorCode: null,
  errorMessage: null,
  attempts: 1,
  maxAttempts: 3,
  tokenUsage: {
    model: "gpt-4o-mini",
    promptTokens: 100,
    completionTokens: 50,
    totalTokens: 150,
  },
  appliedVersion: null,
  appliedObjectIds: [],
  appliedAt: null,
  appliedBy: null,
  rejectedAt: null,
  rejectedBy: null,
  rejectionReason: null,
  cancelledAt: null,
  startedAt: "2026-12-25T12:00:00.000Z",
  completedAt: "2026-12-25T12:00:02.000Z",
  createdAt: "2026-12-25T12:00:00.000Z",
  updatedAt: "2026-12-25T12:00:02.000Z",
};

describe("AiPanel", () => {
  it("renders all 7 AI action options on a server board", () => {
    const html = renderToStaticMarkup(
      <AiPanel
        isOpen
        isServerBoard
        canGenerate
        canApply
        selectedObjectIds={[]}
        controller={makeController()}
        onClose={vi.fn()}
      />,
    );

    expect(html).toContain("Summarize");
    expect(html).toContain("Actions");
    expect(html).toContain("Cluster");
    expect(html).toContain("Diagram");
    expect(html).toContain("Critique");
    expect(html).toContain("Themes");
    expect(html).toContain("Brainstorm");
  });

  it("renders stale warning and preview details for a stale completed proposal", () => {
    const html = renderToStaticMarkup(
      <AiPanel
        isOpen
        isServerBoard
        canGenerate
        canApply
        selectedObjectIds={["n1", "n2"]}
        controller={makeController({
          jobs: [completedClusterJob],
          selectedJob: completedClusterJob,
        })}
        onClose={vi.fn()}
      />,
    );

    expect(html).toContain("Proposal is stale");
    expect(html).toContain("Performance");
    expect(html).toContain("Re-run on latest board");
    expect(html).toContain("Accept &amp; apply");
    expect(html).toContain("Reject");
  });

  it("prompts local-only users to open cloud boards", () => {
    const html = renderToStaticMarkup(
      <AiPanel
        isOpen
        isServerBoard={false}
        canGenerate={false}
        canApply={false}
        selectedObjectIds={[]}
        controller={makeController()}
        onClose={vi.fn()}
        onOpenBoards={vi.fn()}
      />,
    );

    expect(html).toContain("Open cloud boards");
  });

  it("renders errorCode badge alongside errorMessage on failed AI jobs", () => {
    const failedJob: AiJobSummary = {
      ...completedClusterJob,
      status: "FAILED",
      decision: "NONE",
      result: null,
      errorCode: "AI_OUTPUT_TRUNCATED",
      errorMessage: "The AI model hit its output token limit before finishing the response.",
    };

    const html = renderToStaticMarkup(
      <AiPanel
        isOpen
        isServerBoard
        canGenerate
        canApply
        selectedObjectIds={[]}
        controller={makeController({
          jobs: [failedJob],
          selectedJob: failedJob,
        })}
        onClose={vi.fn()}
      />,
    );

    expect(html).toContain("AI_OUTPUT_TRUNCATED");
    expect(html).toContain("output token limit");
  });

  it("renders expandable +N object(s) toggle for diagrams and applies mode selector for critiques", () => {
    const diagramJob: AiJobSummary = {
      ...completedClusterJob,
      id: "job-diag",
      type: "GENERATE_DIAGRAM",
      result: {
        type: "GENERATE_DIAGRAM",
        title: "Auth Flow",
        direction: "LR",
        nodes: [
          { key: "n1", label: "Login", kind: "start_end", column: 0, row: 0, description: null },
          { key: "n2", label: "API", kind: "service", column: 1, row: 0, description: null },
        ],
        edges: [{ fromKey: "n1", toKey: "n2", label: "JWT", lineStyle: "solid" }],
      },
      proposedOperations: {
        createsCount: 4,
        movesCount: 0,
        updatesCount: 0,
        nodeCount: 2,
        edgeCount: 1,
      },
    };

    const diagHtml = renderToStaticMarkup(
      <AiPanel
        isOpen
        isServerBoard
        canGenerate
        canApply
        selectedObjectIds={[]}
        controller={makeController({ jobs: [diagramJob], selectedJob: diagramJob })}
        onClose={vi.fn()}
      />,
    );
    expect(diagHtml).toContain("aria-expanded=\"false\"");
    expect(diagHtml).toContain("+4 object(s)");
    expect(diagHtml).toContain("Show all");

    const diagBreakdown = describeProposedObjects(diagramJob.result!);
    expect(diagBreakdown.createsCount).toBe(4);
    expect(diagBreakdown.groups.map((g) => g.heading)).toEqual([
      "Frame",
      "Nodes / Shapes",
      "Connectors / Edges",
    ]);
    expect(diagBreakdown.groups[2]?.items[0]?.label).toBe("Login → API");

    const critiqueJob: AiJobSummary = {
      ...completedClusterJob,
      id: "job-crit",
      type: "DESIGN_CRITIQUE",
      requiresApproval: false,
      result: {
        type: "DESIGN_CRITIQUE",
        overallScore: 7,
        summary: "Solid foundation",
        strengths: ["Clear flow"],
        issues: [
          {
            id: "iss-1",
            severity: "critical",
            category: "Reliability",
            title: "Single DB",
            description: "No replica",
            recommendation: "Add replica",
            affectedObjectIds: ["n1"],
          },
        ],
      },
      proposedOperations: { createsCount: 4, movesCount: 0, updatesCount: 0, itemCount: 1 },
    };

    const critiqueHtml = renderToStaticMarkup(
      <AiPanel
        isOpen
        isServerBoard
        canGenerate
        canApply
        selectedObjectIds={[]}
        controller={makeController({ jobs: [critiqueJob], selectedJob: critiqueJob })}
        onClose={vi.fn()}
      />,
    );
    expect(critiqueHtml).toContain("Comments + cards");
    expect(critiqueHtml).toContain("Comments only");
    expect(critiqueHtml).toContain("Cards only");
    expect(critiqueHtml).toContain("Post comments &amp; add");
    expect(critiqueHtml).toContain("1 comment(s)");

    const commentsOnly = describeProposedObjects(critiqueJob.result!, { applyMode: "comments" });
    expect(commentsOnly.createsCount).toBe(0);
    expect(commentsOnly.commentsCount).toBe(1);
    expect(commentsOnly.groups[0]?.items[0]?.meta).toContain("pin on n1");
  });
});
