import { Handle, Position } from "@xyflow/react";
import type { Node, NodeProps } from "@xyflow/react";
import { memo } from "react";
import type { FrameNodeData } from "../mappers.js";

function FrameNodeComponent({ data }: NodeProps<Node<FrameNodeData, "frame">>) {
  const { object } = data;
  return (
    <div
      className="board-frame"
      style={{
        width: object.width,
        height: object.height,
        backgroundColor: object.backgroundColor,
        borderColor: object.borderColor,
      }}
    >
      <div className="board-frame-title">{object.title}</div>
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
