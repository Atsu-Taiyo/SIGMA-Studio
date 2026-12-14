import { constants, inflateSync } from "node:zlib";
import { createCanvas } from "@napi-rs/canvas";

/**
 * Reads a saved PDF the way a PDF viewer does, for `tests/electron/pdf-output-regression.spec.ts`.
 * The paper and font rules (`PT_PER_MM`, `BUNDLED_FONT`) are shared with the CLI's checks
 * (`tests/cli/sigma-pdf.spec.ts`), which compare pages with #594's `pdf-parity-metrics.ts` instead.
 */

export const PT_PER_MM = 72 / 25.4;
/** Rendering scale for the page images: 1.5 = 108 dpi, where a 10pt character is about 15px tall. */
export const RENDER_SCALE = 1.5;

/** `sample` is some of the text drawn with the font, to tell which characters fell back. */
export type PdfFont = { name: string; type3: boolean; embedded: boolean; sample: string };
export type PdfPage = { widthPt: number; heightPt: number; text: string; fonts: PdfFont[] };
/** Faces the app bundles. Anything else on a compared page means text fell back to a font of this OS. */
export const BUNDLED_FONT = /^(MPLUS1p-|NotoSerifJP|NotoSansSymbols|STIXTwoMath|KaTeX_)/;

/** Page sizes, text, fonts and rendered images, read the way a PDF viewer reads the file. */
export async function readPdf(bytes: Uint8Array): Promise<{ pages: PdfPage[]; images: Buffer[] }> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loading = getDocument({ data: Uint8Array.from(bytes), verbosity: 0, fontExtraProperties: true });
  try {
    const pdf = await loading.promise;
    const pages: PdfPage[] = [];
    const images: Buffer[] = [];
    for (let number = 1; number <= pdf.numPages; number += 1) {
      const pdfPage = await pdf.getPage(number);
      const [left, bottom, right, top] = pdfPage.view;
      const content = await pdfPage.getTextContent();
      const items = content.items.filter(item => "str" in item);
      const viewport = pdfPage.getViewport({ scale: RENDER_SCALE });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const context = canvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      await pdfPage.render({ canvas: null, canvasContext: context as unknown as CanvasRenderingContext2D, viewport }).promise;
      images.push(canvas.toBuffer("image/png"));
      // Rendering has loaded every font the text uses; read their names and whether the file carries them.
      const fonts = new Map<string, PdfFont>();
      for (const item of items) {
        const font = pdfPage.commonObjs.get(item.fontName) as { name?: string; isType3Font?: boolean; missingFile?: boolean };
        const name = (font.name ?? "(unnamed)").replace(/^[A-Z]{6}\+/, "");
        const entry = fonts.get(name) ?? { name, type3: Boolean(font.isType3Font), embedded: !font.missingFile, sample: "" };
        if (entry.sample.length < 24 && item.str.trim()) entry.sample += item.str.trim();
        fonts.set(name, entry);
      }
      pages.push({ widthPt: right - left, heightPt: top - bottom, text: items.map(item => item.str).join(""), fonts: [...fonts.values()] });
    }
    return { pages, images };
  } finally {
    await loading.destroy();
  }
}

/**
 * Every string a PDF's objects hold, drawn or not (titles, labels, attachments), with the streams unpacked and
 * UTF-16 and hexadecimal strings as plain characters. Drawn text is in glyph numbers here: `readPdf` reads that.
 */
export function readPdfStrings(bytes: Buffer): string {
  const source = bytes.toString("latin1");
  const parts = [source];
  for (const { index, 0: start } of source.matchAll(/stream\r?\n/g)) {
    try {
      parts.push(inflateSync(bytes.subarray(index + start.length), { finishFlush: constants.Z_SYNC_FLUSH }).toString("latin1"));
    } catch {
      // Not a deflated stream: an image, or the end of one.
    }
  }
  const text = parts.join("\n");
  const hexadecimal = Array.from(text.matchAll(/<([0-9A-Fa-f]{6,})>/g), ([, digits]) => Buffer.from(digits, "hex").toString("latin1"));
  return [text, ...hexadecimal].join("\n").replaceAll("\0", "");
}
