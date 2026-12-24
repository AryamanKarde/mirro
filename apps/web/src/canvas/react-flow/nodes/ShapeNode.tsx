import { Handle, Position } from "@xyflow/react";
import type { Node, NodeProps } from "@xyflow/react";
import { memo } from "react";
import { useBoardInteraction } from "../BoardInteractionContext.js";
import type { ShapeNodeData } from "../mappers.js";

function ShapeNodeComponent({ data }: NodeProps<Node<ShapeNodeData, "shape">>) {
  const { object } = data;
  const { selectedObjectIds, activeDragObjectIds, isSelectMode, onObjectPointerDown } =
    useBoardInteraction();
  const isSelected = selectedObjectIds.has(object.id);
  const isDragging = activeDragObjectIds.has(object.id);
  const isLocked = Boolean(object.locked);
  const { width, height, shapeKind, fillColor, strokeColor, strokeWidth, text, textColor } = object;
  const inset = Math.max(1, strokeWidth / 2 + 1);

  return (
    <div
      className={`board-shape ${isSelected ? "is-selected" : ""} ${isSelectMode ? "is-interactive" : ""} ${isLocked ? "is-locked" : ""} ${isDragging ? "is-dragging" : ""}`}
      style={{ width, height }}
      onPointerDown={(event) => {
        if (!isSelectMode) return;
        onObjectPointerDown(object.id, event);
      }}
      onMouseDown={(event) => {
        if (!isSelectMode) return;
        event.stopPropagation();
      }}
      onDragStart={(event) => event.preventDefault()}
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
            fill={fillColor}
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
            fill={fillColor}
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
            fill={fillColor}
            stroke={strokeColor}
            strokeWidth={strokeWidth}
          />
        )}
        {shapeKind === "diamond" && (
          <polygon
            points={`${width / 2},${inset} ${width - inset},${height / 2} ${width / 2},${height - inset} ${inset},${height / 2}`}
            fill={fillColor}
            stroke={strokeColor}
            strokeWidth={strokeWidth}
            strokeLinejoin="round"
          />
        )}
      </svg>

      {text && (
        <span className="board-shape-label" style={{ color: textColor ?? "#0f172a" }}>
          {text}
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

export const ShapeNode = memo(ShapeNodeComponent);
