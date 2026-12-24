import type { Node, NodeProps } from "@xyflow/react";
import { memo } from "react";
import type { ConnectorNodeData } from "../mappers.js";

function ConnectorNodeComponent({ data }: NodeProps<Node<ConnectorNodeData, "connector">>) {
  const { object, startLocal, endLocal } = data;
  const width = Math.max(1, Math.abs(endLocal.x - startLocal.x) + 24);
  const height = Math.max(1, Math.abs(endLocal.y - startLocal.y) + 24);
  const markerId = `arrow-${object.id}`;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="board-connector"
      aria-hidden="true"
    >
      {object.arrowEnd && (
        <defs>
          <marker
            id={markerId}
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={object.strokeColor} />
          </marker>
        </defs>
      )}
      <line
        x1={startLocal.x}
        y1={startLocal.y}
        x2={endLocal.x}
        y2={endLocal.y}
        stroke={object.strokeColor}
        strokeWidth={object.strokeWidth}
        strokeLinecap="round"
        strokeDasharray="6 6"
        markerEnd={object.arrowEnd ? `url(#${markerId})` : undefined}
      />
    </svg>
  );
}

export const ConnectorNode = memo(ConnectorNodeComponent);
