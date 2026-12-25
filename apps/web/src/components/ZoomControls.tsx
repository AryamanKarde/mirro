import { ZOOM_PRESETS } from "@mirro/canvas-engine";
import type { GridMode } from "@mirro/canvas-engine";
import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { BoardTransientStore } from "../canvas/transient-store.js";
import {
  CheckIcon,
  ChevronDownIcon,
  FitContentIcon,
  GridDotsIcon,
  GridLinesIcon,
  GridOffIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "./Icons.js";
import { TooltipButton } from "./TooltipButton.js";

export interface ZoomControlsProps {
  transientStore: BoardTransientStore;
  gridMode: GridMode;
  onCycleGridMode: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onSetZoom: (zoom: number) => void;
  onZoomReset: () => void;
  onFitToContent: () => void;
}

const GRID_LABELS: Record<GridMode, string> = {
  dots: "Dot grid (switch to lines)",
  lines: "Line grid (hide grid)",
  none: "Grid hidden (show dots)",
};

const DISPLAY_PRESETS = ZOOM_PRESETS.filter((preset) => preset >= 0.25 && preset <= 3);

/**
 * Bottom-right viewport controls pill subscribing directly to transient viewport
 * state so panning/zooming never re-renders the root App shell.
 */
function ZoomControlsComponent({
  transientStore,
  gridMode,
  onCycleGridMode,
  onZoomIn,
  onZoomOut,
  onSetZoom,
  onZoomReset,
  onFitToContent,
}: ZoomControlsProps) {
  const subscribe = useCallback(
    (listener: () => void) => transientStore.subscribeViewport(listener),
    [transientStore],
  );
  const getSnapshot = useCallback(() => transientStore.getViewportSnapshot(), [transientStore]);
  const { viewport } = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const zoomPercentNumber = Math.round(viewport.zoom * 100);
  const zoomPercent = `${zoomPercentNumber}%`;

  useEffect(() => {
    if (!menuOpen) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setMenuOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [menuOpen]);

  return (
    <div className="hud-panel hud-bottom-right" role="toolbar" aria-label="Viewport controls">
      <TooltipButton label={GRID_LABELS[gridMode]} placement="top" onClick={onCycleGridMode}>
        {gridMode === "dots" ? (
          <GridDotsIcon />
        ) : gridMode === "lines" ? (
          <GridLinesIcon />
        ) : (
          <GridOffIcon />
        )}
      </TooltipButton>

      <TooltipButton
        label="Fit to content"
        shortcut={["Shift", "1"]}
        placement="top"
        onClick={onFitToContent}
      >
        <FitContentIcon />
      </TooltipButton>

      <span className="toolbar-divider" aria-hidden="true" />

      <TooltipButton label="Zoom out" shortcut={["Ctrl", "-"]} placement="top" onClick={onZoomOut}>
        <ZoomOutIcon />
      </TooltipButton>

      <div ref={menuRef} className="zoom-menu-wrap">
        <button
          ref={triggerRef}
          type="button"
          className={`zoom-readout ${menuOpen ? "is-open" : ""}`}
          aria-label={`Zoom ${zoomPercent}. Open zoom menu`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title="Zoom level & presets"
          onClick={() => setMenuOpen((open) => !open)}
        >
          <span>{zoomPercent}</span>
          <ChevronDownIcon className="zoom-caret" />
        </button>

        {menuOpen && (
          <div
            className="dropdown-popover zoom-popover"
            role="menu"
            aria-label="Zoom presets"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              role="menuitem"
              className="dropdown-item"
              onClick={() => {
                onZoomIn();
                setMenuOpen(false);
              }}
            >
              <span className="dropdown-item-label">Zoom in</span>
              <kbd className="menu-kbd">Ctrl++</kbd>
            </button>
            <button
              type="button"
              role="menuitem"
              className="dropdown-item"
              onClick={() => {
                onZoomOut();
                setMenuOpen(false);
              }}
            >
              <span className="dropdown-item-label">Zoom out</span>
              <kbd className="menu-kbd">Ctrl+-</kbd>
            </button>
            <button
              type="button"
              role="menuitem"
              className="dropdown-item"
              onClick={() => {
                onFitToContent();
                setMenuOpen(false);
              }}
            >
              <span className="dropdown-item-label">Fit to content</span>
              <kbd className="menu-kbd">Shift+1</kbd>
            </button>
            <div className="dropdown-divider" role="separator" />
            {DISPLAY_PRESETS.map((preset) => {
              const presetPct = Math.round(preset * 100);
              const isCurrent = Math.abs(viewport.zoom - preset) < 0.01;
              return (
                <button
                  key={preset}
                  type="button"
                  role="menuitem"
                  className={`dropdown-item ${isCurrent ? "is-active" : ""}`}
                  onClick={() => {
                    if (preset === 1) {
                      onZoomReset();
                    } else {
                      onSetZoom(preset);
                    }
                    setMenuOpen(false);
                  }}
                >
                  <span className="dropdown-item-label">{presetPct}%</span>
                  {preset === 1 && !isCurrent && <kbd className="menu-kbd">Ctrl+0</kbd>}
                  {isCurrent && <CheckIcon className="dropdown-check" />}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <TooltipButton label="Zoom in" shortcut={["Ctrl", "+"]} placement="top" onClick={onZoomIn}>
        <ZoomInIcon />
      </TooltipButton>
    </div>
  );
}

export const ZoomControls = memo(ZoomControlsComponent);
