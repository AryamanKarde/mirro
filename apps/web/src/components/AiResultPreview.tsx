import type { AiJobResult } from "@mirro/shared";

export interface AiResultPreviewProps {
  readonly result: AiJobResult;
  readonly selectedItemIds: readonly string[];
  readonly onToggleItemId?: (id: string) => void;
  readonly showCheckboxes?: boolean;
}

/**
 * Pure presentational preview renderers for all 7 structured AI capabilities.
 */
export function AiResultPreview({
  result,
  selectedItemIds,
  onToggleItemId,
  showCheckboxes = false,
}: AiResultPreviewProps) {
  const selectedSet = new Set(selectedItemIds);

  switch (result.type) {
    case "SUMMARIZE_BOARD":
      return (
        <div className="ai-preview">
          <h4 className="ai-preview-title">{result.title}</h4>
          <p className="ai-preview-text">{result.overview}</p>

          {result.keyPoints.length > 0 && (
            <section className="ai-preview-section">
              <div className="ai-preview-label">Key points</div>
              <ul className="ai-preview-list">
                {result.keyPoints.map((point, idx) => (
                  <li key={idx}>{point}</li>
                ))}
              </ul>
            </section>
          )}

          {result.boardSections.length > 0 && (
            <section className="ai-preview-section">
              <div className="ai-preview-label">Sections</div>
              <div className="ai-preview-cards">
                {result.boardSections.map((sec, idx) => (
                  <div key={idx} className="ai-preview-card">
                    <strong>{sec.heading}</strong>
                    <p>{sec.summary}</p>
                  </div>
                ))}
              </div>
            </section>
          )}

          {result.openQuestions.length > 0 && (
            <section className="ai-preview-section">
              <div className="ai-preview-label">Open questions</div>
              <ul className="ai-preview-list">
                {result.openQuestions.map((q, idx) => (
                  <li key={idx}>{q}</li>
                ))}
              </ul>
            </section>
          )}
        </div>
      );

    case "EXTRACT_ACTION_ITEMS":
      return (
        <div className="ai-preview">
          <div className="ai-preview-label">Action items ({result.items.length})</div>
          {result.items.length === 0 ? (
            <p className="ai-preview-muted">No clear action items were detected.</p>
          ) : (
            <div className="ai-preview-cards">
              {result.items.map((item) => (
                <label key={item.id} className="ai-preview-card ai-selectable-card">
                  {showCheckboxes && onToggleItemId && (
                    <input
                      type="checkbox"
                      checked={selectedSet.has(item.id)}
                      onChange={() => onToggleItemId(item.id)}
                    />
                  )}
                  <div className="ai-card-body">
                    <div className="ai-card-header">
                      <strong>{item.title}</strong>
                      <span className={`ai-pill is-priority-${item.priority}`}>
                        {item.priority}
                      </span>
                    </div>
                    <p>{item.description}</p>
                    {item.suggestedOwner && (
                      <span className="ai-card-meta">Owner: {item.suggestedOwner}</span>
                    )}
                  </div>
                </label>
              ))}
            </div>
          )}
        </div>
      );

    case "CLUSTER_NOTES":
      return (
        <div className="ai-preview">
          <div className="ai-preview-label">
            Proposed clusters ({result.clusters.length})
          </div>
          <div className="ai-preview-cards">
            {result.clusters.map((cluster) => (
              <div
                key={cluster.id}
                className="ai-preview-card"
                style={{ borderLeft: `3px solid ${cluster.colorHex}` }}
              >
                <div className="ai-card-header">
                  <strong>{cluster.label}</strong>
                  <span className="ai-pill">{cluster.noteIds.length} notes</span>
                </div>
                <p>{cluster.summary}</p>
              </div>
            ))}
          </div>
          {result.unclusteredNoteIds.length > 0 && (
            <p className="ai-preview-muted">
              {result.unclusteredNoteIds.length} sticky note(s) will remain unclustered.
            </p>
          )}
        </div>
      );

    case "GENERATE_DIAGRAM":
      return (
        <div className="ai-preview">
          <div className="ai-card-header">
            <h4 className="ai-preview-title">{result.title}</h4>
            <span className="ai-pill">{result.direction}</span>
          </div>
          <p className="ai-preview-muted">
            {result.nodes.length} nodes · {result.edges.length} connections
          </p>
          <div className="ai-preview-cards">
            {result.nodes.map((node) => (
              <div key={node.key} className="ai-preview-card">
                <div className="ai-card-header">
                  <strong>{node.label}</strong>
                  <span className="ai-pill">{node.kind.replace("_", " ")}</span>
                </div>
                {node.description && <p>{node.description}</p>}
              </div>
            ))}
          </div>
        </div>
      );

    case "DESIGN_CRITIQUE":
      return (
        <div className="ai-preview">
          <div className="ai-card-header">
            <h4 className="ai-preview-title">Design Score</h4>
            <span className="ai-pill is-score">{result.overallScore} / 10</span>
          </div>
          <p className="ai-preview-text">{result.summary}</p>

          {result.strengths.length > 0 && (
            <section className="ai-preview-section">
              <div className="ai-preview-label">Strengths</div>
              <ul className="ai-preview-list">
                {result.strengths.map((s, idx) => (
                  <li key={idx}>{s}</li>
                ))}
              </ul>
            </section>
          )}

          {result.issues.length > 0 && (
            <section className="ai-preview-section">
              <div className="ai-preview-label">Issues ({result.issues.length})</div>
              <div className="ai-preview-cards">
                {result.issues.map((issue) => (
                  <label key={issue.id} className="ai-preview-card ai-selectable-card">
                    {showCheckboxes && onToggleItemId && (
                      <input
                        type="checkbox"
                        checked={selectedSet.has(issue.id)}
                        onChange={() => onToggleItemId(issue.id)}
                      />
                    )}
                    <div className="ai-card-body">
                      <div className="ai-card-header">
                        <strong>{issue.title}</strong>
                        <span className={`ai-pill is-severity-${issue.severity}`}>
                          {issue.severity}
                        </span>
                      </div>
                      <p>{issue.description}</p>
                      <span className="ai-card-meta">Fix: {issue.recommendation}</span>
                    </div>
                  </label>
                ))}
              </div>
            </section>
          )}
        </div>
      );

    case "DETECT_THEMES":
      return (
        <div className="ai-preview">
          <p className="ai-preview-text">{result.summary}</p>
          <section className="ai-preview-section">
            <div className="ai-preview-label">Themes ({result.themes.length})</div>
            <div className="ai-preview-cards">
              {result.themes.map((theme) => (
                <label key={theme.id} className="ai-preview-card ai-selectable-card">
                  {showCheckboxes && onToggleItemId && (
                    <input
                      type="checkbox"
                      checked={selectedSet.has(theme.id)}
                      onChange={() => onToggleItemId(theme.id)}
                    />
                  )}
                  <div className="ai-card-body">
                    <div className="ai-card-header">
                      <strong>{theme.name}</strong>
                      <span className="ai-pill">
                        {theme.frequency} · {theme.sentiment}
                      </span>
                    </div>
                    <p>{theme.description}</p>
                  </div>
                </label>
              ))}
            </div>
          </section>

          {result.patterns.length > 0 && (
            <section className="ai-preview-section">
              <div className="ai-preview-label">Patterns</div>
              <ul className="ai-preview-list">
                {result.patterns.map((p, idx) => (
                  <li key={idx}>{p}</li>
                ))}
              </ul>
            </section>
          )}

          {result.gaps.length > 0 && (
            <section className="ai-preview-section">
              <div className="ai-preview-label">Gaps</div>
              <ul className="ai-preview-list">
                {result.gaps.map((g, idx) => (
                  <li key={idx}>{g}</li>
                ))}
              </ul>
            </section>
          )}
        </div>
      );

    case "BRAINSTORM_SUGGESTIONS":
      return (
        <div className="ai-preview">
          <p className="ai-preview-text">{result.summary}</p>
          <section className="ai-preview-section">
            <div className="ai-preview-label">Suggestions ({result.suggestions.length})</div>
            <div className="ai-preview-cards">
              {result.suggestions.map((suggestion) => (
                <label key={suggestion.id} className="ai-preview-card ai-selectable-card">
                  {showCheckboxes && onToggleItemId && (
                    <input
                      type="checkbox"
                      checked={selectedSet.has(suggestion.id)}
                      onChange={() => onToggleItemId(suggestion.id)}
                    />
                  )}
                  <div className="ai-card-body">
                    <div className="ai-card-header">
                      <strong>{suggestion.title}</strong>
                      <span className="ai-pill">{suggestion.category.replace("_", " ")}</span>
                    </div>
                    <p>{suggestion.prompt}</p>
                    <span className="ai-card-meta">{suggestion.rationale}</span>
                  </div>
                </label>
              ))}
            </div>
          </section>

          {result.recommendedNextSteps.length > 0 && (
            <section className="ai-preview-section">
              <div className="ai-preview-label">Recommended next steps</div>
              <ul className="ai-preview-list">
                {result.recommendedNextSteps.map((step, idx) => (
                  <li key={idx}>{step}</li>
                ))}
              </ul>
            </section>
          )}
        </div>
      );
  }
}
