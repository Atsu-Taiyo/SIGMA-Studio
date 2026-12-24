import type { NotebookImports } from "@/components/editor/editor-shell/document-lifecycle-types";
import { importExtensions } from "@/components/transfer/import-kinds";
import { bytesOf, converter } from "./converter";
import { storedChoices } from "./new-note";

const PDF = "application/pdf";

/** The picker of the iPad. The page's own one leaves out the files whose kind the system has no name for (`.sigma`, `.goodnotes`). */
async function pickFile(kind: string): Promise<File | null> {
  const picked = await converter()!.postMessage({ pick: importExtensions(kind) }) as { name: string; base64: string } | null;
  return picked && new File([bytesOf(picked.base64)], picked.name, { type: kind === "pdf" ? PDF : "" });
}

/** This app's part of 「取り込む」, which the library, a note and a shared material open alike. */
export const imports: NotebookImports = {
  get pdfRoom() { return storedChoices().room; },
  // WebKit draws the first page of a PDF where a picture is asked for.
  drawPdf: async file => new Blob([file], { type: PDF }),
  // The page's own picker for pictures has the photos, the camera and the files.
  pickFile: kind => kind === "image" || !converter() ? null : pickFile(kind),
  // The library does not need the converter to be shown.
  importFresh: async (...request) => (await import("./import")).importFresh(...request),
};
