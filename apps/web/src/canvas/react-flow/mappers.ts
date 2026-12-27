import { getFrameChildObjects } from "@mirro/canvas-engine";
import type {
  BoardObject,
  ConnectorArrowStyle,
  ConnectorObject,
  FrameObject,
  ShapeObject,
  StickyNoteObject,
  TextObject,
} from "@mirro/canvas-engine";
import { MarkerType } from "@xyflow/react";
import type { Edge, EdgeMarkerType, Node } from "@xyflow/react";

export interface FrameNodeData extends Record<string, unknown> {
  object: FrameObject;
  childCount: number;
}

export interface StickyNoteNodeData extends Record<string, unknown> {
  object: StickyNoteObject;
}

export interface ShapeNodeData extends Record<string, unknown> {
  object: ShapeObject;
}

export interface TextNodeData extends Record<string, unknown> {
  object: TextObject;
}

export interface ConnectorNodeData extends Record<string, unknown> {
  object: ConnectorObject;
  startLocal: { x: number; y: number };
  endLocal: { x: number; y: number };
  width: number;
  height: number;
}

export type MirroNode =
  | Node<FrameNodeData, "frame">
  | Node<StickyNoteNodeData, "sticky_note">
  | Node<ShapeNodeData, "shape">
  | Node<TextNodeData, "text">
  | Node<ConnectorNodeData, "connector">;

export interface FlowScene {
  nodes: MirroNode[];
  edges: Edge[];
}

export const CONNECTOR_NODE_PADDING = 14;

function mapArrowToMarker(
  arrowStyle: ConnectorArrowStyle,
  color: string,
): EdgeMarkerType | undefined {
  if (arrowStyle === "none") {
    return undefined;
  }
  return {
    type: arrowStyle === "arrow" ? MarkerType.ArrowClosed : MarkerType.Arrow,
    color,
    width: 16,
    height: 16,
  };
}

/**
 * Pure mapper converting serializable @mirro/canvas-engine board objects into
 * React Flow nodes and edges using each object's stored data and zIndex.
 *
 * Connectors with valid sourceId and targetId referencing existing non-connector
 * objects become native React Flow edges; free-floating connectors fall back to
 * lightweight SVG connector nodes so arbitrary whiteboard arrows remain accurate.
 */
export function mapBoardObjectsToFlow(objects: readonly BoardObject[]): FlowScene {
  const nodeIds = new Set<string>();
  for (const object of objects) {
    if (object.type !== "connector") {
      nodeIds.add(object.id);
    }
  }

  const nodes: MirroNode[] = [];
  const edges: Edge[] = [];

  for (const object of objects) {
    switch (object.type) {
      case "frame":
        nodes.push({
          id: object.id,
          type: "frame",
          position: { x: object.x, y: object.y },
          width: object.width,
          height: object.height,
          zIndex: object.zIndex,
          draggable: false,
          selectable: false,
          connectable: false,
          data: {
            object,
            childCount: getFrameChildObjects(object.id, objects).length,
          },
        });
        break;

      case "sticky_note":
        nodes.push({
          id: object.id,
          type: "sticky_note",
          position: { x: object.x, y: object.y },
          width: object.width,
          height: object.height,
          zIndex: object.zIndex,
          draggable: false,
          selectable: false,
          connectable: false,
          data: { object },
        });
        break;

      case "shape":
        nodes.push({
          id: object.id,
          type: "shape",
          position: { x: object.x, y: object.y },
          width: object.width,
          height: object.height,
          zIndex: object.zIndex,
          draggable: false,
          selectable: false,
          connectable: false,
          data: { object },
        });
        break;

      case "text":
        nodes.push({
          id: object.id,
          type: "text",
          position: { x: object.x, y: object.y },
          width: object.width,
          height: object.height,
          zIndex: object.zIndex,
          draggable: false,
          selectable: false,
          connectable: false,
          data: { object },
        });
        break;

      case "connector": {
        const hasValidAnchors =
          object.sourceId !== undefined &&
          object.targetId !== undefined &&
          nodeIds.has(object.sourceId) &&
          nodeIds.has(object.targetId);

        if (hasValidAnchors && object.sourceId && object.targetId) {
          const markerStart = mapArrowToMarker(object.startArrow, object.strokeColor);
          const markerEnd = mapArrowToMarker(object.endArrow, object.strokeColor);
          edges.push({
            id: object.id,
            source: object.sourceId,
            target: object.targetId,
            sourceHandle: "right",
            targetHandle: "left",
            type: "straight",
            zIndex: object.zIndex,
            focusable: false,
            selectable: false,
            interactionWidth: 16,
            style: {
              stroke: object.strokeColor,
              strokeWidth: object.strokeWidth,
              ...(object.lineStyle === "dashed" ? { strokeDasharray: "6 6" } : {}),
            },
            ...(markerStart ? { markerStart } : {}),
            ...(markerEnd ? { markerEnd } : {}),
          });
        } else {
          const minX = Math.min(object.start.x, object.end.x) - CONNECTOR_NODE_PADDING;
          const minY = Math.min(object.start.y, object.end.y) - CONNECTOR_NODE_PADDING;
          const maxX = Math.max(object.start.x, object.end.x) + CONNECTOR_NODE_PADDING;
          const maxY = Math.max(object.start.y, object.end.y) + CONNECTOR_NODE_PADDING;
          const width = Math.max(1, maxX - minX);
          const height = Math.max(1, maxY - minY);

          nodes.push({
            id: object.id,
            type: "connector",
            position: { x: minX, y: minY },
            width,
            height,
            zIndex: object.zIndex,
            draggable: false,
            selectable: false,
            connectable: false,
            data: {
              object,
              startLocal: { x: object.start.x - minX, y: object.start.y - minY },
              endLocal: { x: object.end.x - minX, y: object.end.y - minY },
              width,
              height,
            },
          });
        }
        break;
      }
    }
  }

  return { nodes, edges };
}
