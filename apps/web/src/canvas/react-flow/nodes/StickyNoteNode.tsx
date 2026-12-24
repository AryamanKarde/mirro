import { Handle, Position } from "@xyflow/react";
import type { Node, NodeProps } from "@xyflow/react";
import { memo, useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { useBoardInteraction } from "../BoardInteractionContext.js";
import type { StickyNoteNodeData } from "../mappers.js";

function StickyNoteEditor({
  initialText,
  textColor,
  onCommit,
  onCancel,
}: {
  initialText: string;
  textColor: string;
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
      className="board-inline-textarea nodrag nopan"
      aria-label="Edit sticky note text"
      value={draft}
      placeholder="Type a note..."
      style={{ color: textColor }}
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

function StickyNoteNodeComponent({ data }: NodeProps<Node<StickyNoteNodeData, "sticky_note">>) {
  const { object } = data;
  const {
    selectedObjectIds,
    activeDragObjectIds,
    editingObjectId,
    isSelectMode,
    onObjectPointerDown,
    onStartEdit,
    onCommitObject,
    onFinishEdit,
  } = useBoardInteraction();

  const isSelected = selectedObjectIds.has(object.id);
  const isDragging = activeDragObjectIds.has(object.id);
  const isEditing = editingObjectId === object.id;
  const isLocked = Boolean(object.locked);

  return (
    <div
      className={`board-sticky-note ${isSelected ? "is-selected" : ""} ${isSelectMode ? "is-interactive" : ""} ${isLocked ? "is-locked" : ""} ${isDragging ? "is-dragging" : ""}`}
      style={{
        width: object.width,
        height: object.height,
        backgroundColor: object.backgroundColor,
        color: object.textColor,
        transform: object.rotation ? `rotate(${object.rotation}deg)` : undefined,
      }}
      onPointerDown={(event) => {
        if (!isSelectMode || isEditing) return;
        onObjectPointerDown(object.id, event);
      }}
      onMouseDown={(event) => {
        if (!isSelectMode || isEditing) return;
        event.stopPropagation();
      }}
      onDragStart={(event) => event.preventDefault()}
      onDoubleClick={(event) => {
        if (!isSelectMode || isLocked) return;
        event.stopPropagation();
        onStartEdit(object.id);
      }}
    >
      {isEditing ? (
        <StickyNoteEditor
          initialText={object.text}
          textColor={object.textColor}
          onCommit={(nextText) => {
            if (nextText !== object.text) {
              onCommitObject(object.id, { text: nextText });
            }
            onFinishEdit();
          }}
          onCancel={onFinishEdit}
        />
      ) : (
        <span className={`board-sticky-note-text ${object.text ? "" : "is-placeholder"}`}>
          {object.text || "Double-click to edit"}
        </span>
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

export const StickyNoteNode = memo(StickyNoteNodeComponent);
