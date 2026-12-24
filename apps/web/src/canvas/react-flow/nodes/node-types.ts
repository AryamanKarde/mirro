import type { NodeTypes } from "@xyflow/react";
import { ConnectorNode } from "./ConnectorNode.js";
import { FrameNode } from "./FrameNode.js";
import { ShapeNode } from "./ShapeNode.js";
import { StickyNoteNode } from "./StickyNoteNode.js";
import { TextNode } from "./TextNode.js";

/**
 * Top-level stable nodeTypes map required by React Flow so custom nodes never
 * remount across renders.
 */
export const MIRRO_NODE_TYPES: NodeTypes = {
  frame: FrameNode,
  sticky_note: StickyNoteNode,
  shape: ShapeNode,
  text: TextNode,
  connector: ConnectorNode,
};
