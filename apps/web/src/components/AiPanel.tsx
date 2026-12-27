import {
  AI_INPUT_LIMITS,
  AI_JOB_METADATA,
  AI_JOB_TYPES,
  isActiveAiJobStatus,
  type AiJobResult,
  type AiJobSummary,
  type AiJobType,
  type CritiqueApplyMode,
} from "@mirro/shared";
import { useMemo, useState } from "react";
import type { AiJobsController } from "../ai/useAiJobs.js";
import { describeProposedObjects } from "./ai-proposed-objects.js";
import { AiResultPreview } from "./AiResultPreview.js";
import { CloseIcon, SparklesIcon } from "./Icons.js";

export interface AiPanelProps {
  readonly isOpen: boolean;
  readonly isServerBoard: boolean;
  readonly canGenerate: boolean;
  readonly canApply: boolean;
  readonly selectedObjectIds: readonly string[];
  readonly preferredJobType?: AiJobType | null;
  readonly controller: AiJobsController;
  readonly onClose: () => void;
  readonly onOpenBoards?: () => void;
}

function getDefaultSelectableIds(result: AiJobResult | null): string[] {
  if (!result) return [];
  switch (result.type) {
    case "EXTRACT_ACTION_ITEMS":
      return result.items.map((item) => item.id);
    case "DESIGN_CRITIQUE":
      return result.issues.map((issue) => issue.id);
    case "DETECT_THEMES":
      return result.themes.map((theme) => theme.id);
    case "BRAINSTORM_SUGGESTIONS":
      return result.suggestions.map((s) => s.id);
    default:
      return [];
  }
}

function supportsSelectiveItems(result: AiJobResult | null): boolean {
  if (!result) return false;
  return (
    result.type === "EXTRACT_ACTION_ITEMS" ||
    result.type === "DESIGN_CRITIQUE" ||
    result.type === "DETECT_THEMES" ||
    result.type === "BRAINSTORM_SUGGESTIONS"
  );
}

function formatStatusLabel(job: AiJobSummary): string {
  if (job.status === "COMPLETED") {
    if (job.decision === "APPLIED") return "Applied";
    if (job.decision === "REVERTED") return "Undone";
    if (job.decision === "REJECTED") return "Dismissed";
    if (job.isStale) return "Stale";
    return "Ready";
  }
  return job.status.charAt(0) + job.status.slice(1).toLowerCase();
}

function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(iso).toLocaleDateString();
}

export function AiPanel({
  isOpen,
  isServerBoard,
  canGenerate,
  canApply,
  selectedObjectIds,
  preferredJobType,
  controller,
  onClose,
  onOpenBoards,
}: AiPanelProps) {
  const [tab, setTab] = useState<"assistant" | "history">("assistant");
  const [selectedType, setSelectedType] = useState<AiJobType>(
    preferredJobType ?? "SUMMARIZE_BOARD",
  );
  const [lastPreferredType, setLastPreferredType] = useState<AiJobType | null>(
    preferredJobType ?? null,
  );
  const [prompt, setPrompt] = useState("");
  const [useSelection, setUseSelection] = useState(
    Boolean(
      preferredJobType &&
        selectedObjectIds.length > 0 &&
        AI_JOB_METADATA[preferredJobType].supportsSelection,
    ),
  );
  const [selectedItemsByJob, setSelectedItemsByJob] = useState<Record<string, string[]>>({});
  const [expandedOpsJobId, setExpandedOpsJobId] = useState<string | null>(null);
  const [critiqueApplyMode, setCritiqueApplyMode] = useState<CritiqueApplyMode>("both");

  if ((preferredJobType ?? null) !== lastPreferredType) {
    setLastPreferredType(preferredJobType ?? null);
    if (preferredJobType) {
      setSelectedType(preferredJobType);
      setTab("assistant");
      if (selectedObjectIds.length > 0 && AI_JOB_METADATA[preferredJobType].supportsSelection) {
        setUseSelection(true);
      }
    }
  }

  const activeMeta = AI_JOB_METADATA[selectedType];
  const inspectedJob = controller.selectedJob;

  const selectedItemIds = useMemo(() => {
    if (!inspectedJob) return [];
    const custom = selectedItemsByJob[inspectedJob.id];
    if (custom !== undefined) return custom;
    return getDefaultSelectableIds(inspectedJob.result);
  }, [inspectedJob, selectedItemsByJob]);

  const promptTooShort = activeMeta.requiresPrompt && prompt.trim().length < 5;
  const canSubmit =
    isServerBoard && canGenerate && !controller.isSubmitting && !promptTooShort;

  const selectableActive =
    inspectedJob?.status === "COMPLETED" &&
    inspectedJob.decision === "PENDING_REVIEW" &&
    supportsSelectiveItems(inspectedJob.result);

  const isCritiqueJob = inspectedJob?.result?.type === "DESIGN_CRITIQUE";
  const opsExpanded = Boolean(inspectedJob && expandedOpsJobId === inspectedJob.id);

  const proposedBreakdown = useMemo(() => {
    if (!inspectedJob?.result) return null;
    return describeProposedObjects(inspectedJob.result, {
      selectedItemIds: selectableActive ? selectedItemIds : undefined,
      ...(isCritiqueJob ? { applyMode: critiqueApplyMode } : {}),
    });
  }, [critiqueApplyMode, inspectedJob, isCritiqueJob, selectableActive, selectedItemIds]);

  const applyDisabled = useMemo(() => {
    if (!inspectedJob || !canApply || controller.isApplying) return true;
    if (inspectedJob.isStale) return true;
    if (selectableActive && selectedItemIds.length === 0) {
      if (isCritiqueJob && critiqueApplyMode !== "board") {
        return false;
      }
      return true;
    }
    return false;
  }, [
    canApply,
    controller.isApplying,
    critiqueApplyMode,
    inspectedJob,
    isCritiqueJob,
    selectableActive,
    selectedItemIds.length,
  ]);

  if (!isOpen) {
    return null;
  }

  const handleToggleItemId = (id: string) => {
    if (!inspectedJob) return;
    setSelectedItemsByJob((prev) => {
      const current = prev[inspectedJob.id] ?? getDefaultSelectableIds(inspectedJob.result);
      const next = current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id];
      return { ...prev, [inspectedJob.id]: next };
    });
  };

  const handleSubmit = async () => {
    const scopeIds =
      useSelection && activeMeta.supportsSelection && selectedObjectIds.length > 0
        ? selectedObjectIds
        : undefined;
    await controller.createJob({
      type: selectedType,
      ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
      ...(scopeIds ? { selectedObjectIds: scopeIds } : {}),
    });
  };

  return (
    <aside
      className="hud-panel ai-panel"
      role="complementary"
      aria-label="AI Assistant"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="ai-panel-header">
        <div className="ai-panel-title-wrap">
          <SparklesIcon className="ai-panel-icon" />
          <h3 className="ai-panel-title">AI Assistant</h3>
        </div>
        <button
          type="button"
          className="tool-button-sm ai-close-btn"
          aria-label="Close AI panel"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>

      <div className="ai-tabs" role="tablist" aria-label="AI panel views">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "assistant"}
          className={`ai-tab ${tab === "assistant" ? "is-active" : ""}`}
          onClick={() => setTab("assistant")}
        >
          Assistant
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "history"}
          className={`ai-tab ${tab === "history" ? "is-active" : ""}`}
          onClick={() => setTab("history")}
        >
          History
          {controller.activeCount > 0 && (
            <span className="ai-tab-badge">{controller.activeCount}</span>
          )}
        </button>
      </div>

      {!isServerBoard ? (
        <div className="ai-empty-state">
          <p>Sign in and open a cloud board to run asynchronous AI actions with team sync.</p>
          {onOpenBoards && (
            <button type="button" className="ai-btn ai-btn-primary" onClick={onOpenBoards}>
              Open cloud boards
            </button>
          )}
        </div>
      ) : (
        <div className="ai-panel-body">
          {controller.error && (
            <div className="ai-alert is-error" role="alert">
              <span>{controller.error}</span>
              <button
                type="button"
                className="ai-alert-dismiss"
                onClick={controller.clearError}
                aria-label="Dismiss error"
              >
                ×
              </button>
            </div>
          )}

          {tab === "assistant" ? (
            <>
              {!canGenerate && (
                <div className="ai-alert is-info">
                  You have read-only AI access on this board. You can inspect past results, but
                  creating new AI jobs requires Editor access.
                </div>
              )}

              <div className="ai-action-grid" role="group" aria-label="AI actions">
                {AI_JOB_TYPES.map((type) => {
                  const meta = AI_JOB_METADATA[type];
                  const active = selectedType === type;
                  return (
                    <button
                      key={type}
                      type="button"
                      className={`ai-action-chip ${active ? "is-active" : ""}`}
                      onClick={() => {
                        setSelectedType(type);
                        if (!meta.supportsSelection) {
                          setUseSelection(false);
                        }
                      }}
                    >
                      {meta.shortLabel}
                    </button>
                  );
                })}
              </div>

              <div className="ai-selected-meta">
                <strong>{activeMeta.label}</strong>
                <span>{activeMeta.description}</span>
              </div>

              {activeMeta.supportsSelection && selectedObjectIds.length > 0 && (
                <label className="ai-scope-toggle">
                  <input
                    type="checkbox"
                    checked={useSelection}
                    onChange={(event) => setUseSelection(event.target.checked)}
                  />
                  <span>
                    Focus on {selectedObjectIds.length} selected object
                    {selectedObjectIds.length === 1 ? "" : "s"}
                  </span>
                </label>
              )}

              <div className="ai-prompt-wrap">
                <textarea
                  className="ai-prompt-input"
                  rows={3}
                  maxLength={AI_INPUT_LIMITS.maxPromptChars}
                  placeholder={activeMeta.promptPlaceholder}
                  aria-label="AI prompt"
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  onKeyDown={(event) => event.stopPropagation()}
                />
                <div className="ai-prompt-footer">
                  <span className="ai-char-count">
                    {prompt.length} / {AI_INPUT_LIMITS.maxPromptChars}
                  </span>
                  <button
                    type="button"
                    className="ai-btn ai-btn-primary"
                    disabled={!canSubmit}
                    onClick={() => void handleSubmit()}
                  >
                    {controller.isSubmitting ? "Starting…" : `Run ${activeMeta.shortLabel}`}
                  </button>
                </div>
              </div>

              {inspectedJob && (
                <div className="ai-job-detail">
                  <div className="ai-job-detail-header">
                    <span className="ai-job-detail-type">
                      {AI_JOB_METADATA[inspectedJob.type].label}
                    </span>
                    <span
                      className={`ai-status-pill is-${inspectedJob.status.toLowerCase()} ${
                        inspectedJob.isStale ? "is-stale" : ""
                      }`}
                    >
                      {formatStatusLabel(inspectedJob)}
                    </span>
                  </div>

                  {isActiveAiJobStatus(inspectedJob.status) && (
                    <div className="ai-progress-box">
                      <div className="ai-progress-row">
                        <span className="ai-spinner" aria-hidden="true" />
                        <span>{inspectedJob.progressMessage ?? "Processing…"}</span>
                      </div>
                      <button
                        type="button"
                        className="ai-btn ai-btn-secondary"
                        onClick={() => void controller.cancelJob(inspectedJob.id)}
                      >
                        Cancel
                      </button>
                    </div>
                  )}

                  {inspectedJob.status === "FAILED" && (
                    <div className="ai-alert is-error">
                      <span>
                        {inspectedJob.errorCode && (
                          <code className="ai-error-code">{inspectedJob.errorCode}</code>
                        )}{" "}
                        {inspectedJob.errorMessage ?? "AI job failed."}
                      </span>
                      {canGenerate && (
                        <button
                          type="button"
                          className="ai-btn ai-btn-secondary"
                          onClick={() => void controller.rerunJob(inspectedJob)}
                        >
                          Retry
                        </button>
                      )}
                    </div>
                  )}

                  {inspectedJob.status === "COMPLETED" && inspectedJob.result && (
                    <>
                      {inspectedJob.isStale && inspectedJob.decision === "PENDING_REVIEW" && (
                        <div className="ai-alert is-warning" role="alert">
                          <div>
                            <strong>Proposal is stale</strong> — the board changed since this
                            proposal was generated (v{inspectedJob.baseBoardVersion} → v
                            {inspectedJob.currentBoardVersion}).
                          </div>
                          {canGenerate && (
                            <button
                              type="button"
                              className="ai-btn ai-btn-secondary"
                              onClick={() => void controller.rerunJob(inspectedJob)}
                            >
                              Re-run on latest board
                            </button>
                          )}
                        </div>
                      )}

                      <AiResultPreview
                        result={inspectedJob.result}
                        selectedItemIds={selectedItemIds}
                        onToggleItemId={handleToggleItemId}
                        showCheckboxes={Boolean(selectableActive && canApply)}
                      />

                      {inspectedJob.decision === "PENDING_REVIEW" &&
                        isCritiqueJob &&
                        canApply && (
                          <div
                            className="ai-apply-mode-row"
                            role="group"
                            aria-label="Critique apply mode"
                          >
                            {(
                              [
                                { value: "both", label: "Comments + cards" },
                                { value: "comments", label: "Comments only" },
                                { value: "board", label: "Cards only" },
                              ] as const
                            ).map((option) => (
                              <button
                                key={option.value}
                                type="button"
                                className={`ai-apply-mode-btn ${
                                  critiqueApplyMode === option.value ? "is-active" : ""
                                }`}
                                onClick={() => setCritiqueApplyMode(option.value)}
                              >
                                {option.label}
                              </button>
                            ))}
                          </div>
                        )}

                      {proposedBreakdown &&
                        inspectedJob.decision === "PENDING_REVIEW" &&
                        (proposedBreakdown.createsCount > 0 ||
                          proposedBreakdown.movesCount > 0 ||
                          proposedBreakdown.commentsCount > 0) && (
                          <div className="ai-ops-wrap">
                            <button
                              type="button"
                              className="ai-ops-toggle"
                              aria-expanded={opsExpanded}
                              onClick={() =>
                                setExpandedOpsJobId(opsExpanded ? null : inspectedJob.id)
                              }
                            >
                              <span className="ai-ops-summary">
                                <span aria-hidden="true">{opsExpanded ? "▾" : "▸"}</span>
                                {proposedBreakdown.createsCount > 0 && (
                                  <span>+{proposedBreakdown.createsCount} object(s)</span>
                                )}
                                {proposedBreakdown.movesCount > 0 && (
                                  <span>↻ {proposedBreakdown.movesCount} moved</span>
                                )}
                                {proposedBreakdown.commentsCount > 0 && (
                                  <span>{proposedBreakdown.commentsCount} comment(s)</span>
                                )}
                              </span>
                              <span className="ai-ops-toggle-label">
                                {opsExpanded ? "Hide" : "Show all"}
                              </span>
                            </button>

                            {opsExpanded && (
                              <div className="ai-ops-details">
                                {proposedBreakdown.groups.map((group) => (
                                  <div key={group.key} className="ai-ops-group">
                                    <div className="ai-ops-group-heading">
                                      <span>{group.heading}</span>
                                      <span>{group.count}</span>
                                    </div>
                                    <ul className="ai-ops-list">
                                      {group.items.map((item) => (
                                        <li key={item.id} className="ai-ops-item">
                                          <span className="ai-ops-item-label">
                                            {item.swatch && (
                                              <span
                                                className="ai-ops-swatch"
                                                style={{ backgroundColor: item.swatch }}
                                                aria-hidden="true"
                                              />
                                            )}
                                            <span>{item.label}</span>
                                          </span>
                                          {item.meta && (
                                            <span className="ai-ops-item-meta">{item.meta}</span>
                                          )}
                                        </li>
                                      ))}
                                    </ul>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                      {inspectedJob.decision === "PENDING_REVIEW" && (
                        <div className="ai-review-actions">
                          <button
                            type="button"
                            className="ai-btn ai-btn-secondary"
                            disabled={!canApply || controller.isApplying}
                            onClick={() => void controller.rejectJob(inspectedJob.id)}
                          >
                            {inspectedJob.requiresApproval ? "Reject" : "Dismiss"}
                          </button>
                          <button
                            type="button"
                            className="ai-btn ai-btn-primary"
                            disabled={applyDisabled}
                            onClick={() =>
                              void controller.applyJob(
                                inspectedJob.id,
                                selectableActive ? selectedItemIds : undefined,
                                isCritiqueJob ? critiqueApplyMode : undefined,
                              )
                            }
                          >
                            {controller.isApplying
                              ? "Applying…"
                              : isCritiqueJob
                                ? critiqueApplyMode === "comments"
                                  ? "Post comments"
                                  : critiqueApplyMode === "both"
                                    ? "Post comments & add"
                                    : "Add to board"
                                : inspectedJob.requiresApproval
                                  ? "Accept & apply"
                                  : "Add to board"}
                          </button>
                        </div>
                      )}

                      {inspectedJob.decision === "APPLIED" && (
                        <div className="ai-alert is-success ai-alert-with-action">
                          <span>
                            Applied to board (v{inspectedJob.appliedVersion})
                            {inspectedJob.appliedBy
                              ? ` by ${inspectedJob.appliedBy.displayName}`
                              : ""}
                            .
                          </span>
                          {canApply && (
                            <button
                              type="button"
                              className="ai-btn ai-btn-secondary ai-undo-btn"
                              disabled={!inspectedJob.canUndo || controller.isUndoing}
                              title={
                                inspectedJob.canUndo
                                  ? "Undo these AI changes for everyone on this board"
                                  : "Applied before AI undo tracking was enabled. Use History version restore instead."
                              }
                              onClick={() => void controller.undoJob(inspectedJob.id)}
                            >
                              {controller.isUndoing ? "Undoing…" : "Undo"}
                            </button>
                          )}
                        </div>
                      )}

                      {inspectedJob.decision === "REVERTED" && (
                        <div className="ai-alert is-info ai-alert-with-action">
                          <span>
                            AI changes undone
                            {inspectedJob.revertedVersion
                              ? ` (v${inspectedJob.revertedVersion})`
                              : ""}
                            {inspectedJob.revertedBy
                              ? ` by ${inspectedJob.revertedBy.displayName}`
                              : ""}
                            .
                          </span>
                          {canGenerate && (
                            <button
                              type="button"
                              className="ai-btn ai-btn-secondary"
                              onClick={() => void controller.rerunJob(inspectedJob)}
                            >
                              Re-run
                            </button>
                          )}
                        </div>
                      )}

                      {inspectedJob.decision === "REJECTED" && (
                        <div className="ai-alert is-info">
                          Proposal dismissed
                          {inspectedJob.rejectedBy ? ` by ${inspectedJob.rejectedBy.displayName}` : ""}
                          .
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="ai-history-list">
              <div className="ai-history-toolbar">
                <span>Recent AI jobs</span>
                <button
                  type="button"
                  className="ai-link-btn"
                  disabled={controller.isLoadingList}
                  onClick={() => void controller.refreshJobs()}
                >
                  {controller.isLoadingList ? "Refreshing…" : "Refresh"}
                </button>
              </div>
              {controller.jobs.length === 0 ? (
                <p className="ai-preview-muted">No AI jobs have been run on this board yet.</p>
              ) : (
                controller.jobs.map((job) => (
                  <div
                    key={job.id}
                    role="button"
                    tabIndex={0}
                    className={`ai-history-item ${
                      controller.selectedJob?.id === job.id ? "is-selected" : ""
                    }`}
                    onClick={() => {
                      controller.selectJob(job.id);
                      setTab("assistant");
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        controller.selectJob(job.id);
                        setTab("assistant");
                      }
                    }}
                  >
                    <div className="ai-history-item-top">
                      <strong>{AI_JOB_METADATA[job.type].shortLabel}</strong>
                      <span
                        className={`ai-status-pill is-${job.status.toLowerCase()} ${
                          job.isStale ? "is-stale" : ""
                        } ${job.decision === "REVERTED" ? "is-reverted" : ""}`}
                      >
                        {formatStatusLabel(job)}
                      </span>
                    </div>
                    {job.prompt && <div className="ai-history-prompt">{job.prompt}</div>}
                    <div className="ai-history-meta">
                      <span>{job.requestedBy?.displayName ?? "Unknown user"}</span>
                      <span>{formatRelativeTime(job.createdAt)}</span>
                      {canApply && job.decision === "APPLIED" && job.canUndo && (
                        <button
                          type="button"
                          className="ai-link-btn ai-history-undo-btn"
                          disabled={controller.isUndoing}
                          onClick={(event) => {
                            event.stopPropagation();
                            void controller.undoJob(job.id);
                          }}
                        >
                          {controller.isUndoing ? "Undoing…" : "Undo"}
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
