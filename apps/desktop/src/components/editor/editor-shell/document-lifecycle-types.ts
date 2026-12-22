import type { ReactNode } from "react";
import type { SigmaDocument } from "@/features/document";
import type { DesktopStorageChangeEvent } from "@/types/desktop";
export interface EmbeddedEditorHost {
  notebook?: boolean;
  /** The mark of the app around the editor, in place of the one of SIGMA Studio. */
  mark?: ReactNode;
  document: SigmaDocument;
  /** The name of its file, where that is another than the title the document prints. */
  name?: string;
  rename?: (name: string) => void;
  onChange: (document: SigmaDocument) => void;
  onSave?: (document: SigmaDocument) => void | Promise<void>;
  /** The opening of a note whose strokes the app keeps until the file has them. A shared material has none. */
  inkSession?: string;
  /** What a file handed to someone else contains. Without it, the document as it is. */
  contents?: (document: SigmaDocument) => string;
}
export type DocumentStorageChangeEvent = Extract<
  DesktopStorageChangeEvent,
  { type: "document" }
>;
