import type { ReactNode } from "react";
import type { ImportOutcome, ImportRequest } from "@/components/transfer/ImportDialog";
import type { ImportScope } from "@/components/transfer/import-kinds";
import type { SigmaDocument } from "@/features/document";
import type { MaterialRepository } from "@/lib/runtime/types";
import type { Grader } from "../notebook/grading";
import type { FormulaReader, ReadHandwriting } from "../notebook/handwriting";
import type { DesktopPageExportPayload, DesktopStorageChangeEvent } from "@/types/desktop";
/** What the app around a note does for 「取り込む」: it has the picker of files, and makes the notes. */
export interface NotebookImports extends NonNullable<ImportScope["notebook"]> {
  drawPdf(file: File): Promise<Blob | null>;
  /** Null where the page has a picker of its own for that kind. */
  pickFile(kind: string): Promise<File | null> | null;
  /** Makes a new note of the files, which comes to the front. */
  importFresh(request: ImportRequest, report: (progress: string) => void, signal: AbortSignal): Promise<ImportOutcome>;
}
export interface EmbeddedEditorHost {
  notebook?: boolean;
  /** The mark of the app around the editor, in place of the one of SIGMA Studio. */
  mark?: ReactNode;
  document: SigmaDocument;
  /** The name of its file, where that is another than the title the document prints. */
  name?: string;
  rename?: (name: string) => void;
  /** Opens the sharing of the document under this name, where the app around the editor has it. */
  share?: (name: string) => void;
  onChange: (document: SigmaDocument) => void;
  onSave?: (document: SigmaDocument) => void | Promise<void>;
  /** Names the strokes which the app keeps until the file of the note has them (`ink-journal.ts`). */
  inkSession?: string;
  /**
   * Another version of the document is on its way, and nothing can be written until it is here. The tools stay as they
   * are for that moment. What the pencil writes waits (`StrokeKeeper.waits`).
   */
  waiting?: boolean;
  /**
   * Open in a tab behind another note. It stays as it was, its history of changes included, but is not shown and
   * takes no input, like an unfocused pane of the desktop app. Its pencil tools are put away.
   */
  background?: boolean;
  /** The words with which the search of the library found it: the place comes to the middle of the screen, once for each object. */
  found?: { readonly query: string };
  /** Reads what is written by hand in the document, for the search in it. Without this, only its text is looked through. */
  handwriting?: ReadHandwriting;
  /** Reads handwriting which was chosen as a formula, for 「数式に変換」. Without this, that is not offered. */
  formulas?: FormulaReader;
  /** Tells whether an answer written by hand is right, for 「採点」. Without this, that is not offered. */
  grader?: Grader;
  /** What a file handed to someone else contains. Without it, the document as it is. */
  contents?: (document: SigmaDocument) => string;
  /** Puts text on the clipboard, where the page itself may not. */
  copyText?: (text: string) => Promise<unknown>;
  /**
   * Write the pages of the export dialog as a PDF or a TeX project, where the app around the editor can. The person chooses there
   * where it goes, or calls it off (`false`).
   */
  exportPdf?: (output: DesktopPageExportPayload) => Promise<boolean>;
  exportTex?: (output: DesktopPageExportPayload) => Promise<boolean>;
  /** The part of the import dialog which belongs to the app around a note. */
  imports?: NotebookImports;
  /** Where the app keeps the materials of its shelf. Without it they are in the store of the browser. */
  materials?: MaterialRepository;
}
export type DocumentStorageChangeEvent = Extract<
  DesktopStorageChangeEvent,
  { type: "document" }
>;
