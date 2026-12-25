import type { BoardSnapshot } from "@mirro/canvas-engine";
import { useState } from "react";
import {
  exportBoard,
  type ExportFormat,
  type ExportScope,
} from "../persistence/board-export.js";
import { CloseIcon } from "./Icons.js";

export interface ExportModalProps {
  isOpen: boolean;
  snapshot: BoardSnapshot;
  selectedIds: readonly string[];
  canExport?: boolean;
  onClose: () => void;
  onNotify: (tone: "info" | "success" | "warning" | "error", text: string) => void;
}

const FORMAT_OPTIONS: readonly { value: ExportFormat; label: string; hint: string }[] = [
  { value: "png", label: "PNG", hint: "High-resolution raster image" },
  { value: "svg", label: "SVG", hint: "Lossless scalable vector graphics" },
  { value: "pdf", label: "PDF", hint: "Print-ready single-page document" },
  { value: "json", label: "JSON", hint: "Validated Mirro board backup for re-import" },
];

export function ExportModal({
  isOpen,
  snapshot,
  selectedIds,
  canExport = true,
  onClose,
  onNotify,
}: ExportModalProps) {
  const hasSelection = selectedIds.length > 0;
  const [format, setFormat] = useState<ExportFormat>("png");
  const [scope, setScope] = useState<ExportScope>(hasSelection ? "selection" : "board");
  const [scale, setScale] = useState<1 | 2>(2);
  const [transparentBg, setTransparentBg] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) {
    return null;
  }

  const effectiveScope: ExportScope = scope === "selection" && !hasSelection ? "board" : scope;
  const objectCount =
    effectiveScope === "selection" ? selectedIds.length : snapshot.objects.length;

  const handleExport = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await exportBoard(snapshot, {
        format,
        scope: effectiveScope,
        selectedIds: effectiveScope === "selection" ? selectedIds : undefined,
        scale,
        backgroundColor:
          transparentBg && (format === "png" || format === "svg") ? null : "#ffffff",
      });
      const kb = (result.byteSize / 1024).toFixed(1);
      onNotify("success", `Exported ${result.filename} (${result.objectCount} objects, ${kb} KB)`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Export failed.");
    } finally {
      setBusy(false);
    }
  };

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
        className="shortcuts-modal export-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-modal-title"
      >
        <div className="shortcuts-modal-header">
          <div>
            <h2 id="export-modal-title" className="shortcuts-modal-title">
              Export board
            </h2>
            <p className="shortcuts-modal-subtitle">
              Preserve positions, dimensions, text formatting, and connector routing.
            </p>
          </div>
          <button
            type="button"
            className="minimap-close-btn"
            aria-label="Close export dialog"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        {!canExport && (
          <div className="server-error-banner" role="alert">
            Your role does not have permission to export this board.
          </div>
        )}
        {error && (
          <div className="server-error-banner" role="alert">
            {error}
          </div>
        )}

        <div className="export-section">
          <span className="export-label">Format</span>
          <div className="export-format-grid" role="radiogroup" aria-label="Export format">
            {FORMAT_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={format === opt.value}
                className={`export-format-btn ${format === opt.value ? "is-active" : ""}`}
                onClick={() => setFormat(opt.value)}
              >
                <strong>{opt.label}</strong>
                <span>{opt.hint}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="export-section">
          <span className="export-label">Area</span>
          <div className="server-tabs">
            <button
              type="button"
              className={`server-tab ${effectiveScope === "board" ? "is-active" : ""}`}
              onClick={() => setScope("board")}
            >
              Entire board ({snapshot.objects.length})
            </button>
            <button
              type="button"
              className={`server-tab ${effectiveScope === "selection" ? "is-active" : ""}`}
              disabled={!hasSelection}
              onClick={() => setScope("selection")}
            >
              Selected area ({selectedIds.length})
            </button>
          </div>
        </div>

        {(format === "png" || format === "pdf") && (
          <div className="export-section">
            <span className="export-label">Resolution</span>
            <div className="server-tabs">
              <button
                type="button"
                className={`server-tab ${scale === 1 ? "is-active" : ""}`}
                onClick={() => setScale(1)}
              >
                1× Standard
              </button>
              <button
                type="button"
                className={`server-tab ${scale === 2 ? "is-active" : ""}`}
                onClick={() => setScale(2)}
              >
                2× Retina
              </button>
            </div>
          </div>
        )}

        {(format === "png" || format === "svg") && (
          <label className="export-checkbox-row">
            <input
              type="checkbox"
              checked={transparentBg}
              onChange={(e) => setTransparentBg(e.target.checked)}
            />
            <span>Transparent background</span>
          </label>
        )}

        <div className="export-footer">
          <span className="export-summary">
            {objectCount} {objectCount === 1 ? "object" : "objects"} · {format.toUpperCase()}
          </span>
          <div className="server-actions-row">
            <button type="button" className="server-btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="server-btn-primary"
              disabled={busy || !canExport}
              onClick={() => void handleExport()}
            >
              {busy ? "Exporting…" : `Download ${format.toUpperCase()}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
