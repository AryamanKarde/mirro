import { memo, useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import {
  FitContentIcon,
  KeyboardIcon,
  LayoutSampleIcon,
  MagnetIcon,
  MapIcon,
  MoreHorizontalIcon,
  TrashIcon,
} from "./Icons.js";
import { TooltipButton } from "./TooltipButton.js";

export interface TopToolbarProps {
  boardTitle: string;
  objectCount: number;
  snapEnabled: boolean;
  isMiniMapOpen: boolean;
  isShortcutsOpen: boolean;
  onRenameBoard: (title: string) => void;
  onToggleSnap: () => void;
  onToggleMiniMap: () => void;
  onToggleShortcuts: () => void;
  onFitToContent: () => void;
  onSelectAll: () => void;
  onLoadSampleBoard: () => void;
  onClearBoard: () => void;
}

/**
 * Polished Miro-inspired top bar split into cohesive left (brand, inline-editable
 * board title, status, board menu) and right (snapping, mini-map, shortcuts) pills.
 */
function TopToolbarComponent({
  boardTitle,
  objectCount,
  snapEnabled,
  isMiniMapOpen,
  isShortcutsOpen,
  onRenameBoard,
  onToggleSnap,
  onToggleMiniMap,
  onToggleShortcuts,
  onFitToContent,
  onSelectAll,
  onLoadSampleBoard,
  onClearBoard,
}: TopToolbarProps) {
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(boardTitle);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const closeMenu = () => {
    setMenuOpen(false);
    setConfirmClear(false);
  };

  useEffect(() => {
    if (isEditingTitle) {
      const id = window.requestAnimationFrame(() => {
        titleInputRef.current?.focus();
        titleInputRef.current?.select();
      });
      return () => window.cancelAnimationFrame(id);
    }
    return undefined;
  }, [isEditingTitle]);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
        setConfirmClear(false);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setMenuOpen(false);
        setConfirmClear(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [menuOpen]);

  const commitTitle = () => {
    const trimmed = titleDraft.trim() || "Untitled board";
    setTitleDraft(trimmed);
    setIsEditingTitle(false);
    if (trimmed !== boardTitle) {
      onRenameBoard(trimmed);
    }
  };

  const handleTitleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      commitTitle();
    } else if (event.key === "Escape") {
      setTitleDraft(boardTitle);
      setIsEditingTitle(false);
    }
  };

  return (
    <div className="hud-top-bar">
      <header className="hud-panel hud-top-left" aria-label="Board header">
        <span className="brand-mark" aria-hidden="true">
          M
        </span>

        {isEditingTitle ? (
          <input
            ref={titleInputRef}
            type="text"
            name="board-title"
            className="board-title-input"
            aria-label="Board title"
            value={titleDraft}
            onChange={(event) => setTitleDraft(event.target.value)}
            onBlur={commitTitle}
            onKeyDown={handleTitleKeyDown}
          />
        ) : (
          <button
            type="button"
            className="board-title-button"
            title="Click to rename board"
            aria-label={`Board title: ${boardTitle}. Click to rename`}
            onClick={() => {
              setTitleDraft(boardTitle);
              setIsEditingTitle(true);
            }}
          >
            <span className="board-title">{boardTitle}</span>
          </button>
        )}

        <span className="local-badge" title="Saved in browser memory">
          Local
        </span>

        <span className="toolbar-divider hide-narrow" aria-hidden="true" />

        <div ref={menuRef} className="board-menu-wrap">
          <TooltipButton
            label="Board menu"
            placement="bottom"
            className={`tool-button-sm ${menuOpen ? "is-active" : ""}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => {
              if (menuOpen) closeMenu();
              else setMenuOpen(true);
            }}
          >
            <MoreHorizontalIcon />
          </TooltipButton>

          {menuOpen && (
            <div
              className="dropdown-popover board-menu-popover"
              role="menu"
              aria-label="Board actions"
              onPointerDown={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                role="menuitem"
                className="dropdown-item"
                disabled={objectCount === 0}
                onClick={() => {
                  onSelectAll();
                  closeMenu();
                }}
              >
                <span className="dropdown-item-label">Select all</span>
                <kbd className="menu-kbd">Ctrl+A</kbd>
              </button>
              <button
                type="button"
                role="menuitem"
                className="dropdown-item"
                onClick={() => {
                  onFitToContent();
                  closeMenu();
                }}
              >
                <span className="dropdown-item-icon">
                  <FitContentIcon />
                </span>
                <span className="dropdown-item-label">Fit to content</span>
                <kbd className="menu-kbd">Shift+1</kbd>
              </button>
              <div className="dropdown-divider" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="dropdown-item"
                onClick={() => {
                  onLoadSampleBoard();
                  closeMenu();
                }}
              >
                <span className="dropdown-item-icon">
                  <LayoutSampleIcon />
                </span>
                <span className="dropdown-item-label">Load sample board</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={objectCount === 0}
                className={`dropdown-item ${confirmClear ? "is-danger-confirm" : "is-danger"}`}
                onClick={() => {
                  if (!confirmClear) {
                    setConfirmClear(true);
                    return;
                  }
                  onClearBoard();
                  closeMenu();
                }}
              >
                <span className="dropdown-item-icon">
                  <TrashIcon />
                </span>
                <span className="dropdown-item-label">
                  {confirmClear ? "Click again to clear" : "Clear board"}
                </span>
              </button>
            </div>
          )}
        </div>
      </header>

      <div className="hud-panel hud-top-right" role="toolbar" aria-label="Workspace preferences">
        <TooltipButton
          label={snapEnabled ? "Snapping on (hold Alt to bypass)" : "Snapping off"}
          placement="bottom"
          className={`tool-button-sm ${snapEnabled ? "is-active" : ""}`}
          aria-pressed={snapEnabled}
          onClick={onToggleSnap}
        >
          <MagnetIcon />
        </TooltipButton>

        <TooltipButton
          label={isMiniMapOpen ? "Hide mini-map" : "Show mini-map"}
          placement="bottom"
          className={`tool-button-sm ${isMiniMapOpen ? "is-active" : ""}`}
          aria-pressed={isMiniMapOpen}
          onClick={onToggleMiniMap}
        >
          <MapIcon />
        </TooltipButton>

        <span className="toolbar-divider" aria-hidden="true" />

        <TooltipButton
          label="Keyboard shortcuts"
          shortcut={["?"]}
          placement="bottom"
          className={`tool-button-sm ${isShortcutsOpen ? "is-active" : ""}`}
          aria-pressed={isShortcutsOpen}
          onClick={onToggleShortcuts}
        >
          <KeyboardIcon />
        </TooltipButton>
      </div>
    </div>
  );
}

export const TopToolbar = memo(TopToolbarComponent);
