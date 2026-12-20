import path from "node:path";
import { pdfJsResourceDirs } from "./pdfjs-resource-dirs";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import type { PdfAttachmentErrorCode } from "./pdf-reader-protocol";

const te = createCurrentLocaleTranslator("error");

export interface AttachedPdfPages {
  pageCount: number;
  pages: Array<{ pageNumber: number; text: string; previewFile: string }>;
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

/** Derived AI input only: the original PDF stays in the run's attachments. */
export async function renderAttachedPdfPages(
  bytes: Uint8Array,
  options: {
    pageStart: number;
    /** 0 なら、開けることとページ数だけを確かめる。 */
    pageLimit?: number;
    writePage: (pageNumber: number, image: AttachedPdfPageImage) => Promise<string>;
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
      const scale = Math.min(2, 2000 / Math.max(originalViewport.width, originalViewport.height));
      const viewport = page.getViewport({ scale });
      const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
      try {
        await page.render({
          canvas: null,
          canvasContext: canvas.getContext("2d") as unknown as CanvasRenderingContext2D,
          viewport,
        }).promise;
        const content = await page.getTextContent();
        const text = content.items.map((item) => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("");
        const image = encodePageImage(canvas);
        const previewFile = await options.writePage(pageNumber, image);
        pages.push({ pageNumber, text, previewFile });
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
