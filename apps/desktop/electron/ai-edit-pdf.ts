import path from "node:path";
import { pdfJsResourceDirs } from "./pdfjs-resource-dirs";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import { analyzePageGeometry, type PageGeometry, type PageGeometryText } from "@/lib/pdf-import/page-geometry";
import { inkOf } from "./page-ink";
import type { PdfAttachmentErrorCode } from "./pdf-reader-protocol";

const te = createCurrentLocaleTranslator("error");

export interface AttachedPdfPages {
  pageCount: number;
  pages: Array<{ pageNumber: number; text: string; previewFile: string; geometry?: PageGeometry }>;
  nextPageStart: number | null;
}

export interface AttachedPdfPageImage {
  bytes: Buffer;
  mimeType: "image/png" | "image/jpeg";
  extension: ".png" | ".jpg";
}

/** 1 回で読むページ数。依頼に最初から付ける分と、get_attached_media が 1 回で返す分の両方。 */
export const ATTACHED_PDF_PAGES_PER_READ = 4;
/** これを超えるページ画像 (スキャンなど) は JPEG にする。送る量と AI 側の上限のため。 */
const MAX_PNG_PAGE_BYTES = 1024 * 1024;

/** pdf.js の例外を、利用者へ直し方を伝えられる理由に分ける。 */
export function pdfAttachmentErrorCode(error: unknown): PdfAttachmentErrorCode {
  const name = error instanceof Error ? error.name : "";
  return name === "PasswordException" ? "password" : name === "InvalidPDFException" ? "invalid" : "failed";
}

function encodePageImage(canvas: import("@napi-rs/canvas").Canvas): AttachedPdfPageImage {
  const png = canvas.toBuffer("image/png");
  if (png.length > MAX_PNG_PAGE_BYTES) {
    const jpeg = canvas.toBuffer("image/jpeg", 88);
    if (jpeg.length < png.length) return { bytes: jpeg, mimeType: "image/jpeg", extension: ".jpg" };
  }
  return { bytes: png, mimeType: "image/png", extension: ".png" };
}

const CSS_PX_PER_PT = 96 / 72;

/** 描いたページから紙面の寸法を測る。測れなくても、ページの画像と文字は渡す。 */
function measurePage(
  canvas: import("@napi-rs/canvas").Canvas,
  viewport: { width: number; height: number; transform: number[] },
  items: ReadonlyArray<object>,
): PageGeometry | null {
  try {
    const { width, height } = canvas;
    const ink = inkOf(canvas);
    const [a, b, c, d, e, f] = viewport.transform as [number, number, number, number, number, number];
    const texts = items.flatMap((item): PageGeometryText[] => {
      const { str, transform, width: advance } = item as { str?: string; transform?: number[]; width?: number };
      if (!str?.trim() || !transform) return [];
      const [, , tc, td, te_, tf] = transform as [number, number, number, number, number, number];
      return [{
        text: str,
        x: (a * te_ + c * tf + e) * CSS_PX_PER_PT,
        y: (b * te_ + d * tf + f) * CSS_PX_PER_PT,
        w: (advance ?? 0) * CSS_PX_PER_PT,
        fontSizePx: Math.hypot(tc, td) * CSS_PX_PER_PT,
      }];
    });
    return analyzePageGeometry({ ink, width, height, widthPt: viewport.width, heightPt: viewport.height, texts });
  } catch (error) {
    console.warn("[ai-edit] failed to measure a PDF page", error);
    return null;
  }
}

/** Derived AI input only: the original PDF stays in the run's attachments. */
export async function renderAttachedPdfPages(
  bytes: Uint8Array,
  options: {
    pageStart: number;
    /** 0 なら、開けることとページ数だけを確かめる。 */
    pageLimit?: number;
    writePage: (pageNumber: number, image: AttachedPdfPageImage) => Promise<string>;
    /** ページ画像の長辺の上限。省略時は AI へ渡す大きさ (2000px、144dpi まで)。 */
    maxPixels?: number;
    /** 画面で見せる絵だけが要るとき。文字と紙面の寸法を読まない。 */
    pictureOnly?: boolean;
    onPageImage?: (pageNumber: number, image: AttachedPdfPageImage) => void;
  },
): Promise<AttachedPdfPages> {
  if (!Number.isSafeInteger(options.pageStart) || options.pageStart < 1) {
    throw new Error(te("electron.pdfAttachment.invalidPageStart"));
  }
  // Keep the ESM library external to the Electron/MCP CommonJS bundles.
  const { createCanvas } = await import("@napi-rs/canvas");
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const packageRoot = path.dirname(require.resolve("pdfjs-dist/package.json"));
  const loading = getDocument({
    data: Uint8Array.from(bytes),
    ...pdfJsResourceDirs(packageRoot),
    cMapPacked: true,
    // PDF.js 6 renders without generated JavaScript; no viewer or scripting manager is used.
    verbosity: 0,
  });
  try {
    const pdf = await loading.promise;
    if (options.pageStart > pdf.numPages) {
      throw new Error(te("electron.pdfAttachment.pageOutOfRange", { count: pdf.numPages }));
    }
    const end = Math.min(pdf.numPages, options.pageStart + (options.pageLimit ?? ATTACHED_PDF_PAGES_PER_READ) - 1);
    const pages: AttachedPdfPages["pages"] = [];
    for (let pageNumber = options.pageStart; pageNumber <= end; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const originalViewport = page.getViewport({ scale: 1 });
      const longSide = Math.max(originalViewport.width, originalViewport.height);
      const scale = options.maxPixels ? Math.min(4, options.maxPixels / longSide) : Math.min(2, 2000 / longSide);
      const viewport = page.getViewport({ scale });
      const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
      try {
        await page.render({
          canvas: null,
          canvasContext: canvas.getContext("2d") as unknown as CanvasRenderingContext2D,
          viewport,
        }).promise;
        const image = encodePageImage(canvas);
        if (options.pictureOnly) {
          options.onPageImage?.(pageNumber, image);
          continue;
        }
        const content = await page.getTextContent();
        const text = content.items.map((item) => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("");
        const geometry = measurePage(canvas, originalViewport, content.items);
        const previewFile = await options.writePage(pageNumber, image);
        pages.push({ pageNumber, text, previewFile, ...(geometry ? { geometry } : {}) });
        options.onPageImage?.(pageNumber, image);
      } finally {
        page.cleanup();
        canvas.width = 0;
        canvas.height = 0;
      }
    }
    return { pageCount: pdf.numPages, pages, nextPageStart: end < pdf.numPages ? end + 1 : null };
  } finally {
    await loading.destroy();
  }
}
