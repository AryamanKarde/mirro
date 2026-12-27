export interface SingleImagePdfInput {
  readonly jpegBytes: Uint8Array;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly title?: string;
}

const MAX_PAGE_PT = 1440; // 20 inches at 72pt/in — keeps PDFs printable & spec-safe
const MIN_PAGE_PT = 72;

function escapePdfString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Zero-dependency PDF 1.4 writer that embeds a JPEG image onto a single page
 * sized proportionally to the exported board or selection area.
 */
export function buildSingleImagePdf(input: SingleImagePdfInput): Uint8Array {
  const { jpegBytes, widthPx, heightPx } = input;
  if (jpegBytes.byteLength === 0) {
    throw new Error("PDF export requires non-empty JPEG image bytes");
  }
  if (!Number.isFinite(widthPx) || widthPx <= 0 || !Number.isFinite(heightPx) || heightPx <= 0) {
    throw new Error("PDF export requires positive pixel dimensions");
  }

  // Convert px -> pt (72/96 = 0.75), clamp largest edge to printable max while keeping aspect ratio.
  let pageW = widthPx * 0.75;
  let pageH = heightPx * 0.75;
  const maxEdge = Math.max(pageW, pageH);
  if (maxEdge > MAX_PAGE_PT) {
    const scale = MAX_PAGE_PT / maxEdge;
    pageW *= scale;
    pageH *= scale;
  }
  const minEdge = Math.min(pageW, pageH);
  if (minEdge < MIN_PAGE_PT) {
    const scale = MIN_PAGE_PT / minEdge;
    pageW = Math.min(MAX_PAGE_PT, pageW * scale);
    pageH = Math.min(MAX_PAGE_PT, pageH * scale);
  }
  const pw = Number(pageW.toFixed(2));
  const ph = Number(pageH.toFixed(2));

  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [0];
  let byteOffset = 0;

  const pushStr = (s: string) => {
    const b = encoder.encode(s);
    parts.push(b);
    byteOffset += b.byteLength;
  };
  const pushBytes = (b: Uint8Array) => {
    parts.push(b);
    byteOffset += b.byteLength;
  };
  const beginObj = (id: number) => {
    offsets[id] = byteOffset;
    pushStr(`${id} 0 obj\n`);
  };
  const endObj = () => {
    pushStr(`\nendobj\n`);
  };

  pushStr("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

  // 1: Catalog
  beginObj(1);
  pushStr("<< /Type /Catalog /Pages 2 0 R >>");
  endObj();

  // 2: Pages
  beginObj(2);
  pushStr("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  endObj();

  // 3: Page
  beginObj(3);
  pushStr(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] ` +
      `/Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`,
  );
  endObj();

  // 4: Image XObject (DCTDecode = JPEG)
  beginObj(4);
  pushStr(
    `<< /Type /XObject /Subtype /Image /Width ${Math.round(widthPx)} /Height ${Math.round(heightPx)} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.byteLength} >>\nstream\n`,
  );
  pushBytes(jpegBytes);
  pushStr("\nendstream");
  endObj();

  // 5: Page content stream drawing Im0 full-bleed
  const contentStream = `q\n${pw} 0 0 ${ph} 0 0 cm\n/Im0 Do\nQ\n`;
  beginObj(5);
  pushStr(`<< /Length ${contentStream.length} >>\nstream\n${contentStream}endstream`);
  endObj();

  // 6: Info metadata
  const safeTitle = escapePdfString(input.title?.trim() || "Mirro Board");
  beginObj(6);
  pushStr(`<< /Title (${safeTitle}) /Producer (Mirro) >>`);
  endObj();

  // Cross-reference table
  const xrefOffset = byteOffset;
  const objCount = 7;
  pushStr(`xref\n0 ${objCount}\n`);
  pushStr("0000000000 65535 f \n");
  for (let i = 1; i < objCount; i += 1) {
    const padded = String(offsets[i] ?? 0).padStart(10, "0");
    pushStr(`${padded} 00000 n \n`);
  }

  pushStr(
    `trailer\n<< /Size ${objCount} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );

  return concatBytes(parts);
}
