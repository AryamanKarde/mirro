import type { ConnectorArrowStyle } from "@mirro/canvas-engine";
import type { Node, NodeProps } from "@xyflow/react";
import { memo, useEffect, useRef, useState } from "react";
import { useBoardInteraction, useBoardNodeFlags } from "../BoardInteractionContext.js";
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
  const { object, pathLocal, startLocal, endLocal, width, height, isSourceAttached, isTargetAttached } = data;
  const {
    isReadOnly,
    isSelectMode,
    onObjectPointerDown,
    onObjectContextMenu,
    onStartEdit,
    onFinishEdit,
    onCommitObject,
  } = useBoardInteraction();
  const { isSelected, isDragging, isEditing } = useBoardNodeFlags(object.id);
  const isLocked = Boolean(object.locked);
  const isFullyAnchored = isSourceAttached && isTargetAttached;
  const startMarkerId = `arrow-start-${object.id}`;
  const endMarkerId = `arrow-end-${object.id}`;
  const midX = (startLocal.x + endLocal.x) / 2;
  const midY = (startLocal.y + endLocal.y) / 2;

  const [draftLabel, setDraftLabel] = useState(object.label ?? "");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isEditing) {
      setDraftLabel(object.label ?? "");
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [isEditing, object.label]);

  const commitLabel = () => {
    const trimmed = draftLabel.trim();
    const nextLabel = trimmed.length > 0 ? trimmed : undefined;
    if (nextLabel !== object.label) {
      onCommitObject(object.id, { label: nextLabel });
    }
    onFinishEdit();
  };

  return (
    <div style={{ position: "relative", width, height, pointerEvents: "none" }}>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className={`board-connector ${isSelected ? "is-selected" : ""} ${isLocked ? "is-locked" : ""}`}
        style={{ pointerEvents: "none", display: "block" }}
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
          onDoubleClick={(event) => {
            if (!isReadOnly && !isLocked) {
              event.stopPropagation();
              onStartEdit(object.id);
            }
          }}
        />
      )}
      </svg>
      {isEditing ? (
        <input
          ref={inputRef}
          type="text"
          value={draftLabel}
          placeholder="Label..."
          aria-label="Connector label"
          onChange={(event) => setDraftLabel(event.target.value)}
          onBlur={commitLabel}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") {
              event.preventDefault();
              commitLabel();
            } else if (event.key === "Escape") {
              event.preventDefault();
              onFinishEdit();
            }
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
          style={{
            position: "absolute",
            left: midX,
            top: midY,
            transform: "translate(-50%, -50%)",
            pointerEvents: "auto",
            minWidth: 72,
            maxWidth: 200,
            padding: "2px 8px",
            fontSize: 12,
            fontWeight: 500,
            textAlign: "center",
            color: "#1e293b",
            background: "#ffffff",
            border: "1.5px solid #3b5bfd",
            borderRadius: 6,
            boxShadow: "0 2px 6px rgba(15, 23, 42, 0.12)",
            outline: "none",
          }}
        />
      ) : object.label ? (
        <div
          onPointerDown={(event) => {
            if (isSelectMode) {
              onObjectPointerDown(object.id, event);
            }
          }}
          onMouseDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => {
            if (!isReadOnly && !isLocked) {
              event.stopPropagation();
              onStartEdit(object.id);
            }
          }}
          style={{
            position: "absolute",
            left: midX,
            top: midY,
            transform: "translate(-50%, -50%)",
            pointerEvents: isSelectMode ? "auto" : "none",
            maxWidth: 200,
            padding: "2px 8px",
            fontSize: 12,
            fontWeight: 500,
            lineHeight: 1.35,
            color: "#1e293b",
            background: "#ffffff",
            border: isSelected ? "1.5px solid #3b5bfd" : "1px solid #cbd5e1",
            borderRadius: 6,
            boxShadow: "0 1px 3px rgba(15, 23, 42, 0.08)",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            userSelect: "none",
            cursor: isSelectMode && !isReadOnly && !isLocked ? "pointer" : "default",
          }}
        >
          {object.label}
        </div>
      ) : null}
    </div>
  );
}

export const ConnectorNode = memo(ConnectorNodeComponent);
