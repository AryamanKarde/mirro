import {
  CONNECTOR_STROKE_WIDTHS,
  DEFAULT_SHAPE_FONT_SIZE,
  DEFAULT_STICKY_NOTE_FONT_SIZE,
  FRAME_BACKGROUND_COLORS,
  FRAME_BORDER_COLORS,
  SHAPE_FILL_COLORS,
  SHAPE_STROKE_COLORS,
  STICKY_NOTE_COLORS,
  TEXT_COLORS,
  getBoardObjectBounds,
  getObjectRotationDegrees,
  getRectBounds,
  isRotatableObject,
  normalizeRotationDegrees,
  worldRectToScreen,
} from "@mirro/canvas-engine";
import type {
  AlignDirection,
  BoardObject,
  BoardObjectPatch,
  ConnectorArrowStyle,
  ConnectorLineStyle,
  ConnectorRouteType,
  DistributeAxis,
  Rect,
  SelectionLockState,
  ShapeKind,
} from "@mirro/canvas-engine";
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { BoardTransientStore } from "../canvas/transient-store.js";
import { ColorPickerPopover } from "./ColorPickerPopover.js";
import {
  AlignBottomIcon,
  AlignCenterHIcon,
  AlignLeftIcon,
  AlignMiddleVIcon,
  AlignRightIcon,
  AlignTopIcon,
  ArrowStylePreviewIcon,
  BringForwardIcon,
  BringToFrontIcon,
  ChevronDownIcon,
  CommentIcon,
  CopyIcon,
  DiamondIcon,
  DistributeHIcon,
  DistributeVIcon,
  DuplicateIcon,
  EditIcon,
  EllipseIcon,
  LineDashedIcon,
  LineSolidIcon,
  LockIcon,
  RectangleIcon,
  RotateCcwIcon,
  RotateCwIcon,
  RoundedRectIcon,
  SendBackwardIcon,
  SendToBackIcon,
  SparklesIcon,
  TrashIcon,
  UnlockIcon,
} from "./Icons.js";
import { TextFormatControls } from "./TextFormatControls.js";
import { TooltipButton } from "./TooltipButton.js";

export interface ObjectToolbarProps {
  selectedObjects: readonly BoardObject[];
  lockState: SelectionLockState;
  isReadOnly?: boolean;
  transientStore: BoardTransientStore;
  onUpdate: (id: string, patch: BoardObjectPatch) => void;
  onAlign: (direction: AlignDirection) => void;
  onDistribute: (axis: DistributeAxis) => void;
  onCopy: () => void;
  onDuplicate: () => void;
  onBringForward: () => void;
  onSendBackward: () => void;
  onBringToFront: () => void;
  onSendToBack: () => void;
  onToggleLock: () => void;
  onDelete: () => void;
  onStartEdit: (id: string) => void;
  onClusterWithAi?: () => void;
  onAddCommentForObject?: (object: BoardObject) => void;
}

const SHAPE_KINDS: readonly { value: ShapeKind; label: string }[] = [
  { value: "rectangle", label: "Rectangle" },
  { value: "rounded_rectangle", label: "Rounded rectangle" },
  { value: "ellipse", label: "Ellipse" },
  { value: "diamond", label: "Diamond" },
];

const ARROW_OPTIONS: readonly { value: ConnectorArrowStyle; label: string }[] = [
  { value: "none", label: "None" },
  { value: "arrow", label: "Filled arrow" },
  { value: "open_arrow", label: "Open arrow" },
];

const LINE_OPTIONS: readonly { value: ConnectorLineStyle; label: string }[] = [
  { value: "solid", label: "Solid" },
  { value: "dashed", label: "Dashed" },
];

const ROUTE_OPTIONS: readonly { value: ConnectorRouteType; label: string }[] = [
  { value: "straight", label: "Straight" },
  { value: "orthogonal", label: "Elbow" },
  { value: "curved", label: "Curved" },
];

const TOOLBAR_TOP_SAFE = 68;
const TOOLBAR_BOTTOM_SAFE = 72;
const TOOLBAR_LEFT_SAFE = 72;
const TOOLBAR_RIGHT_SAFE = 20;
const SELECTION_GAP = 14;

function ShapeKindGlyph({ kind }: { kind: ShapeKind }) {
  switch (kind) {
    case "rectangle":
      return <RectangleIcon />;
    case "rounded_rectangle":
      return <RoundedRectIcon />;
    case "ellipse":
      return <EllipseIcon />;
    case "diamond":
      return <DiamondIcon />;
  }
}

function RotationPopover({
  value,
  disabled,
  placement,
  onChange,
}: {
  value: number;
  disabled: boolean;
  placement: "top" | "bottom";
  onChange: (nextRotation: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(String(Math.round(value * 10) / 10));
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setDraft(String(Math.round(value * 10) / 10));
  }, [value]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open]);

  const commitDraft = () => {
    const parsed = Number(draft);
    if (Number.isFinite(parsed)) {
      const normalized = normalizeRotationDegrees(parsed);
      onChange(normalized);
      setDraft(String(Math.round(normalized * 10) / 10));
    } else {
      setDraft(String(Math.round(value * 10) / 10));
    }
  };

  const displayAngle = Math.round(value * 10) / 10;

  return (
    <div ref={wrapRef} className="ctx-menu-wrap">
      <button
        type="button"
        disabled={disabled}
        className={`ctx-chip-btn rotation-trigger ${open ? "is-active" : ""} ${Math.abs(displayAngle) > 0.01 ? "has-rotation" : ""}`}
        aria-label={`Rotation: ${displayAngle}°`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Rotation angle"
        onClick={() => setOpen((v) => !v)}
      >
        <RotateCwIcon />
        <span>{displayAngle}°</span>
      </button>

      {open && (
        <div
          className={`dropdown-popover rotation-popover placement-${placement}`}
          role="dialog"
          aria-label="Rotation controls"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <div className="rotation-popover-row">
            <label className="rotation-input-wrap" aria-label="Angle in degrees">
              <input
                type="number"
                className="rotation-input"
                min={-180}
                max={180}
                step={1}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onBlur={commitDraft}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === "Enter") {
                    commitDraft();
                  }
                }}
              />
              <span className="rotation-unit">°</span>
            </label>
            <TooltipButton
              label="Rotate -90°"
              placement={placement}
              className="tool-button-sm"
              onClick={() => onChange(normalizeRotationDegrees(value - 90))}
            >
              <RotateCcwIcon />
            </TooltipButton>
            <TooltipButton
              label="Rotate +90°"
              placement={placement}
              className="tool-button-sm"
              onClick={() => onChange(normalizeRotationDegrees(value + 90))}
            >
              <RotateCwIcon />
            </TooltipButton>
            <button
              type="button"
              className="ctx-chip-btn"
              disabled={Math.abs(value) < 0.01}
              onClick={() => onChange(0)}
              title="Reset rotation to 0°"
            >
              0°
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ArrangeMenuButton({
  disabled,
  placement,
  onBringToFront,
  onBringForward,
  onSendBackward,
  onSendToBack,
}: {
  disabled: boolean;
  placement: "top" | "bottom";
  onBringToFront: () => void;
  onBringForward: () => void;
  onSendBackward: () => void;
  onSendToBack: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="ctx-menu-wrap">
      <TooltipButton
        label="Arrange layers"
        placement={placement}
        disabled={disabled}
        className={`tool-button-sm ${open ? "is-active" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <BringForwardIcon />
      </TooltipButton>

      {open && (
        <div
          className={`dropdown-popover arrange-popover placement-${placement}`}
          role="menu"
          aria-label="Arrange order"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="dropdown-item"
            onClick={() => {
              onBringToFront();
              setOpen(false);
            }}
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
            onClick={() => {
              onBringForward();
              setOpen(false);
            }}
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
            onClick={() => {
              onSendBackward();
              setOpen(false);
            }}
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
            onClick={() => {
              onSendToBack();
              setOpen(false);
            }}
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
  );
}

function ArrowStylePopover({
  label,
  direction,
  value,
  disabled,
  placement,
  onSelect,
}: {
  label: string;
  direction: "start" | "end";
  value: ConnectorArrowStyle;
  disabled: boolean;
  placement: "top" | "bottom";
  onSelect: (value: ConnectorArrowStyle) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="ctx-menu-wrap">
      <button
        type="button"
        disabled={disabled}
        className={`arrow-picker-trigger ${open ? "is-open" : ""}`}
        aria-label={`${label}: ${value}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={label}
        onClick={() => setOpen((v) => !v)}
      >
        <ArrowStylePreviewIcon style={value} direction={direction} />
        <ChevronDownIcon className="color-trigger-caret" />
      </button>

      {open && (
        <div
          className={`dropdown-popover arrow-popover placement-${placement}`}
          role="listbox"
          aria-label={label}
          onPointerDown={(event) => event.stopPropagation()}
        >
          {ARROW_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={value === option.value}
              className={`dropdown-item ${value === option.value ? "is-active" : ""}`}
              onClick={() => {
                onSelect(option.value);
                setOpen(false);
              }}
            >
              <ArrowStylePreviewIcon style={option.value} direction={direction} />
              <span className="dropdown-item-label">{option.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Floating Miro-inspired contextual toolbar that adapts to the active selection
 * and anchors above/below its bounding box with safe viewport clamping.
 */
function ObjectToolbarComponent({
  selectedObjects,
  lockState,
  isReadOnly = false,
  transientStore,
  onUpdate,
  onAlign,
  onDistribute,
  onCopy,
  onDuplicate,
  onBringForward,
  onSendBackward,
  onBringToFront,
  onSendToBack,
  onToggleLock,
  onDelete,
  onStartEdit,
  onClusterWithAi,
  onAddCommentForObject,
}: ObjectToolbarProps) {
  const subscribeViewport = useCallback(
    (listener: () => void) => transientStore.subscribeViewport(listener),
    [transientStore],
  );
  const getViewportSnapshot = useCallback(
    () => transientStore.getViewportSnapshot(),
    [transientStore],
  );
  const { viewport, containerSize } = useSyncExternalStore(
    subscribeViewport,
    getViewportSnapshot,
    getViewportSnapshot,
  );

  const subscribeInteraction = useCallback(
    (listener: () => void) => transientStore.subscribeInteraction(listener),
    [transientStore],
  );
  const getIsInteracting = useCallback(() => transientStore.getIsInteracting(), [transientStore]);
  const isInteracting = useSyncExternalStore(
    subscribeInteraction,
    getIsInteracting,
    getIsInteracting,
  );

  const [textControlsForId, setTextControlsForId] = useState<string | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const textPopoverRef = useRef<HTMLDivElement | null>(null);
  const [toolbarWidth, setToolbarWidth] = useState(420);

  const selectionBounds: Rect | null = useMemo(() => {
    if (selectedObjects.length === 0) return null;
    return getRectBounds(selectedObjects.map((object) => getBoardObjectBounds(object)));
  }, [selectedObjects]);

  const singleId = selectedObjects.length === 1 ? (selectedObjects[0]?.id ?? null) : null;
  const showTextControls = singleId !== null && textControlsForId === singleId;
  const hasSelection = selectedObjects.length > 0;

  useEffect(() => {
    const el = toolbarRef.current;
    if (!hasSelection || !el || typeof ResizeObserver === "undefined") {
      return;
    }
    const updateWidth = () => {
      const next = el.offsetWidth;
      if (next > 0) {
        setToolbarWidth((prev) => (Math.abs(prev - next) > 2 ? next : prev));
      }
    };
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasSelection, singleId]);

  useEffect(() => {
    if (!showTextControls) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (textPopoverRef.current && !textPopoverRef.current.contains(event.target as Node)) {
        setTextControlsForId(null);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setTextControlsForId(null);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [showTextControls]);

  if (selectedObjects.length === 0 || !selectionBounds) {
    return null;
  }

  const isMulti = selectedObjects.length > 1;
  const object = isMulti ? null : (selectedObjects[0] ?? null);
  const allLocked = lockState === "all";
  const singleLocked = Boolean(object?.locked);
  const canDistribute = selectedObjects.length >= 3 && !allLocked;
  const stickyCount = selectedObjects.filter((obj) => obj.type === "sticky_note").length;

  // Compute clamped floating screen position around selection bounds using measured width.
  const screenRect = worldRectToScreen(selectionBounds, viewport);
  const viewW = containerSize.width > 0 ? containerSize.width : 1280;
  const viewH = containerSize.height > 0 ? containerSize.height : 720;

  const isOffScreen =
    screenRect.x + screenRect.width < TOOLBAR_LEFT_SAFE ||
    screenRect.x > viewW - TOOLBAR_RIGHT_SAFE ||
    screenRect.y + screenRect.height < TOOLBAR_TOP_SAFE ||
    screenRect.y > viewH - TOOLBAR_BOTTOM_SAFE;

  const maxToolbarWidth = Math.max(320, viewW - TOOLBAR_LEFT_SAFE - TOOLBAR_RIGHT_SAFE);
  const effectiveWidth = Math.min(toolbarWidth, maxToolbarWidth);
  const idealCenterX = isOffScreen ? viewW / 2 : screenRect.x + screenRect.width / 2;
  const clampedLeft = Math.min(
    Math.max(idealCenterX - effectiveWidth / 2, TOOLBAR_LEFT_SAFE),
    Math.max(TOOLBAR_LEFT_SAFE, viewW - TOOLBAR_RIGHT_SAFE - effectiveWidth),
  );

  let top = TOOLBAR_TOP_SAFE;
  let popoverPlacement: "top" | "bottom" = "bottom";

  if (!isOffScreen) {
    const aboveY = screenRect.y - SELECTION_GAP - 46;
    const belowY = screenRect.y + screenRect.height + SELECTION_GAP;
    if (aboveY >= TOOLBAR_TOP_SAFE) {
      top = aboveY;
      popoverPlacement = "top";
    } else if (belowY + 48 <= viewH - TOOLBAR_BOTTOM_SAFE) {
      top = belowY;
      popoverPlacement = "bottom";
    } else {
      top = TOOLBAR_TOP_SAFE;
      popoverPlacement = "bottom";
    }
  }

  if (isReadOnly) {
    return (
      <div
        ref={toolbarRef}
        className={`hud-panel hud-context-bar ${isInteracting ? "is-hidden-interacting" : ""}`}
        style={{
          left: clampedLeft,
          top,
          maxWidth: maxToolbarWidth,
        }}
        role="toolbar"
        aria-label={isMulti ? "Selected objects actions (read-only)" : "Selected object actions (read-only)"}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <span className="selection-count-badge">
          {isMulti ? `${selectedObjects.length} selected · Read-only` : "Read-only"}
        </span>
        <span className="toolbar-divider" aria-hidden="true" />
        <div className="style-group is-tight" role="group" aria-label="Object actions">
          {object && onAddCommentForObject && (
            <TooltipButton
              label="Add comment"
              placement={popoverPlacement}
              className="tool-button-sm"
              onClick={() => onAddCommentForObject(object)}
            >
              <CommentIcon />
            </TooltipButton>
          )}
          <TooltipButton
            label="Copy"
            shortcut={["Ctrl", "C"]}
            placement={popoverPlacement}
            className="tool-button-sm"
            onClick={onCopy}
          >
            <CopyIcon />
          </TooltipButton>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={toolbarRef}
      className={`hud-panel hud-context-bar ${isInteracting ? "is-hidden-interacting" : ""}`}
      style={{
        left: clampedLeft,
        top,
        maxWidth: maxToolbarWidth,
      }}
      role="toolbar"
      aria-label={isMulti ? "Selected objects actions" : "Selected object properties"}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {isMulti && (
        <>
          <span className="selection-count-badge">{selectedObjects.length} selected</span>
          {onClusterWithAi && stickyCount >= 2 && (
            <TooltipButton
              label="Cluster sticky notes with AI"
              placement={popoverPlacement}
              className="tool-button-sm ai-context-btn"
              onClick={onClusterWithAi}
            >
              <SparklesIcon />
            </TooltipButton>
          )}
          <span className="toolbar-divider" aria-hidden="true" />

          <div className="style-group is-tight" role="group" aria-label="Align objects">
            <TooltipButton
              label="Align left"
              placement={popoverPlacement}
              disabled={allLocked}
              className="tool-button-sm"
              onClick={() => onAlign("left")}
            >
              <AlignLeftIcon />
            </TooltipButton>
            <TooltipButton
              label="Align center horizontally"
              placement={popoverPlacement}
              disabled={allLocked}
              className="tool-button-sm"
              onClick={() => onAlign("center")}
            >
              <AlignCenterHIcon />
            </TooltipButton>
            <TooltipButton
              label="Align right"
              placement={popoverPlacement}
              disabled={allLocked}
              className="tool-button-sm"
              onClick={() => onAlign("right")}
            >
              <AlignRightIcon />
            </TooltipButton>
            <TooltipButton
              label="Align top"
              placement={popoverPlacement}
              disabled={allLocked}
              className="tool-button-sm"
              onClick={() => onAlign("top")}
            >
              <AlignTopIcon />
            </TooltipButton>
            <TooltipButton
              label="Align middle vertically"
              placement={popoverPlacement}
              disabled={allLocked}
              className="tool-button-sm"
              onClick={() => onAlign("middle")}
            >
              <AlignMiddleVIcon />
            </TooltipButton>
            <TooltipButton
              label="Align bottom"
              placement={popoverPlacement}
              disabled={allLocked}
              className="tool-button-sm"
              onClick={() => onAlign("bottom")}
            >
              <AlignBottomIcon />
            </TooltipButton>
          </div>

          <span className="toolbar-divider" aria-hidden="true" />

          <div className="style-group is-tight" role="group" aria-label="Distribute objects">
            <TooltipButton
              label={
                selectedObjects.length < 3
                  ? "Distribute horizontally (select 3+)"
                  : "Distribute horizontally"
              }
              placement={popoverPlacement}
              disabled={!canDistribute}
              className="tool-button-sm"
              onClick={() => onDistribute("horizontal")}
            >
              <DistributeHIcon />
            </TooltipButton>
            <TooltipButton
              label={
                selectedObjects.length < 3
                  ? "Distribute vertically (select 3+)"
                  : "Distribute vertically"
              }
              placement={popoverPlacement}
              disabled={!canDistribute}
              className="tool-button-sm"
              onClick={() => onDistribute("vertical")}
            >
              <DistributeVIcon />
            </TooltipButton>
          </div>

          <span className="toolbar-divider" aria-hidden="true" />
        </>
      )}

      {object?.type === "sticky_note" && (
        <>
          <ColorPickerPopover
            label="Note color"
            colors={STICKY_NOTE_COLORS}
            activeColor={object.backgroundColor}
            disabled={singleLocked}
            placement={popoverPlacement}
            onSelect={(backgroundColor) => onUpdate(object.id, { backgroundColor })}
          />
          <ColorPickerPopover
            label="Text color"
            colors={TEXT_COLORS}
            activeColor={object.textColor}
            disabled={singleLocked}
            variant="text"
            placement={popoverPlacement}
            onSelect={(textColor) => onUpdate(object.id, { textColor })}
          />
          <span className="toolbar-divider" aria-hidden="true" />
          <TextFormatControls
            fontSize={object.fontSize ?? DEFAULT_STICKY_NOTE_FONT_SIZE}
            fontWeight={object.fontWeight ?? "normal"}
            fontStyle={object.fontStyle ?? "normal"}
            underline={Boolean(object.underline)}
            strikethrough={Boolean(object.strikethrough)}
            align={object.align ?? "left"}
            disabled={singleLocked}
            placement={popoverPlacement}
            onChange={(patch) => onUpdate(object.id, patch)}
          />
          <span className="toolbar-divider" aria-hidden="true" />
          <TooltipButton
            label="Edit text"
            placement={popoverPlacement}
            disabled={singleLocked}
            className="tool-button-sm"
            onClick={() => onStartEdit(object.id)}
          >
            <EditIcon />
          </TooltipButton>
          <span className="toolbar-divider" aria-hidden="true" />
        </>
      )}

      {object?.type === "shape" && (
        <>
          <div className="style-group is-tight" role="group" aria-label="Shape type">
            {SHAPE_KINDS.map((kind) => (
              <TooltipButton
                key={kind.value}
                label={kind.label}
                placement={popoverPlacement}
                disabled={singleLocked}
                className={`tool-button-sm ${object.shapeKind === kind.value ? "is-active" : ""}`}
                aria-pressed={object.shapeKind === kind.value}
                onClick={() => onUpdate(object.id, { shapeKind: kind.value })}
              >
                <ShapeKindGlyph kind={kind.value} />
              </TooltipButton>
            ))}
          </div>
          <span className="toolbar-divider" aria-hidden="true" />
          <ColorPickerPopover
            label="Fill color"
            colors={SHAPE_FILL_COLORS}
            activeColor={object.fillColor}
            disabled={singleLocked}
            variant="fill"
            placement={popoverPlacement}
            onSelect={(fillColor) => onUpdate(object.id, { fillColor })}
          />
          <ColorPickerPopover
            label="Border color"
            colors={SHAPE_STROKE_COLORS}
            activeColor={object.strokeColor}
            disabled={singleLocked}
            variant="stroke"
            placement={popoverPlacement}
            onSelect={(strokeColor) => onUpdate(object.id, { strokeColor })}
          />
          <div className="style-group is-tight" role="group" aria-label="Stroke width">
            {CONNECTOR_STROKE_WIDTHS.map((width) => (
              <button
                key={width}
                type="button"
                disabled={singleLocked}
                className={`ctx-chip-btn ${object.strokeWidth === width ? "is-active" : ""}`}
                title={`Stroke width ${width}px`}
                onClick={() => onUpdate(object.id, { strokeWidth: width })}
              >
                {width}
              </button>
            ))}
          </div>
          <span className="toolbar-divider" aria-hidden="true" />
          <div ref={textPopoverRef} className="ctx-menu-wrap">
            <button
              type="button"
              disabled={singleLocked}
              className={`ctx-chip-btn ${showTextControls ? "is-active" : ""}`}
              aria-haspopup="dialog"
              aria-expanded={showTextControls}
              title="Text formatting"
              onClick={() =>
                setTextControlsForId((cur) => (cur === object.id ? null : object.id))
              }
            >
              Aa
            </button>
            {showTextControls && (
              <div
                className={`shape-text-popover placement-${popoverPlacement}`}
                role="dialog"
                aria-label="Shape text formatting"
                onPointerDown={(event) => event.stopPropagation()}
              >
                <ColorPickerPopover
                  label="Text color"
                  colors={TEXT_COLORS}
                  activeColor={object.textColor ?? "#0f172a"}
                  disabled={singleLocked}
                  variant="text"
                  placement={popoverPlacement}
                  onSelect={(textColor) => onUpdate(object.id, { textColor })}
                />
                <span className="toolbar-divider" aria-hidden="true" />
                <TextFormatControls
                  fontSize={object.fontSize ?? DEFAULT_SHAPE_FONT_SIZE}
                  fontWeight={object.fontWeight ?? "bold"}
                  fontStyle={object.fontStyle ?? "normal"}
                  underline={Boolean(object.underline)}
                  strikethrough={Boolean(object.strikethrough)}
                  align={object.align ?? "center"}
                  disabled={singleLocked}
                  placement={popoverPlacement}
                  onChange={(patch) => onUpdate(object.id, patch)}
                />
              </div>
            )}
          </div>
          <TooltipButton
            label="Edit label"
            placement={popoverPlacement}
            disabled={singleLocked}
            className="tool-button-sm"
            onClick={() => onStartEdit(object.id)}
          >
            <EditIcon />
          </TooltipButton>
          <span className="toolbar-divider" aria-hidden="true" />
        </>
      )}

      {object?.type === "text" && (
        <>
          <ColorPickerPopover
            label="Text color"
            colors={TEXT_COLORS}
            activeColor={object.color}
            disabled={singleLocked}
            variant="text"
            placement={popoverPlacement}
            onSelect={(color) => onUpdate(object.id, { color })}
          />
          <span className="toolbar-divider" aria-hidden="true" />
          <TextFormatControls
            fontSize={object.fontSize}
            fontWeight={object.fontWeight ?? "bold"}
            fontStyle={object.fontStyle ?? "normal"}
            underline={Boolean(object.underline)}
            strikethrough={Boolean(object.strikethrough)}
            align={object.align}
            disabled={singleLocked}
            placement={popoverPlacement}
            onChange={(patch) => onUpdate(object.id, patch)}
          />
          <span className="toolbar-divider" aria-hidden="true" />
        </>
      )}

      {object?.type === "frame" && (
        <>
          <input
            type="text"
            name="frame-title"
            disabled={singleLocked}
            className="style-title-input"
            aria-label="Frame title"
            value={object.title}
            onChange={(event) => onUpdate(object.id, { title: event.target.value })}
            onKeyDown={(event) => event.stopPropagation()}
          />
          <span className="toolbar-divider" aria-hidden="true" />
          <ColorPickerPopover
            label="Frame fill"
            colors={FRAME_BACKGROUND_COLORS}
            activeColor={object.backgroundColor}
            disabled={singleLocked}
            variant="fill"
            placement={popoverPlacement}
            onSelect={(backgroundColor) => onUpdate(object.id, { backgroundColor })}
          />
          <ColorPickerPopover
            label="Frame border"
            colors={FRAME_BORDER_COLORS}
            activeColor={object.borderColor}
            disabled={singleLocked}
            variant="stroke"
            placement={popoverPlacement}
            onSelect={(borderColor) => onUpdate(object.id, { borderColor })}
          />
          <span className="toolbar-divider" aria-hidden="true" />
        </>
      )}

      {object?.type === "connector" && (
        <>
          <ColorPickerPopover
            label="Line color"
            colors={SHAPE_STROKE_COLORS}
            activeColor={object.strokeColor}
            disabled={singleLocked}
            variant="stroke"
            placement={popoverPlacement}
            onSelect={(strokeColor) => onUpdate(object.id, { strokeColor })}
          />
          <div className="style-group is-tight" role="group" aria-label="Line thickness">
            {CONNECTOR_STROKE_WIDTHS.map((width) => (
              <button
                key={width}
                type="button"
                disabled={singleLocked}
                className={`ctx-chip-btn ${object.strokeWidth === width ? "is-active" : ""}`}
                title={`Line width ${width}px`}
                onClick={() => onUpdate(object.id, { strokeWidth: width })}
              >
                {width}
              </button>
            ))}
          </div>
          <span className="toolbar-divider" aria-hidden="true" />
          <div className="style-group is-tight" role="group" aria-label="Line style">
            {LINE_OPTIONS.map((option) => (
              <TooltipButton
                key={option.value}
                label={option.label}
                placement={popoverPlacement}
                disabled={singleLocked}
                className={`tool-button-sm ${object.lineStyle === option.value ? "is-active" : ""}`}
                aria-pressed={object.lineStyle === option.value}
                onClick={() => onUpdate(object.id, { lineStyle: option.value })}
              >
                {option.value === "solid" ? <LineSolidIcon /> : <LineDashedIcon />}
              </TooltipButton>
            ))}
          </div>
          <span className="toolbar-divider" aria-hidden="true" />
          <div className="style-group is-tight" role="group" aria-label="Connector routing">
            {ROUTE_OPTIONS.map((option) => {
              const active = (object.routeType ?? "straight") === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  disabled={singleLocked}
                  className={`ctx-chip-btn ${active ? "is-active" : ""}`}
                  aria-pressed={active}
                  title={`${option.label} connector`}
                  onClick={() => onUpdate(object.id, { routeType: option.value })}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
          <span className="toolbar-divider" aria-hidden="true" />
          <ArrowStylePopover
            label="Start arrow"
            direction="start"
            value={object.startArrow}
            disabled={singleLocked}
            placement={popoverPlacement}
            onSelect={(startArrow) => onUpdate(object.id, { startArrow })}
          />
          <ArrowStylePopover
            label="End arrow"
            direction="end"
            value={object.endArrow}
            disabled={singleLocked}
            placement={popoverPlacement}
            onSelect={(endArrow) => onUpdate(object.id, { endArrow })}
          />
          <span className="toolbar-divider" aria-hidden="true" />
        </>
      )}

      {object && isRotatableObject(object) && (
        <>
          <RotationPopover
            value={getObjectRotationDegrees(object)}
            disabled={singleLocked}
            placement={popoverPlacement}
            onChange={(rotation) => onUpdate(object.id, { rotation })}
          />
          <span className="toolbar-divider" aria-hidden="true" />
        </>
      )}

      <div className="style-group is-tight" role="group" aria-label="Object actions">
        {object && onAddCommentForObject && (
          <TooltipButton
            label="Add comment"
            placement={popoverPlacement}
            className="tool-button-sm"
            onClick={() => onAddCommentForObject(object)}
          >
            <CommentIcon />
          </TooltipButton>
        )}
        <ArrangeMenuButton
          disabled={allLocked}
          placement={popoverPlacement}
          onBringToFront={onBringToFront}
          onBringForward={onBringForward}
          onSendBackward={onSendBackward}
          onSendToBack={onSendToBack}
        />
        <TooltipButton
          label="Copy"
          shortcut={["Ctrl", "C"]}
          placement={popoverPlacement}
          className="tool-button-sm"
          onClick={onCopy}
        >
          <CopyIcon />
        </TooltipButton>
        <TooltipButton
          label="Duplicate"
          shortcut={["Ctrl", "D"]}
          placement={popoverPlacement}
          className="tool-button-sm"
          onClick={onDuplicate}
        >
          <DuplicateIcon />
        </TooltipButton>
        <TooltipButton
          label={allLocked ? "Unlock" : "Lock"}
          placement={popoverPlacement}
          className={`tool-button-sm ${allLocked ? "is-active" : ""}`}
          aria-pressed={allLocked}
          onClick={onToggleLock}
        >
          {allLocked ? <UnlockIcon /> : <LockIcon />}
        </TooltipButton>
        <TooltipButton
          label="Delete"
          shortcut={["Del"]}
          placement={popoverPlacement}
          disabled={allLocked}
          className="tool-button-sm style-delete-button"
          onClick={onDelete}
        >
          <TrashIcon />
        </TooltipButton>
      </div>
    </div>
  );
}

export const ObjectToolbar = memo(ObjectToolbarComponent);
