import {
  buildSingleImagePdf,
  exportBoardToSvg,
  serializeBoardSnapshot,
  type BoardObject,
  type BoardSnapshot,
} from "@mirro/canvas-engine";

export type ExportFormat = "png" | "svg" | "pdf" | "json";
export type ExportScope = "board" | "selection";

export interface BoardExportOptions {
  readonly format: ExportFormat;
  readonly scope: ExportScope;
  readonly selectedIds?: readonly string[];
  readonly scale?: 1 | 2;
  readonly backgroundColor?: string | null;
}

export interface BoardExportResult {
  readonly filename: string;
  readonly objectCount: number;
  readonly byteSize: number;
  readonly width?: number;
  readonly height?: number;
}

const MAX_RASTER_EDGE_PX = 4096;
const MAX_RASTER_AREA_PX = 16_000_000;

function slugifyTitle(title: string): string {
  const cleaned = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "mirro-board";
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 100);
  }
}

export function computeSafeRasterDimensions(
  width: number,
  height: number,
  requestedScale: number,
): { width: number; height: number; effectiveScale: number } {
  let scale = requestedScale;
  const maxEdge = Math.max(width * scale, height * scale);
  if (maxEdge > MAX_RASTER_EDGE_PX) {
    scale *= MAX_RASTER_EDGE_PX / maxEdge;
  }
  const area = width * scale * (height * scale);
  if (area > MAX_RASTER_AREA_PX) {
    scale *= Math.sqrt(MAX_RASTER_AREA_PX / area);
  }
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    effectiveScale: scale,
  };
}

function rasterizeSvgToCanvas(
  svg: string,
  width: number,
  height: number,
  scale: 1 | 2,
  fillBackground: string | null,
): Promise<{ canvas: HTMLCanvasElement; width: number; height: number }> {
  const dims = computeSafeRasterDimensions(width, height, scale);
  const svgBlob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(svgBlob);

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = dims.width;
        canvas.height = dims.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          throw new Error("Could not initialize 2D canvas context for export");
        }
        if (fillBackground) {
          ctx.fillStyle = fillBackground;
          ctx.fillRect(0, 0, dims.width, dims.height);
        }
        ctx.drawImage(img, 0, 0, dims.width, dims.height);
        resolve({ canvas, width: dims.width, height: dims.height });
      } catch (err) {
        reject(err);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Failed to rasterize SVG for export"));
    };
    img.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error(`Browser failed to encode ${type} image`));
          return;
        }
        resolve(blob);
      },
      type,
      quality,
    );
  });
}

function filterObjectsForScope(
  objects: readonly BoardObject[],
  scope: ExportScope,
  selectedIds?: readonly string[],
): readonly BoardObject[] {
  if (scope === "selection" && selectedIds && selectedIds.length > 0) {
    const set = new Set(selectedIds);
    return objects.filter((obj) => set.has(obj.id));
  }
  return objects;
}

export async function exportBoard(
  snapshot: BoardSnapshot,
  options: BoardExportOptions,
): Promise<BoardExportResult> {
  const baseName = slugifyTitle(snapshot.meta.title);
  const scopeSuffix = options.scope === "selection" ? "-selection" : "";
  const scale = options.scale ?? 2;

  if (options.format === "json") {
    const objects = filterObjectsForScope(snapshot.objects, options.scope, options.selectedIds);
    const json = serializeBoardSnapshot(
      {
        version: snapshot.version,
        meta: snapshot.meta,
        objects,
      },
      true,
    );
    const filename = `${baseName}${scopeSuffix}.mirro.json`;
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    triggerBlobDownload(blob, filename);
    return { filename, objectCount: objects.length, byteSize: blob.size };
  }

  const svgResult = exportBoardToSvg(snapshot.objects, {
    scope: options.scope,
    ...(options.selectedIds ? { selectedIds: options.selectedIds } : {}),
    backgroundColor: options.format === "pdf" ? (options.backgroundColor ?? "#ffffff") : options.backgroundColor,
    title: snapshot.meta.title,
  });

  if (options.format === "svg") {
    const filename = `${baseName}${scopeSuffix}.svg`;
    const blob = new Blob([svgResult.svg], { type: "image/svg+xml;charset=utf-8" });
    triggerBlobDownload(blob, filename);
    return {
      filename,
      objectCount: svgResult.objectCount,
      byteSize: blob.size,
      width: svgResult.width,
      height: svgResult.height,
    };
  }

  if (options.format === "png") {
    const { canvas, width, height } = await rasterizeSvgToCanvas(
      svgResult.svg,
      svgResult.width,
      svgResult.height,
      scale,
      options.backgroundColor ?? null,
    );
    const blob = await canvasToBlob(canvas, "image/png");
    const filename = `${baseName}${scopeSuffix}.png`;
    triggerBlobDownload(blob, filename);
    return { filename, objectCount: svgResult.objectCount, byteSize: blob.size, width, height };
  }

  // PDF: embed high-resolution JPEG into zero-dependency single-page PDF 1.4
  const { canvas, width, height } = await rasterizeSvgToCanvas(
    svgResult.svg,
    svgResult.width,
    svgResult.height,
    scale,
    options.backgroundColor ?? "#ffffff",
  );
  const jpegBlob = await canvasToBlob(canvas, "image/jpeg", 0.92);
  const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());
  const pdfBytes = buildSingleImagePdf({
    jpegBytes,
    widthPx: width,
    heightPx: height,
    title: snapshot.meta.title,
  });
  const filename = `${baseName}${scopeSuffix}.pdf`;
  const pdfCopy = new Uint8Array(new ArrayBuffer(pdfBytes.byteLength));
  pdfCopy.set(pdfBytes);
  const blob = new Blob([pdfCopy], { type: "application/pdf" });
  triggerBlobDownload(blob, filename);
  return { filename, objectCount: svgResult.objectCount, byteSize: blob.size, width, height };
}
