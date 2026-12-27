import type { ConnectorArrowStyle, TextAlign } from "@mirro/shared";
import { buildObjectsByIdMap, getObjectRectOrUndefined, resolveConnectorEndpoints } from "./connector-geometry.js";
import { routeConnector } from "./connector-routing.js";
import { getRectBounds } from "./geometry.js";
import type { Rect } from "./geometry.js";
import {
  getBoardObjectBounds,
  type BoardObject,
  type ConnectorObject,
  type FrameObject,
  type ShapeObject,
  type StickyNoteObject,
  type TextObject,
} from "./types.js";

export interface ExportSvgOptions {
  readonly scope?: "board" | "selection";
  readonly selectedIds?: readonly string[];
  readonly bounds?: Rect;
  readonly padding?: number;
  readonly backgroundColor?: string | null;
  readonly title?: string;
}

export interface ExportSvgResult {
  readonly svg: string;
  readonly width: number;
  readonly height: number;
  readonly objectCount: number;
  readonly bounds: Rect;
}

const DEFAULT_PADDING = 40;
const FONT_FAMILY = "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function sanitizeColor(color: string | undefined, fallback: string): string {
  if (!color) {
    return fallback;
  }
  const trimmed = color.trim();
  if (trimmed === "transparent" || trimmed === "none") {
    return "none";
  }
  // Allow hex, rgb/rgba, hsl/hsla, and simple ASCII color keywords only.
  if (
    /^#[0-9a-fA-F]{3,8}$/.test(trimmed) ||
    /^(rgb|rgba|hsl|hsla)\(\s*[\d.,\s/%+-]+\)$/.test(trimmed) ||
    /^[a-zA-Z]{3,20}$/.test(trimmed)
  ) {
    return trimmed;
  }
  return fallback;
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

function wrapTextLines(text: string, maxWidth: number, fontSize: number): string[] {
  const approxCharWidth = Math.max(4, fontSize * 0.54);
  const maxChars = Math.max(4, Math.floor(maxWidth / approxCharWidth));
  const rawLines = text.replace(/\r\n/g, "\n").split("\n");
  const lines: string[] = [];

  for (const rawLine of rawLines) {
    if (!rawLine.trim()) {
      lines.push("");
      continue;
    }
    const words = rawLine.split(/\s+/);
    let current = "";
    for (const word of words) {
      if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= maxChars) {
        current = `${current} ${word}`;
      } else {
        lines.push(current);
        current = word;
      }
      while (current.length > maxChars && maxChars > 4) {
        lines.push(current.slice(0, maxChars));
        current = current.slice(maxChars);
      }
    }
    if (current) {
      lines.push(current);
    }
  }
  return lines;
}

function buildTextDecoration(underline?: boolean, strikethrough?: boolean): string {
  const parts: string[] = [];
  if (underline) parts.push("underline");
  if (strikethrough) parts.push("line-through");
  return parts.length > 0 ? ` text-decoration="${parts.join(" ")}"` : "";
}

function renderMultilineText(params: {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  color: string;
  fontWeight: number;
  fontStyle: "normal" | "italic";
  underline?: boolean;
  strikethrough?: boolean;
  align: TextAlign;
  verticalAlign: "top" | "middle";
  clipId?: string;
}): string {
  if (!params.text) {
    return "";
  }
  const lines = wrapTextLines(params.text, params.width, params.fontSize);
  const lineHeight = params.fontSize * 1.35;
  const totalHeight = lines.length * lineHeight;

  let anchorX = params.x;
  let textAnchor: "start" | "middle" | "end" = "start";
  if (params.align === "center") {
    anchorX = params.x + params.width / 2;
    textAnchor = "middle";
  } else if (params.align === "right") {
    anchorX = params.x + params.width;
    textAnchor = "end";
  }

  const startY =
    params.verticalAlign === "middle"
      ? params.y + (params.height - totalHeight) / 2 + params.fontSize * 0.9
      : params.y + params.fontSize * 0.95;

  const decoration = buildTextDecoration(params.underline, params.strikethrough);
  const safeColor = sanitizeColor(params.color, "#0f172a");
  const clipAttr = params.clipId ? ` clip-path="url(#${params.clipId})"` : "";

  const tspans = lines
    .map(
      (line, idx) =>
        `<tspan x="${round(anchorX)}" y="${round(startY + idx * lineHeight)}">${escapeXml(line || " ")}</tspan>`,
    )
    .join("");

  return `<text font-family="${FONT_FAMILY}" font-size="${round(params.fontSize)}" font-weight="${params.fontWeight}" font-style="${params.fontStyle}" fill="${safeColor}" text-anchor="${textAnchor}"${decoration}${clipAttr}>${tspans}</text>`;
}

function renderFrame(obj: FrameObject): string {
  const fill = sanitizeColor(obj.backgroundColor, "rgba(255,255,255,0.85)");
  const stroke = sanitizeColor(obj.borderColor, "#cbd5e1");
  const titleY = obj.y - 8;
  return (
    `<g>` +
    `<rect x="${round(obj.x)}" y="${round(obj.y)}" width="${round(obj.width)}" height="${round(obj.height)}" rx="10" ry="10" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>` +
    (obj.title
      ? `<text x="${round(obj.x + 8)}" y="${round(titleY)}" font-family="${FONT_FAMILY}" font-size="13" font-weight="600" fill="#475569">${escapeXml(obj.title)}</text>`
      : "") +
    `</g>`
  );
}

function renderStickyNote(obj: StickyNoteObject, clipDefs: string[], idx: number): string {
  const bg = sanitizeColor(obj.backgroundColor, "#fef08a");
  const pad = 12;
  const cx = obj.x + obj.width / 2;
  const cy = obj.y + obj.height / 2;
  const transform = obj.rotation ? ` transform="rotate(${round(obj.rotation)} ${round(cx)} ${round(cy)})"` : "";
  const clipId = `clip-n-${idx}`;
  clipDefs.push(
    `<clipPath id="${clipId}"><rect x="${round(obj.x + pad)}" y="${round(obj.y + pad)}" width="${round(Math.max(1, obj.width - pad * 2))}" height="${round(Math.max(1, obj.height - pad * 2))}"/></clipPath>`,
  );
  const textEl = renderMultilineText({
    text: obj.text,
    x: obj.x + pad,
    y: obj.y + pad,
    width: Math.max(1, obj.width - pad * 2),
    height: Math.max(1, obj.height - pad * 2),
    fontSize: obj.fontSize ?? 14,
    color: obj.textColor,
    fontWeight: obj.fontWeight === "bold" ? 700 : 500,
    fontStyle: obj.fontStyle ?? "normal",
    underline: obj.underline,
    strikethrough: obj.strikethrough,
    align: obj.align ?? "left",
    verticalAlign: "top",
    clipId,
  });

  return (
    `<g${transform}>` +
    `<rect x="${round(obj.x)}" y="${round(obj.y)}" width="${round(obj.width)}" height="${round(obj.height)}" rx="6" ry="6" fill="${bg}" stroke="rgba(15,23,42,0.08)" stroke-width="1"/>` +
    textEl +
    `</g>`
  );
}

function renderShape(obj: ShapeObject, clipDefs: string[], idx: number): string {
  const fill = sanitizeColor(obj.fillColor, "#eef2ff");
  const stroke = sanitizeColor(obj.strokeColor, "#6366f1");
  const sw = Math.max(0, obj.strokeWidth);
  const inset = Math.max(0.5, sw / 2);
  let shapeEl: string;

  if (obj.shapeKind === "rectangle") {
    shapeEl = `<rect x="${round(obj.x + inset)}" y="${round(obj.y + inset)}" width="${round(Math.max(1, obj.width - inset * 2))}" height="${round(Math.max(1, obj.height - inset * 2))}" fill="${fill}" stroke="${stroke}" stroke-width="${round(sw)}"/>`;
  } else if (obj.shapeKind === "rounded_rectangle") {
    shapeEl = `<rect x="${round(obj.x + inset)}" y="${round(obj.y + inset)}" width="${round(Math.max(1, obj.width - inset * 2))}" height="${round(Math.max(1, obj.height - inset * 2))}" rx="12" ry="12" fill="${fill}" stroke="${stroke}" stroke-width="${round(sw)}"/>`;
  } else if (obj.shapeKind === "ellipse") {
    shapeEl = `<ellipse cx="${round(obj.x + obj.width / 2)}" cy="${round(obj.y + obj.height / 2)}" rx="${round(Math.max(1, obj.width / 2 - inset))}" ry="${round(Math.max(1, obj.height / 2 - inset))}" fill="${fill}" stroke="${stroke}" stroke-width="${round(sw)}"/>`;
  } else {
    const cx = obj.x + obj.width / 2;
    const cy = obj.y + obj.height / 2;
    const points = `${round(cx)},${round(obj.y + inset)} ${round(obj.x + obj.width - inset)},${round(cy)} ${round(cx)},${round(obj.y + obj.height - inset)} ${round(obj.x + inset)},${round(cy)}`;
    shapeEl = `<polygon points="${points}" fill="${fill}" stroke="${stroke}" stroke-width="${round(sw)}" stroke-linejoin="round"/>`;
  }

  let textEl = "";
  if (obj.text) {
    const padX = obj.shapeKind === "diamond" ? obj.width * 0.18 : 10;
    const padY = obj.shapeKind === "diamond" ? obj.height * 0.18 : 8;
    const clipId = `clip-s-${idx}`;
    clipDefs.push(
      `<clipPath id="${clipId}"><rect x="${round(obj.x + padX)}" y="${round(obj.y + padY)}" width="${round(Math.max(1, obj.width - padX * 2))}" height="${round(Math.max(1, obj.height - padY * 2))}"/></clipPath>`,
    );
    textEl = renderMultilineText({
      text: obj.text,
      x: obj.x + padX,
      y: obj.y + padY,
      width: Math.max(1, obj.width - padX * 2),
      height: Math.max(1, obj.height - padY * 2),
      fontSize: obj.fontSize ?? 13,
      color: obj.textColor ?? "#0f172a",
      fontWeight: obj.fontWeight === "normal" ? 400 : 600,
      fontStyle: obj.fontStyle ?? "normal",
      underline: obj.underline,
      strikethrough: obj.strikethrough,
      align: obj.align ?? "center",
      verticalAlign: "middle",
      clipId,
    });
  }

  const cx = obj.x + obj.width / 2;
  const cy = obj.y + obj.height / 2;
  const transform = obj.rotation ? ` transform="rotate(${round(obj.rotation)} ${round(cx)} ${round(cy)})"` : "";

  return `<g${transform}>${shapeEl}${textEl}</g>`;
}

function renderTextObject(obj: TextObject): string {
  const cx = obj.x + obj.width / 2;
  const cy = obj.y + obj.height / 2;
  const transform = obj.rotation ? ` transform="rotate(${round(obj.rotation)} ${round(cx)} ${round(cy)})"` : "";
  const textEl = renderMultilineText({
    text: obj.text,
    x: obj.x,
    y: obj.y,
    width: Math.max(1, obj.width),
    height: Math.max(1, obj.height),
    fontSize: obj.fontSize,
    color: obj.color,
    fontWeight: obj.fontWeight === "normal" ? 400 : 600,
    fontStyle: obj.fontStyle ?? "normal",
    underline: obj.underline,
    strikethrough: obj.strikethrough,
    align: obj.align,
    verticalAlign: "top",
  });
  return transform ? `<g${transform}>${textEl}</g>` : textEl;
}

function ensureArrowMarker(
  style: ConnectorArrowStyle,
  color: string,
  markerMap: Map<string, string>,
): string | null {
  if (style === "none") {
    return null;
  }
  const safeColor = sanitizeColor(color, "#475569");
  const key = `${style}:${safeColor}`;
  const existing = markerMap.get(key);
  if (existing) {
    return existing;
  }
  const id = `arrow-${markerMap.size}`;
  markerMap.set(key, id);
  return id;
}

function renderMarkerDef(id: string, style: ConnectorArrowStyle, color: string): string {
  if (style === "arrow") {
    return `<marker id="${id}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="${color}"/></marker>`;
  }
  return `<marker id="${id}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 1.5 1.5 L 8.5 5 L 1.5 8.5" fill="none" stroke="${color}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></marker>`;
}

function renderConnector(
  obj: ConnectorObject,
  objectsById: ReadonlyMap<string, BoardObject>,
  markerMap: Map<string, string>,
): { svg: string; bounds: Rect } {
  const resolved = resolveConnectorEndpoints(obj, objectsById);
  const routed = routeConnector(resolved, {
    routeType: obj.routeType ?? "straight",
    sourceBounds: getObjectRectOrUndefined(resolved.sourceObject),
    targetBounds: getObjectRectOrUndefined(resolved.targetObject),
  });
  const stroke = sanitizeColor(obj.strokeColor, "#475569");
  const startId = ensureArrowMarker(obj.startArrow, stroke, markerMap);
  const endId = ensureArrowMarker(obj.endArrow, stroke, markerMap);
  const dashAttr = obj.lineStyle === "dashed" ? ` stroke-dasharray="6 6"` : "";
  const msAttr = startId ? ` marker-start="url(#${startId})"` : "";
  const meAttr = endId ? ` marker-end="url(#${endId})"` : "";

  return {
    svg: `<path d="${routed.path}" fill="none" stroke="${stroke}" stroke-width="${round(obj.strokeWidth)}" stroke-linecap="round" stroke-linejoin="round"${dashAttr}${msAttr}${meAttr}/>`,
    bounds: routed.bounds,
  };
}

/**
 * Pure, deterministic SVG exporter for an entire board or selected objects.
 * Reuses @mirro/canvas-engine connector routing and enforces strict XML escaping.
 */
export function exportBoardToSvg(
  allObjects: readonly BoardObject[],
  options: ExportSvgOptions = {},
): ExportSvgResult {
  const padding = options.padding ?? DEFAULT_PADDING;
  const scope = options.scope ?? "board";
  const selectedSet =
    scope === "selection" && options.selectedIds ? new Set(options.selectedIds) : null;

  const objectsToRender = selectedSet
    ? allObjects.filter((obj) => selectedSet.has(obj.id))
    : allObjects;

  const sorted = [...objectsToRender].sort(
    (a, b) => a.zIndex - b.zIndex || a.id.localeCompare(b.id),
  );
  const objectsById = buildObjectsByIdMap(allObjects);
  const markerMap = new Map<string, string>();
  const clipDefs: string[] = [];
  const bodyParts: string[] = [];
  const boundsList: Rect[] = [];

  for (let i = 0; i < sorted.length; i += 1) {
    const obj = sorted[i]!;
    if (obj.type === "frame") {
      bodyParts.push(renderFrame(obj));
      const b = getBoardObjectBounds(obj);
      // Include space above frame for its title label
      boundsList.push({ x: b.x, y: b.y - 24, width: b.width, height: b.height + 24 });
    } else if (obj.type === "sticky_note") {
      bodyParts.push(renderStickyNote(obj, clipDefs, i));
      boundsList.push(getBoardObjectBounds(obj));
    } else if (obj.type === "shape") {
      bodyParts.push(renderShape(obj, clipDefs, i));
      boundsList.push(getBoardObjectBounds(obj));
    } else if (obj.type === "text") {
      bodyParts.push(renderTextObject(obj));
      boundsList.push(getBoardObjectBounds(obj));
    } else if (obj.type === "connector") {
      const rendered = renderConnector(obj, objectsById, markerMap);
      bodyParts.push(rendered.svg);
      boundsList.push(rendered.bounds);
    }
  }

  const rawBounds =
    options.bounds ?? getRectBounds(boundsList) ?? { x: 0, y: 0, width: 400, height: 300 };
  const viewBoxBounds: Rect = {
    x: rawBounds.x - padding,
    y: rawBounds.y - padding,
    width: Math.max(100, rawBounds.width + padding * 2),
    height: Math.max(100, rawBounds.height + padding * 2),
  };

  const markerDefs: string[] = [];
  for (const [key, id] of markerMap.entries()) {
    const sepIdx = key.indexOf(":");
    const style = key.slice(0, sepIdx) as ConnectorArrowStyle;
    const color = key.slice(sepIdx + 1);
    markerDefs.push(renderMarkerDef(id, style, color));
  }

  const defsContent = [...markerDefs, ...clipDefs].join("");
  const bgColor = options.backgroundColor === null ? null : sanitizeColor(options.backgroundColor ?? "#ffffff", "#ffffff");
  const bgRect =
    bgColor && bgColor !== "none"
      ? `<rect x="${round(viewBoxBounds.x)}" y="${round(viewBoxBounds.y)}" width="${round(viewBoxBounds.width)}" height="${round(viewBoxBounds.height)}" fill="${bgColor}"/>`
      : "";
  const titleEl = options.title ? `<title>${escapeXml(options.title)}</title>` : "";

  const svg =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${round(viewBoxBounds.x)} ${round(viewBoxBounds.y)} ${round(viewBoxBounds.width)} ${round(viewBoxBounds.height)}" width="${Math.ceil(viewBoxBounds.width)}" height="${Math.ceil(viewBoxBounds.height)}">` +
    titleEl +
    (defsContent ? `<defs>${defsContent}</defs>` : "") +
    bgRect +
    bodyParts.join("") +
    `</svg>`;

  return {
    svg,
    width: Math.ceil(viewBoxBounds.width),
    height: Math.ceil(viewBoxBounds.height),
    objectCount: sorted.length,
    bounds: viewBoxBounds,
  };
}
