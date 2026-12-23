import type { ReactNode } from "react";
import type { SigmaDocument } from "@/features/document";
import type { MaterialRepository } from "@/lib/runtime/types";
import type { DesktopPageExportPayload, DesktopStorageChangeEvent } from "@/types/desktop";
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
  /** What a file handed to someone else contains. Without it, the document as it is. */
  contents?: (document: SigmaDocument) => string;
  /** Puts text on the clipboard, where the page itself may not. */
  copyText?: (text: string) => Promise<unknown>;
  /** Writes the print preview as a TeX project, where the app around the editor can. The person chooses there where it goes. */
  exportTex?: (output: DesktopPageExportPayload) => Promise<void>;
  /** Where the app keeps the materials of its shelf. Without it they are in the store of the browser. */
  materials?: MaterialRepository;
}
export type DocumentStorageChangeEvent = Extract<
  DesktopStorageChangeEvent,
  { type: "document" }
>;
