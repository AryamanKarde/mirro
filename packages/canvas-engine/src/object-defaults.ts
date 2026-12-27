import type { Point, Size } from "./geometry.js";
import type {
  BoardObjectType,
  ConnectorArrowStyle,
  ConnectorLineStyle,
  ConnectorRouteType,
  ShapeKind,
  TextAlign,
} from "./types.js";

/**
 * Base z-index bands ensure frames render behind content and connectors stay
 * behind foreground objects while every object still stores an explicit zIndex.
 */
export const OBJECT_LAYER_BASE: Readonly<Record<BoardObjectType, number>> = {
  frame: -1000,
  connector: -100,
  sticky_note: 0,
  shape: 0,
  text: 100,
};

export const MIN_DRAG_CREATE_SIZE = 24;
export const MIN_CONNECTOR_LENGTH = 8;

export const MIN_OBJECT_DIMENSIONS: Readonly<Record<BoardObjectType, Size>> = {
  sticky_note: { width: 80, height: 60 },
  shape: { width: 40, height: 40 },
  text: { width: 48, height: 24 },
  frame: { width: 120, height: 80 },
  connector: { width: MIN_CONNECTOR_LENGTH, height: MIN_CONNECTOR_LENGTH },
};

export const DUPLICATE_OFFSET: Readonly<Point> = { x: 24, y: 24 };
export const NUDGE_STEP = 1;
export const NUDGE_STEP_LARGE = 10;
export const DRAG_THRESHOLD_PX = 3;
export const SNAP_THRESHOLD_PX = 6;
export const CONNECTOR_SNAP_THRESHOLD_PX = 18;
export const CONNECTOR_CARDINAL_SNAP_PX = 12;
export const CONNECTOR_ROUTE_CLEARANCE = 24;
export const CONNECTOR_CORNER_RADIUS = 8;
export const ROUNDED_RECT_CORNER_RADIUS = 12;
export const MIN_FONT_SIZE = 10;
export const MAX_FONT_SIZE = 72;
export const DEFAULT_STICKY_NOTE_FONT_SIZE = 14;
export const DEFAULT_SHAPE_FONT_SIZE = 13;
export const FONT_SIZE_PRESETS: readonly number[] = [
  10, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48, 64,
];
export const CONNECTOR_STROKE_WIDTHS: readonly number[] = [1.5, 2, 3, 4];

export const DEFAULT_STICKY_NOTE: Readonly<{
  width: number;
  height: number;
  text: string;
  backgroundColor: string;
  textColor: string;
  rotation: number;
}> = {
  width: 200,
  height: 160,
  text: "",
  backgroundColor: "#fef08a",
  textColor: "#1e293b",
  rotation: 0,
};

export const DEFAULT_SHAPE_DIMENSIONS: Readonly<Record<ShapeKind, Size>> = {
  rectangle: { width: 160, height: 100 },
  rounded_rectangle: { width: 160, height: 100 },
  ellipse: { width: 140, height: 100 },
  diamond: { width: 140, height: 120 },
};

export interface ShapeDefaultStyle {
  readonly fillColor: string;
  readonly strokeColor: string;
  readonly strokeWidth: number;
  readonly textColor: string;
}

export const DEFAULT_SHAPE_STYLES: Readonly<Record<ShapeKind, ShapeDefaultStyle>> = {
  rectangle: {
    fillColor: "#eef2ff",
    strokeColor: "#6366f1",
    strokeWidth: 2,
    textColor: "#1e293b",
  },
  rounded_rectangle: {
    fillColor: "#eef2ff",
    strokeColor: "#6366f1",
    strokeWidth: 2,
    textColor: "#312e81",
  },
  ellipse: {
    fillColor: "#f0fdf4",
    strokeColor: "#16a34a",
    strokeWidth: 2,
    textColor: "#14532d",
  },
  diamond: {
    fillColor: "#ecfeff",
    strokeColor: "#0891b2",
    strokeWidth: 2,
    textColor: "#164e63",
  },
};

export const DEFAULT_TEXT: Readonly<{
  width: number;
  height: number;
  text: string;
  fontSize: number;
  color: string;
  align: TextAlign;
}> = {
  width: 220,
  height: 40,
  text: "",
  fontSize: 18,
  color: "#0f172a",
  align: "left",
};

export const DEFAULT_CONNECTOR: Readonly<{
  length: number;
  strokeColor: string;
  strokeWidth: number;
  lineStyle: ConnectorLineStyle;
  startArrow: ConnectorArrowStyle;
  endArrow: ConnectorArrowStyle;
  routeType: ConnectorRouteType;
}> = {
  length: 160,
  strokeColor: "#475569",
  strokeWidth: 2,
  lineStyle: "solid",
  startArrow: "none",
  endArrow: "arrow",
  routeType: "straight",
};

export const DEFAULT_FRAME: Readonly<{
  width: number;
  height: number;
  title: string;
  backgroundColor: string;
  borderColor: string;
}> = {
  width: 480,
  height: 320,
  title: "Frame",
  backgroundColor: "rgba(255, 255, 255, 0.72)",
  borderColor: "#cbd5e1",
};

export const STICKY_NOTE_COLORS: readonly string[] = [
  "#fef08a",
  "#bfdbfe",
  "#bbf7d0",
  "#fecdd3",
  "#fed7aa",
  "#e9d5ff",
];

export const SHAPE_FILL_COLORS: readonly string[] = [
  "transparent",
  "#ffffff",
  "#eef2ff",
  "#e0f2fe",
  "#f0fdf4",
  "#ecfeff",
  "#fef9c3",
  "#ffedd5",
  "#fee2e2",
  "#f3e8ff",
  "#f1f5f9",
];

export const SHAPE_STROKE_COLORS: readonly string[] = [
  "#0f172a",
  "#475569",
  "#94a3b8",
  "#3b5bfd",
  "#6366f1",
  "#0891b2",
  "#16a34a",
  "#d97706",
  "#ea580c",
  "#dc2626",
  "#7c3aed",
];

export const TEXT_COLORS: readonly string[] = [
  "#0f172a",
  "#334155",
  "#64748b",
  "#3b5bfd",
  "#0891b2",
  "#16a34a",
  "#d97706",
  "#dc2626",
  "#7c3aed",
  "#ffffff",
];

export const FRAME_BORDER_COLORS: readonly string[] = [
  "#cbd5e1",
  "#94a3b8",
  "#475569",
  "#3b5bfd",
  "#6366f1",
  "#0891b2",
  "#16a34a",
  "#d97706",
  "#dc2626",
];

export const FRAME_BACKGROUND_COLORS: readonly string[] = [
  "transparent",
  "rgba(255, 255, 255, 0.72)",
  "rgba(241, 245, 249, 0.72)",
  "rgba(238, 242, 255, 0.58)",
  "rgba(224, 242, 254, 0.58)",
  "rgba(240, 253, 244, 0.58)",
  "rgba(236, 254, 255, 0.58)",
  "rgba(254, 249, 195, 0.52)",
  "rgba(254, 226, 226, 0.48)",
];
