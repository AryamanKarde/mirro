import type { ConnectorArrowStyle } from "@mirro/canvas-engine";
import type { Node, NodeProps } from "@xyflow/react";
import { memo } from "react";
import { useBoardInteraction } from "../BoardInteractionContext.js";
import type { ConnectorNodeData } from "../mappers.js";

function ArrowMarkerDef({
  id,
  style,
  color,
}: {
  id: string;
  style: ConnectorArrowStyle;
  color: string;
}) {
  if (style === "none") {
    return null;
  }
  return (
    <marker
      id={id}
      viewBox="0 0 10 10"
      refX="8.5"
      refY="5"
      markerWidth="7"
      markerHeight="7"
      orient="auto-start-reverse"
    >
      {style === "arrow" ? (
        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={color} />
      ) : (
        <path
          d="M 1.5 1.5 L 8.5 5 L 1.5 8.5"
          fill="none"
          stroke={color}
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </marker>
  );
}

function ConnectorNodeComponent({ data }: NodeProps<Node<ConnectorNodeData, "connector">>) {
  const { object, pathLocal, width, height, isSourceAttached, isTargetAttached } = data;
  const {
    selectedObjectIds,
    activeDragObjectIds,
    isSelectMode,
    onObjectPointerDown,
    onObjectContextMenu,
  } = useBoardInteraction();
  const isSelected = selectedObjectIds.has(object.id);
  const isDragging = activeDragObjectIds.has(object.id);
  const isLocked = Boolean(object.locked);
  const isFullyAnchored = isSourceAttached && isTargetAttached;
  const startMarkerId = `arrow-start-${object.id}`;
  const endMarkerId = `arrow-end-${object.id}`;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={`board-connector ${isSelected ? "is-selected" : ""} ${isLocked ? "is-locked" : ""}`}
      style={{ pointerEvents: "none" }}
      aria-label="Connector"
    >
      <defs>
        <ArrowMarkerDef id={startMarkerId} style={object.startArrow} color={object.strokeColor} />
        <ArrowMarkerDef id={endMarkerId} style={object.endArrow} color={object.strokeColor} />
      </defs>
      {isSelected && (
        <path
          d={pathLocal}
          fill="none"
          stroke={isLocked ? "rgba(100, 116, 139, 0.28)" : "rgba(59, 91, 253, 0.28)"}
          strokeWidth={object.strokeWidth + 8}
          strokeLinecap="round"
          strokeLinejoin="round"
          pointerEvents="none"
        />
      )}
      <path
        d={pathLocal}
        fill="none"
        stroke={object.strokeColor}
        strokeWidth={object.strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeDasharray={object.lineStyle === "dashed" ? "6 6" : undefined}
        markerStart={object.startArrow !== "none" ? `url(#${startMarkerId})` : undefined}
        markerEnd={object.endArrow !== "none" ? `url(#${endMarkerId})` : undefined}
        pointerEvents="none"
      />
      {isSelectMode && (
        <path
          d={pathLocal}
          fill="none"
          stroke="transparent"
          strokeWidth={16}
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{
            pointerEvents: "stroke",
            cursor: isDragging
              ? "grabbing"
              : isLocked || isFullyAnchored
                ? "pointer"
                : "grab",
          }}
          onPointerDown={(event) => {
            onObjectPointerDown(object.id, event);
          }}
          onMouseDown={(event) => {
            event.stopPropagation();
          }}
          onContextMenu={(event) => {
            onObjectContextMenu(object.id, event);
          }}
        />
      )}
    </svg>
  );
}

export const ConnectorNode = memo(ConnectorNodeComponent);
