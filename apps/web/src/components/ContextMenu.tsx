import type {
  AlignDirection,
  BoardObject,
  CreateToolType,
  DistributeAxis,
  GridMode,
  Point,
  SelectionLockState,
} from "@mirro/canvas-engine";
import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import {
  AlignBottomIcon,
  AlignCenterHIcon,
  AlignLeftIcon,
  AlignMiddleVIcon,
  AlignRightIcon,
  AlignTopIcon,
  BringForwardIcon,
  BringToFrontIcon,
  ChevronRightIcon,
  CopyIcon,
  DistributeHIcon,
  DistributeVIcon,
  DuplicateIcon,
  EditIcon,
  FitContentIcon,
  FrameIcon,
  LockIcon,
  RectangleIcon,
  SendBackwardIcon,
  SendToBackIcon,
  StickyNoteIcon,
  TextIcon,
  TrashIcon,
  UnlockIcon,
} from "./Icons.js";

export interface ContextMenuState {
  readonly screenPoint: Point;
  readonly worldPoint: Point;
  readonly mode: "object" | "canvas";
}

export interface ContextMenuProps {
  menu: ContextMenuState | null;
  selectedObjects: readonly BoardObject[];
  lockState: SelectionLockState;
  isReadOnly?: boolean;
  hasClipboard: boolean;
  totalObjects: number;
  gridMode: GridMode;
  isMiniMapOpen: boolean;
  onClose: () => void;
  onStartEdit: (id: string) => void;
  onCopy: () => void;
  onPaste: () => void;
  onDuplicate: () => void;
  onBringToFront: () => void;
  onBringForward: () => void;
  onSendBackward: () => void;
  onSendToBack: () => void;
  onAlign: (direction: AlignDirection) => void;
  onDistribute: (axis: DistributeAxis) => void;
  onToggleLock: () => void;
  onDelete: () => void;
  onQuickAddAt: (tool: CreateToolType, worldPoint: Point) => void;
  onSelectAll: () => void;
  onFitToContent: () => void;
  onZoomReset: () => void;
  onCycleGridMode: () => void;
  onToggleMiniMap: () => void;
  onClearBoard: () => void;
}

type SubmenuId = "arrange" | "align" | "add" | null;

const VIEWPORT_MARGIN = 10;

/**
 * Accessible right-click context menu for both object selections and the empty
 * canvas, featuring keyboard navigation (Arrow/Home/End/Enter/Escape) and
 * edge-clamped submenus.
 */
export function ContextMenu({
  menu,
  selectedObjects,
  lockState,
  isReadOnly = false,
  hasClipboard,
  totalObjects,
  gridMode,
  isMiniMapOpen,
  onClose,
  onStartEdit,
  onCopy,
  onPaste,
  onDuplicate,
  onBringToFront,
  onBringForward,
  onSendBackward,
  onSendToBack,
  onAlign,
  onDistribute,
  onToggleLock,
  onDelete,
  onQuickAddAt,
  onSelectAll,
  onFitToContent,
  onZoomReset,
  onCycleGridMode,
  onToggleMiniMap,
  onClearBoard,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [submenuState, setSubmenuState] = useState<{ menu: ContextMenuState; id: SubmenuId } | null>(null);
  const openSubmenu: SubmenuId = menu && submenuState?.menu === menu ? submenuState.id : null;
  const setOpenSubmenu = useCallback(
    (next: SubmenuId | ((current: SubmenuId) => SubmenuId)) => {
      if (!menu) return;
      setSubmenuState((prev) => {
        const current: SubmenuId = prev?.menu === menu ? prev.id : null;
        const resolved = typeof next === "function" ? next(current) : next;
        return resolved ? { menu, id: resolved } : null;
      });
    },
    [menu],
  );

  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 720;
  const estimatedWidth = 228;
  const estimatedHeight = menu?.mode === "object" ? 290 : 320;
  const position: Point = menu
    ? {
        x: Math.min(
          Math.max(VIEWPORT_MARGIN, menu.screenPoint.x),
          Math.max(VIEWPORT_MARGIN, vw - estimatedWidth - VIEWPORT_MARGIN),
        ),
        y: Math.min(
          Math.max(VIEWPORT_MARGIN, menu.screenPoint.y),
          Math.max(VIEWPORT_MARGIN, vh - estimatedHeight - VIEWPORT_MARGIN),
        ),
      }
    : { x: 0, y: 0 };
  const flipSubmenuLeft = position.x + estimatedWidth + 210 > vw - VIEWPORT_MARGIN;

  useEffect(() => {
    if (!menu) {
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      const firstItem = menuRef.current?.querySelector<HTMLButtonElement>(
        ':scope > button[role="menuitem"]:not(:disabled), :scope > .context-submenu-wrap > button[role="menuitem"]:not(:disabled)',
      );
      firstItem?.focus();
    });

    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        const activeInSubmenu =
          openSubmenu !== null &&
          Boolean(document.activeElement?.closest(".context-submenu"));
        if (activeInSubmenu) {
          setOpenSubmenu(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [menu, onClose, openSubmenu, setOpenSubmenu]);

  if (!menu) {
    return null;
  }

  const allLocked = lockState === "all";
  const single = selectedObjects.length === 1 ? (selectedObjects[0] ?? null) : null;
  const canEditSingle =
    !isReadOnly &&
    single !== null &&
    !single.locked &&
    (single.type === "sticky_note" || single.type === "text" || single.type === "shape" || single.type === "frame");
  const isMulti = selectedObjects.length >= 2;
  const canDistribute = !isReadOnly && selectedObjects.length >= 3 && !allLocked;

  const runAction = (fn: () => void) => {
    fn();
    onClose();
  };

  const handleRootKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(
        ':scope > button[role="menuitem"]:not(:disabled), :scope > .context-submenu-wrap > button[role="menuitem"]:not(:disabled)',
      ) ?? [],
    );
    if (items.length === 0) return;

    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(currentIndex + 1) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(currentIndex - 1 + items.length) % items.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    } else if (event.key === "ArrowLeft" && openSubmenu) {
      event.preventDefault();
      setOpenSubmenu(null);
    }
  };

  return (
    <div
      ref={menuRef}
      className="context-menu"
      style={{ left: position.x, top: position.y }}
      role="menu"
      aria-label={menu.mode === "object" ? "Object context menu" : "Canvas context menu"}
      onKeyDown={handleRootKeyDown}
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {menu.mode === "object" ? (
        <>
          {canEditSingle && single && (
            <button
              type="button"
              role="menuitem"
              className="dropdown-item"
              onClick={() => runAction(() => onStartEdit(single.id))}
            >
              <span className="dropdown-item-icon">
                <EditIcon />
              </span>
              <span className="dropdown-item-label">
                {single.type === "frame" ? "Rename frame" : "Edit text"}
              </span>
              <kbd className="menu-kbd">Dbl-click</kbd>
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="dropdown-item"
            onClick={() => runAction(onCopy)}
          >
            <span className="dropdown-item-icon">
              <CopyIcon />
            </span>
            <span className="dropdown-item-label">Copy</span>
            <kbd className="menu-kbd">Ctrl+C</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={isReadOnly}
            className="dropdown-item"
            onClick={() => runAction(onDuplicate)}
          >
            <span className="dropdown-item-icon">
              <DuplicateIcon />
            </span>
            <span className="dropdown-item-label">Duplicate</span>
            <kbd className="menu-kbd">Ctrl+D</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={isReadOnly || !hasClipboard}
            className="dropdown-item"
            onClick={() => runAction(onPaste)}
          >
            <span className="dropdown-item-label">Paste</span>
            <kbd className="menu-kbd">Ctrl+V</kbd>
          </button>

          <div className="dropdown-divider" role="separator" />

          <div
            className="context-submenu-wrap"
            onMouseEnter={() => {
              if (!isReadOnly && !allLocked) setOpenSubmenu("arrange");
            }}
            onMouseLeave={() => setOpenSubmenu((cur) => (cur === "arrange" ? null : cur))}
          >
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={openSubmenu === "arrange"}
              disabled={isReadOnly || allLocked}
              className="dropdown-item"
              onKeyDown={(event) => {
                if (event.key === "ArrowRight" && !isReadOnly && !allLocked) {
                  event.preventDefault();
                  setOpenSubmenu("arrange");
                }
              }}
              onClick={() => setOpenSubmenu((cur) => (cur === "arrange" ? null : "arrange"))}
            >
              <span className="dropdown-item-icon">
                <BringForwardIcon />
              </span>
              <span className="dropdown-item-label">Arrange</span>
              <ChevronRightIcon className="submenu-arrow" />
            </button>
            {openSubmenu === "arrange" && (
              <div
                className={`context-submenu ${flipSubmenuLeft ? "is-left" : ""}`}
                role="menu"
                aria-label="Arrange options"
              >
                <button
                  type="button"
                  role="menuitem"
                  className="dropdown-item"
                  onClick={() => runAction(onBringToFront)}
                >
                  <span className="dropdown-item-icon">
                    <BringToFrontIcon />
                  </span>
                  <span className="dropdown-item-label">Bring to front</span>
                  <kbd className="menu-kbd">Ctrl+]</kbd>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="dropdown-item"
                  onClick={() => runAction(onBringForward)}
                >
                  <span className="dropdown-item-icon">
                    <BringForwardIcon />
                  </span>
                  <span className="dropdown-item-label">Bring forward</span>
                  <kbd className="menu-kbd">]</kbd>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="dropdown-item"
                  onClick={() => runAction(onSendBackward)}
                >
                  <span className="dropdown-item-icon">
                    <SendBackwardIcon />
                  </span>
                  <span className="dropdown-item-label">Send backward</span>
                  <kbd className="menu-kbd">[</kbd>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="dropdown-item"
                  onClick={() => runAction(onSendToBack)}
                >
                  <span className="dropdown-item-icon">
                    <SendToBackIcon />
                  </span>
                  <span className="dropdown-item-label">Send to back</span>
                  <kbd className="menu-kbd">Ctrl+[</kbd>
                </button>
              </div>
            )}
          </div>

          {isMulti && (
            <div
              className="context-submenu-wrap"
              onMouseEnter={() => {
                if (!isReadOnly && !allLocked) setOpenSubmenu("align");
              }}
              onMouseLeave={() => setOpenSubmenu((cur) => (cur === "align" ? null : cur))}
            >
              <button
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={openSubmenu === "align"}
                disabled={isReadOnly || allLocked}
                className="dropdown-item"
                onKeyDown={(event) => {
                  if (event.key === "ArrowRight" && !isReadOnly && !allLocked) {
                    event.preventDefault();
                    setOpenSubmenu("align");
                  }
                }}
                onClick={() => setOpenSubmenu((cur) => (cur === "align" ? null : "align"))}
              >
                <span className="dropdown-item-icon">
                  <AlignLeftIcon />
                </span>
                <span className="dropdown-item-label">Align &amp; distribute</span>
                <ChevronRightIcon className="submenu-arrow" />
              </button>
              {openSubmenu === "align" && (
                <div
                  className={`context-submenu ${flipSubmenuLeft ? "is-left" : ""}`}
                  role="menu"
                  aria-label="Alignment and distribution"
                >
                  <button type="button" role="menuitem" className="dropdown-item" onClick={() => runAction(() => onAlign("left"))}>
                    <span className="dropdown-item-icon"><AlignLeftIcon /></span>
                    <span className="dropdown-item-label">Align left</span>
                  </button>
                  <button type="button" role="menuitem" className="dropdown-item" onClick={() => runAction(() => onAlign("center"))}>
                    <span className="dropdown-item-icon"><AlignCenterHIcon /></span>
                    <span className="dropdown-item-label">Align center</span>
                  </button>
                  <button type="button" role="menuitem" className="dropdown-item" onClick={() => runAction(() => onAlign("right"))}>
                    <span className="dropdown-item-icon"><AlignRightIcon /></span>
                    <span className="dropdown-item-label">Align right</span>
                  </button>
                  <div className="dropdown-divider" role="separator" />
                  <button type="button" role="menuitem" className="dropdown-item" onClick={() => runAction(() => onAlign("top"))}>
                    <span className="dropdown-item-icon"><AlignTopIcon /></span>
                    <span className="dropdown-item-label">Align top</span>
                  </button>
                  <button type="button" role="menuitem" className="dropdown-item" onClick={() => runAction(() => onAlign("middle"))}>
                    <span className="dropdown-item-icon"><AlignMiddleVIcon /></span>
                    <span className="dropdown-item-label">Align middle</span>
                  </button>
                  <button type="button" role="menuitem" className="dropdown-item" onClick={() => runAction(() => onAlign("bottom"))}>
                    <span className="dropdown-item-icon"><AlignBottomIcon /></span>
                    <span className="dropdown-item-label">Align bottom</span>
                  </button>
                  <div className="dropdown-divider" role="separator" />
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!canDistribute}
                    className="dropdown-item"
                    onClick={() => runAction(() => onDistribute("horizontal"))}
                  >
                    <span className="dropdown-item-icon"><DistributeHIcon /></span>
                    <span className="dropdown-item-label">Distribute horizontally</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!canDistribute}
                    className="dropdown-item"
                    onClick={() => runAction(() => onDistribute("vertical"))}
                  >
                    <span className="dropdown-item-icon"><DistributeVIcon /></span>
                    <span className="dropdown-item-label">Distribute vertically</span>
                  </button>
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            role="menuitem"
            disabled={isReadOnly}
            className="dropdown-item"
            onClick={() => runAction(onToggleLock)}
          >
            <span className="dropdown-item-icon">
              {allLocked ? <UnlockIcon /> : <LockIcon />}
            </span>
            <span className="dropdown-item-label">{allLocked ? "Unlock" : "Lock"}</span>
          </button>

          <div className="dropdown-divider" role="separator" />

          <button
            type="button"
            role="menuitem"
            disabled={isReadOnly || allLocked}
            className="dropdown-item is-danger"
            onClick={() => runAction(onDelete)}
          >
            <span className="dropdown-item-icon">
              <TrashIcon />
            </span>
            <span className="dropdown-item-label">Delete</span>
            <kbd className="menu-kbd">Del</kbd>
          </button>
        </>
      ) : (
        <>
          <div
            className="context-submenu-wrap"
            onMouseEnter={() => {
              if (!isReadOnly) setOpenSubmenu("add");
            }}
            onMouseLeave={() => setOpenSubmenu((cur) => (cur === "add" ? null : cur))}
          >
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={openSubmenu === "add"}
              disabled={isReadOnly}
              className="dropdown-item"
              onKeyDown={(event) => {
                if (event.key === "ArrowRight" && !isReadOnly) {
                  event.preventDefault();
                  setOpenSubmenu("add");
                }
              }}
              onClick={() => setOpenSubmenu((cur) => (cur === "add" ? null : "add"))}
            >
              <span className="dropdown-item-icon">
                <StickyNoteIcon />
              </span>
              <span className="dropdown-item-label">Add element here</span>
              <ChevronRightIcon className="submenu-arrow" />
            </button>
            {openSubmenu === "add" && (
              <div
                className={`context-submenu ${flipSubmenuLeft ? "is-left" : ""}`}
                role="menu"
                aria-label="Add element"
              >
                <button
                  type="button"
                  role="menuitem"
                  className="dropdown-item"
                  onClick={() => runAction(() => onQuickAddAt("sticky_note", menu.worldPoint))}
                >
                  <span className="dropdown-item-icon"><StickyNoteIcon /></span>
                  <span className="dropdown-item-label">Sticky note</span>
                  <kbd className="menu-kbd">N</kbd>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="dropdown-item"
                  onClick={() => runAction(() => onQuickAddAt("rectangle", menu.worldPoint))}
                >
                  <span className="dropdown-item-icon"><RectangleIcon /></span>
                  <span className="dropdown-item-label">Rectangle</span>
                  <kbd className="menu-kbd">R</kbd>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="dropdown-item"
                  onClick={() => runAction(() => onQuickAddAt("text", menu.worldPoint))}
                >
                  <span className="dropdown-item-icon"><TextIcon /></span>
                  <span className="dropdown-item-label">Text</span>
                  <kbd className="menu-kbd">T</kbd>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="dropdown-item"
                  onClick={() => runAction(() => onQuickAddAt("frame", menu.worldPoint))}
                >
                  <span className="dropdown-item-icon"><FrameIcon /></span>
                  <span className="dropdown-item-label">Frame</span>
                  <kbd className="menu-kbd">F</kbd>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            role="menuitem"
            disabled={isReadOnly || !hasClipboard}
            className="dropdown-item"
            onClick={() => runAction(onPaste)}
          >
            <span className="dropdown-item-label">Paste</span>
            <kbd className="menu-kbd">Ctrl+V</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={totalObjects === 0}
            className="dropdown-item"
            onClick={() => runAction(onSelectAll)}
          >
            <span className="dropdown-item-label">Select all</span>
            <kbd className="menu-kbd">Ctrl+A</kbd>
          </button>

          <div className="dropdown-divider" role="separator" />

          <button
            type="button"
            role="menuitem"
            className="dropdown-item"
            onClick={() => runAction(onFitToContent)}
          >
            <span className="dropdown-item-icon">
              <FitContentIcon />
            </span>
            <span className="dropdown-item-label">Fit to content</span>
            <kbd className="menu-kbd">Shift+1</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            className="dropdown-item"
            onClick={() => runAction(onZoomReset)}
          >
            <span className="dropdown-item-label">Reset zoom to 100%</span>
            <kbd className="menu-kbd">Ctrl+0</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            className="dropdown-item"
            onClick={() => runAction(onCycleGridMode)}
          >
            <span className="dropdown-item-label">
              Grid: {gridMode === "dots" ? "Dots" : gridMode === "lines" ? "Lines" : "Hidden"}
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="dropdown-item"
            onClick={() => runAction(onToggleMiniMap)}
          >
            <span className="dropdown-item-label">
              {isMiniMapOpen ? "Hide mini-map" : "Show mini-map"}
            </span>
          </button>

          {totalObjects > 0 && !isReadOnly && (
            <>
              <div className="dropdown-divider" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="dropdown-item is-danger"
                onClick={() => runAction(onClearBoard)}
              >
                <span className="dropdown-item-icon">
                  <TrashIcon />
                </span>
                <span className="dropdown-item-label">Clear board</span>
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
}
