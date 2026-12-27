import type { TextAlign } from "@mirro/canvas-engine";
import { Handle, Position } from "@xyflow/react";
import type { Node, NodeProps } from "@xyflow/react";
import { memo, useEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent } from "react";
import { useBoardInteraction } from "../BoardInteractionContext.js";
import type { ShapeNodeData } from "../mappers.js";

function getTextDecoration(underline?: boolean, strikethrough?: boolean): string | undefined {
  const parts: string[] = [];
  if (underline) parts.push("underline");
  if (strikethrough) parts.push("line-through");
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function ShapeLabelEditor({
  initialText,
  textStyle,
  onCommit,
  onCancel,
}: {
  initialText: string;
  textStyle: CSSProperties;
  onCommit: (nextText: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initialText);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const id = window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.style.height = "auto";
      el.style.height = `${Math.max(20, el.scrollHeight)}px`;
      el.focus();
      const length = el.value.length;
      el.setSelectionRange(length, length);
    });
    return () => window.cancelAnimationFrame(id);
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    event.stopPropagation();
    if (event.key === "Escape") {
      onCancel();
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      onCommit(draft);
    }
  };

  return (
    <div className="board-shape-editor-wrap">
      <textarea
        ref={textareaRef}
        rows={1}
        name="shape-label"
        className="board-shape-editor nodrag nopan"
        aria-label="Edit shape label"
        value={draft}
        placeholder="Add text..."
        style={textStyle}
        onChange={(event) => {
          setDraft(event.target.value);
          event.target.style.height = "auto";
          event.target.style.height = `${Math.max(20, event.target.scrollHeight)}px`;
        }}
        onBlur={() => onCommit(draft)}
        onKeyDown={handleKeyDown}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      />
    </div>
  );
}

function ShapeNodeComponent({ data }: NodeProps<Node<ShapeNodeData, "shape">>) {
  const { object } = data;
  const {
    selectedObjectIds,
    activeDragObjectIds,
    editingObjectId,
    isSelectMode,
    onObjectPointerDown,
    onObjectContextMenu,
    onStartEdit,
    onCommitObject,
    onFinishEdit,
  } = useBoardInteraction();
  const isSelected = selectedObjectIds.has(object.id);
  const isDragging = activeDragObjectIds.has(object.id);
  const isEditing = editingObjectId === object.id;
  const isLocked = Boolean(object.locked);
  const { width, height, shapeKind, fillColor, strokeColor, strokeWidth, text, textColor } = object;
  const inset = Math.max(1, strokeWidth / 2 + 1);
  const svgFill = fillColor === "transparent" ? "none" : fillColor;
  const align: TextAlign = object.align ?? "center";
  const textStyle: CSSProperties = {
    color: textColor ?? "#0f172a",
    fontSize: object.fontSize ?? 13,
    fontWeight: object.fontWeight === "normal" ? 400 : 600,
    fontStyle: object.fontStyle ?? "normal",
    textDecoration: getTextDecoration(object.underline, object.strikethrough),
    textAlign: align,
  };

  return (
    <div
      className={`board-shape ${isSelected ? "is-selected" : ""} ${isSelectMode ? "is-interactive" : ""} ${isLocked ? "is-locked" : ""} ${isDragging ? "is-dragging" : ""}`}
      style={{ width, height }}
      onPointerDown={(event) => {
        if (!isSelectMode || isEditing) return;
        onObjectPointerDown(object.id, event);
      }}
      onMouseDown={(event) => {
        if (!isSelectMode || isEditing) return;
        event.stopPropagation();
      }}
      onContextMenu={(event) => {
        if (isEditing) return;
        onObjectContextMenu(object.id, event);
      }}
      onDragStart={(event) => event.preventDefault()}
      onDoubleClick={(event) => {
        if (!isSelectMode || isLocked) return;
        event.stopPropagation();
        onStartEdit(object.id);
      }}
    >
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className="board-shape-svg"
        aria-hidden="true"
      >
        {shapeKind === "rectangle" && (
          <rect
            x={inset}
            y={inset}
            width={Math.max(1, width - inset * 2)}
            height={Math.max(1, height - inset * 2)}
            fill={svgFill}
            stroke={strokeColor}
            strokeWidth={strokeWidth}
          />
        )}
        {shapeKind === "rounded_rectangle" && (
          <rect
            x={inset}
            y={inset}
            width={Math.max(1, width - inset * 2)}
            height={Math.max(1, height - inset * 2)}
            rx={12}
            ry={12}
            fill={svgFill}
            stroke={strokeColor}
            strokeWidth={strokeWidth}
          />
        )}
        {shapeKind === "ellipse" && (
          <ellipse
            cx={width / 2}
            cy={height / 2}
            rx={Math.max(1, width / 2 - inset)}
            ry={Math.max(1, height / 2 - inset)}
            fill={svgFill}
            stroke={strokeColor}
            strokeWidth={strokeWidth}
          />
        )}
        {shapeKind === "diamond" && (
          <polygon
            points={`${width / 2},${inset} ${width - inset},${height / 2} ${width / 2},${height - inset} ${inset},${height / 2}`}
            fill={svgFill}
            stroke={strokeColor}
            strokeWidth={strokeWidth}
            strokeLinejoin="round"
          />
        )}
      </svg>

      {isEditing ? (
        <ShapeLabelEditor
          initialText={text ?? ""}
          textStyle={textStyle}
          onCommit={(nextText) => {
            if (nextText !== (text ?? "")) {
              onCommitObject(object.id, { text: nextText });
            }
            onFinishEdit();
          }}
          onCancel={onFinishEdit}
        />
      ) : (
        text && (
          <span className="board-shape-label" style={textStyle}>
            {text}
          </span>
        )
      )}

      <Handle
        type="target"
        position={Position.Left}
        id="left"
        className="board-hidden-handle"
        isConnectable={false}
      />
      <Handle
        type="source"
        position={Position.Right}
        id="right"
        className="board-hidden-handle"
        isConnectable={false}
      />
    </div>
  );
}

export const ShapeNode = memo(ShapeNodeComponent);
