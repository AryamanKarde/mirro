import type { Node, NodeProps } from "@xyflow/react";
import { memo } from "react";
import type { TextNodeData } from "../mappers.js";

function TextNodeComponent({ data }: NodeProps<Node<TextNodeData, "text">>) {
  const { object } = data;
  return (
    <div
      className="board-text"
      style={{
        width: object.width,
        minHeight: object.height,
        fontSize: object.fontSize,
        color: object.color,
        textAlign: object.align,
      }}
    >
      {object.text}
    </div>
  );
}

export const TextNode = memo(TextNodeComponent);
