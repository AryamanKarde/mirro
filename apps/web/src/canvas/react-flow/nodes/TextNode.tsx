import type { Node, NodeProps } from "@xyflow/react";
import { memo, useEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent } from "react";
import { useBoardInteraction } from "../BoardInteractionContext.js";
import type { TextNodeData } from "../mappers.js";

function getTextDecoration(underline?: boolean, strikethrough?: boolean): string | undefined {
  const parts: string[] = [];
  if (underline) parts.push("underline");
  if (strikethrough) parts.push("line-through");
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function TextEditor({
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
      textareaRef.current?.focus();
      const length = textareaRef.current?.value.length ?? 0;
      textareaRef.current?.setSelectionRange(length, length);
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
    <textarea
      ref={textareaRef}
      className="board-text-editor nodrag nopan"
      aria-label="Edit text object"
      value={draft}
      placeholder="Type text..."
      style={textStyle}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => onCommit(draft)}
      onKeyDown={handleKeyDown}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    />
  );
}

function TextNodeComponent({ data }: NodeProps<Node<TextNodeData, "text">>) {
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
  const textStyle: CSSProperties = {
    fontSize: object.fontSize,
    color: object.color,
    textAlign: object.align,
    fontWeight: object.fontWeight === "normal" ? 400 : 600,
    fontStyle: object.fontStyle ?? "normal",
    textDecoration: getTextDecoration(object.underline, object.strikethrough),
  };

  return (
    <div
      className={`board-text ${isSelected ? "is-selected" : ""} ${isSelectMode ? "is-interactive" : ""} ${isLocked ? "is-locked" : ""} ${isDragging ? "is-dragging" : ""}`}
      style={{
        width: object.width,
        minHeight: object.height,
        ...textStyle,
      }}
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
      {isEditing ? (
        <TextEditor
          initialText={object.text}
          textStyle={textStyle}
          onCommit={(nextText) => {
            if (nextText !== object.text) {
              onCommitObject(object.id, { text: nextText });
            }
            onFinishEdit();
          }}
          onCancel={onFinishEdit}
        />
      ) : object.text ? (
        object.text
      ) : (
        <span className="is-placeholder">Type text...</span>
      )}
    </div>
  );
}

export const TextNode = memo(TextNodeComponent);
