import { Handle, Position } from "@xyflow/react";
import type { Node, NodeProps } from "@xyflow/react";
import { memo, useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { useBoardInteraction } from "../BoardInteractionContext.js";
import type { FrameNodeData } from "../mappers.js";

function FrameTitleEditor({
  initialTitle,
  onCommit,
  onCancel,
}: {
  initialTitle: string;
  onCommit: (nextTitle: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initialTitle);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const id = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(id);
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.key === "Escape") {
      onCancel();
    } else if (event.key === "Enter") {
      event.preventDefault();
      onCommit(draft);
    }
  };

  return (
    <input
      ref={inputRef}
      type="text"
      className="board-frame-title-input nodrag nopan"
      aria-label="Edit frame title"
      value={draft}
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

function FrameNodeComponent({ data }: NodeProps<Node<FrameNodeData, "frame">>) {
  const { object, childCount } = data;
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

  return (
    <div
      className={`board-frame ${isSelected ? "is-selected" : ""} ${isSelectMode ? "is-interactive" : ""} ${isLocked ? "is-locked" : ""} ${isDragging ? "is-dragging" : ""}`}
      style={{
        width: object.width,
        height: object.height,
        backgroundColor: object.backgroundColor === "transparent" ? "rgba(255, 255, 255, 0)" : object.backgroundColor,
        borderColor: object.borderColor,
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
    >
      <div
        className="board-frame-header"
        onDoubleClick={(event) => {
          if (!isSelectMode || isLocked) return;
          event.stopPropagation();
          onStartEdit(object.id);
        }}
      >
        {isEditing ? (
          <FrameTitleEditor
            initialTitle={object.title}
            onCommit={(nextTitle) => {
              const trimmed = nextTitle.trim() || "Frame";
              if (trimmed !== object.title) {
                onCommitObject(object.id, { title: trimmed });
              }
              onFinishEdit();
            }}
            onCancel={onFinishEdit}
          />
        ) : (
          <span className="board-frame-title">{object.title}</span>
        )}
        {childCount > 0 && (
          <span className="board-frame-count" aria-label={`${childCount} items in frame`}>
            {childCount}
          </span>
        )}
      </div>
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

export const FrameNode = memo(FrameNodeComponent);
