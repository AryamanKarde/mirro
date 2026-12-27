import { BOARD_TEMPLATES } from "@mirro/canvas-engine";
import type { BoardTemplateId, BoardTemplateSummary } from "@mirro/shared";
import { CloseIcon } from "./Icons.js";

export interface TemplatePickerModalProps {
  isOpen: boolean;
  isServerBoard: boolean;
  canApplyToCurrentBoard?: boolean;
  onClose: () => void;
  onApplyTemplate: (templateId: BoardTemplateId, mode: "append" | "replace") => void;
  onCreateBoardFromTemplate?: (template: BoardTemplateSummary) => void;
}

function TemplatePreviewSvg({ id, accent }: { id: BoardTemplateId; accent: string }) {
  switch (id) {
    case "retrospective":
      return (
        <svg viewBox="0 0 180 96" className="template-preview-svg" aria-hidden="true">
          <rect x="4" y="4" width="172" height="88" rx="6" fill="#f8fafc" stroke="#cbd5e1" />
          {[0, 1, 2, 3].map((i) => (
            <g key={i}>
              <rect x={12 + i * 40} y="14" width="34" height="70" rx="4" fill="#fff" stroke="#e2e8f0" />
              <rect x={16 + i * 40} y="24" width="26" height="18" rx="2" fill={["#bbf7d0", "#fecdd3", "#bfdbfe", "#fef08a"][i]} />
              <rect x={16 + i * 40} y="48" width="26" height="18" rx="2" fill={["#bbf7d0", "#fecdd3", "#bfdbfe", "#fef08a"][i]} />
            </g>
          ))}
        </svg>
      );
    case "brainstorming":
      return (
        <svg viewBox="0 0 180 96" className="template-preview-svg" aria-hidden="true">
          <rect x="4" y="4" width="172" height="88" rx="6" fill="#f8fafc" stroke="#cbd5e1" />
          <rect x="58" y="10" width="64" height="18" rx="4" fill="#eef2ff" stroke={accent} />
          <line x1="70" y1="28" x2="36" y2="42" stroke="#94a3b8" strokeWidth="1.5" />
          <line x1="90" y1="28" x2="90" y2="42" stroke="#94a3b8" strokeWidth="1.5" />
          <line x1="110" y1="28" x2="144" y2="42" stroke="#94a3b8" strokeWidth="1.5" />
          <rect x="12" y="42" width="48" height="24" rx="3" fill="#fef08a" stroke="#eab308" />
          <rect x="66" y="42" width="48" height="24" rx="3" fill="#bfdbfe" stroke="#3b82f6" />
          <rect x="120" y="42" width="48" height="24" rx="3" fill="#fbcfe8" stroke="#ec4899" />
          <rect x="12" y="72" width="156" height="14" rx="3" fill="#dcfce7" stroke="#86efac" />
        </svg>
      );
    case "mind_map":
      return (
        <svg viewBox="0 0 180 96" className="template-preview-svg" aria-hidden="true">
          <rect x="4" y="4" width="172" height="88" rx="6" fill="#f8fafc" stroke="#cbd5e1" />
          <path d="M 72 48 C 52 48, 48 24, 30 24" fill="none" stroke={accent} strokeWidth="1.5" />
          <path d="M 72 48 C 52 48, 48 72, 30 72" fill="none" stroke="#0891b2" strokeWidth="1.5" />
          <path d="M 108 48 C 128 48, 132 24, 150 24" fill="none" stroke="#16a34a" strokeWidth="1.5" />
          <path d="M 108 48 C 128 48, 132 72, 150 72" fill="none" stroke="#d97706" strokeWidth="1.5" />
          <rect x="68" y="37" width="44" height="22" rx="6" fill={accent} />
          <ellipse cx="26" cy="24" rx="16" ry="8" fill="#e0e7ff" stroke={accent} />
          <ellipse cx="26" cy="72" rx="16" ry="8" fill="#cffafe" stroke="#0891b2" />
          <ellipse cx="154" cy="24" rx="16" ry="8" fill="#dcfce7" stroke="#16a34a" />
          <ellipse cx="154" cy="72" rx="16" ry="8" fill="#fef3c7" stroke="#d97706" />
        </svg>
      );
    case "user_journey":
      return (
        <svg viewBox="0 0 180 96" className="template-preview-svg" aria-hidden="true">
          <rect x="4" y="4" width="172" height="88" rx="6" fill="#f8fafc" stroke="#cbd5e1" />
          {[0, 1, 2, 3, 4].map((i) => (
            <g key={i}>
              <rect x={12 + i * 32} y="12" width="26" height="12" rx="3" fill={accent} />
              <rect x={12 + i * 32} y="30" width="26" height="15" rx="2" fill="#e0f2fe" />
              <rect x={12 + i * 32} y="49" width="26" height="15" rx="2" fill="#ffe4e6" />
              <rect x={12 + i * 32} y="68" width="26" height="15" rx="2" fill="#dcfce7" />
            </g>
          ))}
        </svg>
      );
    case "system_design":
      return (
        <svg viewBox="0 0 180 96" className="template-preview-svg" aria-hidden="true">
          <rect x="4" y="4" width="172" height="88" rx="6" fill="#f8fafc" stroke="#cbd5e1" />
          <rect x="12" y="34" width="28" height="26" rx="4" fill="#eef2ff" stroke="#6366f1" />
          <line x1="40" y1="47" x2="54" y2="47" stroke="#475569" strokeWidth="1.5" />
          <rect x="54" y="28" width="44" height="38" rx="4" fill="#dcfce7" stroke="#16a34a" />
          <line x1="98" y1="38" x2="128" y2="28" stroke="#d97706" strokeWidth="1.5" />
          <line x1="98" y1="56" x2="128" y2="66" stroke="#dc2626" strokeWidth="1.5" strokeDasharray="3 2" />
          <ellipse cx="146" cy="28" rx="20" ry="12" fill="#fef3c7" stroke="#d97706" />
          <ellipse cx="146" cy="66" rx="20" ry="12" fill="#fee2e2" stroke="#dc2626" />
        </svg>
      );
    case "kanban":
    default:
      return (
        <svg viewBox="0 0 180 96" className="template-preview-svg" aria-hidden="true">
          <rect x="4" y="4" width="172" height="88" rx="6" fill="#f8fafc" stroke="#cbd5e1" />
          {[0, 1, 2, 3].map((i) => (
            <g key={i}>
              <rect x={12 + i * 40} y="14" width="34" height="70" rx="4" fill="#fff" stroke="#e2e8f0" />
              <rect x={16 + i * 40} y="18" width="26" height="6" rx="2" fill={i === 1 ? accent : "#94a3b8"} />
              <rect x={16 + i * 40} y="28" width="26" height="14" rx="2" fill={["#fef08a", "#bfdbfe", "#fde68a", "#bbf7d0"][i]} />
              {i < 2 && <rect x={16 + i * 40} y="46" width="26" height="14" rx="2" fill={["#fef08a", "#bfdbfe"][i]} />}
              {i === 0 && <rect x={16 + i * 40} y="64" width="26" height="14" rx="2" fill="#fef08a" />}
            </g>
          ))}
        </svg>
      );
  }
}

export function TemplatePickerModal({
  isOpen,
  isServerBoard,
  canApplyToCurrentBoard = true,
  onClose,
  onApplyTemplate,
  onCreateBoardFromTemplate,
}: TemplatePickerModalProps) {
  if (!isOpen) {
    return null;
  }

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="shortcuts-modal template-picker-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="template-picker-title"
      >
        <div className="shortcuts-modal-header">
          <div>
            <h2 id="template-picker-title" className="shortcuts-modal-title">
              Board templates
            </h2>
            <p className="shortcuts-modal-subtitle">
              Start quickly with an editable layout backed by the shared collaborative document.
            </p>
          </div>
          <button
            type="button"
            className="minimap-close-btn"
            aria-label="Close templates"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="template-grid">
          {BOARD_TEMPLATES.map((template) => (
            <article key={template.id} className="template-card">
              <TemplatePreviewSvg id={template.id} accent={template.accentColor} />
              <div className="template-card-meta">
                <div className="template-card-head">
                  <h3 className="template-card-title">{template.name}</h3>
                  <span className="template-category-pill">{template.category}</span>
                </div>
                <p className="template-card-desc">{template.description}</p>
                <div className="template-card-actions">
                  <button
                    type="button"
                    className="server-btn-primary"
                    disabled={!canApplyToCurrentBoard}
                    onClick={() => {
                      if (!canApplyToCurrentBoard) return;
                      onApplyTemplate(template.id, "append");
                      onClose();
                    }}
                  >
                    Insert into board
                  </button>
                  {isServerBoard && onCreateBoardFromTemplate && (
                    <button
                      type="button"
                      className="server-btn-secondary"
                      onClick={() => {
                        onCreateBoardFromTemplate(template);
                        onClose();
                      }}
                    >
                      New board
                    </button>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      </div>
    </div>
  );
}
