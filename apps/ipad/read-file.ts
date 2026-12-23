import { planDocumentFileImport, prepareDocumentFileImport } from "@/components/editor/editor-shell/document-file-import";
import { DOCUMENT_BLOCK_OPERATION_PORTS } from "@/components/editor/editor-shell/document-operation-ports";
import { formatDocumentRecoveryStatus } from "@/components/editor/editor-shell/recovery-status";
import { sendToTablet } from "@/components/editor/notebook/host";
import type { SigmaDocument } from "@/features/document";
import { importedFigureSource } from "@/lib/figure-compatibility";
import { createId } from "@/lib/id";
import { convertToSections } from "@/lib/notebook";
import { isPowerPointPptxFilename } from "@/lib/powerpoint-import";
import { isTexFilename } from "@/lib/tex-import";
import { NEW_NOTE } from "./new-note";

/** PowerPoint and TeX, which the PC turns into a material. A PDF, a photo and a Goodnotes file are read page by page (`import.ts`). */
export const isDocumentFile = (name: string) => isPowerPointPptxFilename(name) || isTexFilename(name);

/**
 * What is made here is a note to write on. As a material of version 2.0 it would send the first stroke into a second file
 * next to it (`OpenNote.tsx`). Each slide is a sheet of its own, as each page of a PDF is: sheets can be moved and taken away.
 */
function asNote(made: SigmaDocument): SigmaDocument {
  const note: SigmaDocument = { ...made, version: "2.1" };
  return note.metadata.source?.format === "powerpoint"
    ? { ...note, content: note.content.flatMap(block => [{ type: "pageSection" as const, id: createId("page_section") }, block]) }
    : convertToSections(note);
}

/** Reads a PowerPoint file, a TeX source or the text of a material as the PC does. All of it happens on this iPad. */
export async function readDocumentFile(file: File): Promise<{ name: string; json: string; warning?: string }> {
  const plan = planDocumentFileImport(file);
  const { document, recoveryIssues, unsupportedSource } = await prepareDocumentFileImport(plan,
    { ...DOCUMENT_BLOCK_OPERATION_PORTS, createDocumentId: () => createId("doc"), defaultTitle: () => NEW_NOTE });
  return {
    name: document.metadata.title,
    // A material is stored in the version it came in. With figures of a later version it is kept to the letter, for an app which can show them.
    json: unsupportedSource ? importedFigureSource(unsupportedSource, document) : JSON.stringify(plan.format === "sigmadoc" ? document : asNote(document)),
    warning: formatDocumentRecoveryStatus(recoveryIssues, false) ?? undefined,
  };
}

/** Text which was pasted into the library becomes a note in the folder shown, and opens. */
export async function takeText(file: File): Promise<void> {
  const { name, json, warning } = await readDocumentFile(file);
  sendToTablet({ action: "workspace", operation: "create", folder: false, name, json });
  if (warning) window.dispatchEvent(new CustomEvent("sigma-notice", { detail: { title: "読み込みました", message: warning } }));
}
