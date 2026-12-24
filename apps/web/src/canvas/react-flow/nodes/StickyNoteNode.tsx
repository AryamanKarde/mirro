import { Handle, Position } from "@xyflow/react";
import type { Node, NodeProps } from "@xyflow/react";
import { memo } from "react";
import type { StickyNoteNodeData } from "../mappers.js";

function StickyNoteNodeComponent({ data }: NodeProps<Node<StickyNoteNodeData, "sticky_note">>) {
  const { object } = data;
  return (
    <div
      className="board-sticky-note"
      style={{
        width: object.width,
        height: object.height,
        backgroundColor: object.backgroundColor,
        color: object.textColor,
        transform: object.rotation ? `rotate(${object.rotation}deg)` : undefined,
      }}
    >
      <span className="board-sticky-note-text">{object.text}</span>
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
