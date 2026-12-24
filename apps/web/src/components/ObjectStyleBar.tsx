import {
  FRAME_BACKGROUND_COLORS,
  FRAME_BORDER_COLORS,
  SHAPE_FILL_COLORS,
  SHAPE_STROKE_COLORS,
  STICKY_NOTE_COLORS,
  TEXT_COLORS,
} from "@mirro/canvas-engine";
import type {
  BoardObject,
  BoardObjectPatch,
  ConnectorArrowStyle,
  ConnectorLineStyle,
  SelectionLockState,
  TextAlign,
} from "@mirro/canvas-engine";
import {
  BringForwardIcon,
  CopyIcon,
  DuplicateIcon,
  LockIcon,
  SendBackwardIcon,
  TrashIcon,
  UnlockIcon,
} from "./Icons.js";
import { TooltipButton } from "./TooltipButton.js";

export interface ObjectStyleBarProps {
  selectedObjects: readonly BoardObject[];
  lockState: SelectionLockState;
  onUpdate: (id: string, patch: BoardObjectPatch) => void;
  onCopy: () => void;
  onDuplicate: () => void;
  onBringForward: () => void;
  onSendBackward: () => void;
  onToggleLock: () => void;
  onDelete: () => void;
  onStartEdit: (id: string) => void;
}

function ColorSwatchRow({
  label,
  colors,
  activeColor,
  disabled,
  onSelect,
}: {
  label: string;
  colors: readonly string[];
  activeColor: string;
  disabled?: boolean;
  onSelect: (color: string) => void;
}) {
  return (
    <div className="style-group" role="group" aria-label={label}>
      <span className="style-group-label">{label}</span>
      <div className="swatch-row">
        {colors.map((color) => (
          <button
            key={color}
            type="button"
            disabled={disabled}
            className={`color-swatch ${activeColor === color ? "is-active" : ""}`}
            style={{ backgroundColor: color }}
            aria-label={`${label}: ${color}`}
            aria-pressed={activeColor === color}
            onClick={() => onSelect(color)}
          />
        ))}
      </div>
    </div>
  );
}

const ARROW_OPTIONS: readonly { value: ConnectorArrowStyle; label: string }[] = [
  { value: "none", label: "None" },
  { value: "arrow", label: "Arrow" },
  { value: "open_arrow", label: "Open" },
];

const LINE_STYLE_OPTIONS: readonly { value: ConnectorLineStyle; label: string }[] = [
  { value: "solid", label: "Solid" },
  { value: "dashed", label: "Dashed" },
];

const TEXT_ALIGN_OPTIONS: readonly { value: TextAlign; label: string }[] = [
  { value: "left", label: "Left" },
  { value: "center", label: "Center" },
  { value: "right", label: "Right" },
];

/**
 * Contextual floating toolbar for single- and multi-selection object actions
 * (styling, z-ordering, copy, duplicate, lock/unlock, and delete).
 */
export function ObjectStyleBar({
  selectedObjects,
  lockState,
  onUpdate,
  onCopy,
  onDuplicate,
  onBringForward,
  onSendBackward,
  onToggleLock,
  onDelete,
  onStartEdit,
}: ObjectStyleBarProps) {
  if (selectedObjects.length === 0) {
    return null;
  }

  const isMulti = selectedObjects.length > 1;
  const object = isMulti ? null : selectedObjects[0] ?? null;
  const allLocked = lockState === "all";
  const singleLocked = Boolean(object?.locked);

  return (
    <div
      className="hud-panel hud-style-bar"
      role="toolbar"
      aria-label={isMulti ? "Selected objects actions" : "Selected object properties"}
    >
      {isMulti && (
        <>
          <span className="selection-count-badge">{selectedObjects.length} selected</span>
          <span className="toolbar-divider" aria-hidden="true" />
        </>
      )}

      {object?.type === "sticky_note" && (
        <>
          <ColorSwatchRow
            label="Note"
            colors={STICKY_NOTE_COLORS}
            activeColor={object.backgroundColor}
            disabled={singleLocked}
            onSelect={(backgroundColor) => onUpdate(object.id, { backgroundColor })}
          />
          <span className="toolbar-divider" aria-hidden="true" />
          <button
            type="button"
            className="style-chip-button"
            disabled={singleLocked}
            onClick={() => onStartEdit(object.id)}
          >
            Edit text
          </button>
          <span className="toolbar-divider" aria-hidden="true" />
        </>
      )}

      {object?.type === "shape" && (
        <>
          <ColorSwatchRow
            label="Fill"
            colors={SHAPE_FILL_COLORS}
            activeColor={object.fillColor}
            disabled={singleLocked}
            onSelect={(fillColor) => onUpdate(object.id, { fillColor })}
          />
          <span className="toolbar-divider" aria-hidden="true" />
          <ColorSwatchRow
            label="Border"
            colors={SHAPE_STROKE_COLORS}
            activeColor={object.strokeColor}
            disabled={singleLocked}
            onSelect={(strokeColor) => onUpdate(object.id, { strokeColor })}
          />
          <span className="toolbar-divider" aria-hidden="true" />
          <div className="style-group" role="group" aria-label="Stroke width">
            <span className="style-group-label">Width</span>
            {[1.5, 2, 3, 4].map((width) => (
              <button
                key={width}
                type="button"
                disabled={singleLocked}
                className={`style-chip-button ${object.strokeWidth === width ? "is-active" : ""}`}
                onClick={() => onUpdate(object.id, { strokeWidth: width })}
              >
                {width}
              </button>
            ))}
          </div>
          <span className="toolbar-divider" aria-hidden="true" />
        </>
      )}

      {object?.type === "text" && (
        <>
          <ColorSwatchRow
            label="Color"
            colors={TEXT_COLORS}
            activeColor={object.color}
            disabled={singleLocked}
            onSelect={(color) => onUpdate(object.id, { color })}
          />
          <span className="toolbar-divider" aria-hidden="true" />
          <div className="style-group" role="group" aria-label="Font size">
            <span className="style-group-label">Size</span>
            <button
              type="button"
              disabled={singleLocked}
              className="style-chip-button"
              aria-label="Decrease font size"
              onClick={() =>
                onUpdate(object.id, { fontSize: Math.max(10, object.fontSize - 2) })
              }
            >
              -
            </button>
            <span className="style-value">{object.fontSize}</span>
            <button
              type="button"
              disabled={singleLocked}
              className="style-chip-button"
              aria-label="Increase font size"
              onClick={() =>
                onUpdate(object.id, { fontSize: Math.min(64, object.fontSize + 2) })
              }
            >
              +
            </button>
          </div>
          <span className="toolbar-divider" aria-hidden="true" />
          <div className="style-group" role="group" aria-label="Alignment">
            {TEXT_ALIGN_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                disabled={singleLocked}
                className={`style-chip-button ${object.align === option.value ? "is-active" : ""}`}
                onClick={() => onUpdate(object.id, { align: option.value })}
              >
                {option.label}
              </button>
            ))}
          </div>
          <span className="toolbar-divider" aria-hidden="true" />
        </>
      )}

      {object?.type === "frame" && (
        <>
          <div className="style-group">
            <span className="style-group-label">Title</span>
            <input
              type="text"
              disabled={singleLocked}
              className="style-title-input"
              aria-label="Frame title"
              value={object.title}
              onChange={(event) => onUpdate(object.id, { title: event.target.value })}
            />
          </div>
          <span className="toolbar-divider" aria-hidden="true" />
          <ColorSwatchRow
            label="Border"
            colors={FRAME_BORDER_COLORS}
            activeColor={object.borderColor}
            disabled={singleLocked}
            onSelect={(borderColor) => onUpdate(object.id, { borderColor })}
          />
          <span className="toolbar-divider" aria-hidden="true" />
          <ColorSwatchRow
            label="Fill"
            colors={FRAME_BACKGROUND_COLORS}
            activeColor={object.backgroundColor}
            disabled={singleLocked}
            onSelect={(backgroundColor) => onUpdate(object.id, { backgroundColor })}
          />
          <span className="toolbar-divider" aria-hidden="true" />
        </>
      )}

      {object?.type === "connector" && (
        <>
          <ColorSwatchRow
            label="Color"
            colors={SHAPE_STROKE_COLORS}
            activeColor={object.strokeColor}
            disabled={singleLocked}
            onSelect={(strokeColor) => onUpdate(object.id, { strokeColor })}
          />
          <span className="toolbar-divider" aria-hidden="true" />
          <div className="style-group" role="group" aria-label="Line style">
            {LINE_STYLE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                disabled={singleLocked}
                className={`style-chip-button ${object.lineStyle === option.value ? "is-active" : ""}`}
                onClick={() => onUpdate(object.id, { lineStyle: option.value })}
              >
                {option.label}
              </button>
            ))}
          </div>
          <span className="toolbar-divider" aria-hidden="true" />
          <div className="style-group">
            <label className="style-group-label" htmlFor="connector-start-arrow">
              Start
            </label>
            <select
              id="connector-start-arrow"
              disabled={singleLocked}
              className="style-select"
              value={object.startArrow}
              onChange={(event) =>
                onUpdate(object.id, {
                  startArrow: event.target.value as ConnectorArrowStyle,
                })
              }
            >
              {ARROW_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div className="style-group">
            <label className="style-group-label" htmlFor="connector-end-arrow">
              End
            </label>
            <select
              id="connector-end-arrow"
              disabled={singleLocked}
              className="style-select"
              value={object.endArrow}
              onChange={(event) =>
                onUpdate(object.id, {
                  endArrow: event.target.value as ConnectorArrowStyle,
                })
              }
            >
              {ARROW_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <span className="toolbar-divider" aria-hidden="true" />
        </>
      )}

      <div className="style-group" role="group" aria-label="Arrange and edit actions">
        <TooltipButton
          label="Send backward"
          placement="bottom"
          disabled={allLocked}
          onClick={onSendBackward}
        >
          <SendBackwardIcon />
        </TooltipButton>
        <TooltipButton
          label="Bring forward"
          placement="bottom"
          disabled={allLocked}
          onClick={onBringForward}
        >
          <BringForwardIcon />
        </TooltipButton>
        <TooltipButton
          label="Copy"
          shortcut={["Ctrl", "C"]}
          placement="bottom"
          onClick={onCopy}
        >
          <CopyIcon />
        </TooltipButton>
        <TooltipButton
          label="Duplicate"
          shortcut={["Ctrl", "D"]}
          placement="bottom"
          onClick={onDuplicate}
        >
          <DuplicateIcon />
        </TooltipButton>
        <TooltipButton
          label={allLocked ? "Unlock" : "Lock"}
          placement="bottom"
          className={allLocked ? "is-active" : ""}
          aria-pressed={allLocked}
          onClick={onToggleLock}
        >
          {allLocked ? <UnlockIcon /> : <LockIcon />}
        </TooltipButton>
        <TooltipButton
          label="Delete"
          shortcut={["Del"]}
          placement="bottom"
          disabled={allLocked}
          className="style-delete-button"
          onClick={onDelete}
        >
          <TrashIcon />
        </TooltipButton>
      </div>
    </div>
  );
}
