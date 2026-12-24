import type { DocumentChangeOrigin, SigmaDocument } from "@/features/document";

export type SaveState = "idle" | "saving" | "saved" | "warning" | "error";
export type EditorMenu = "file" | "insert" | "ai" | "settings" | "extensions" | null;
export type ColorStylePanel = "text" | "textBackground" | "stroke" | "fill" | null;
export type DocumentChange = SigmaDocument | ((current: SigmaDocument) => SigmaDocument);
/** Blocks and shapes a feature hides from the page (not editable by a human while hidden). */
export interface HiddenDocumentTargets {
  blockIds: ReadonlySet<string>;
  shapeIds: ReadonlySet<string>;
}
export type DocumentChangeOptions = {
  coalesce?: boolean;
  deferRender?: boolean;
  historyGroup?: string;
  origin?: DocumentChangeOrigin;
  /** The change keeps the settled form of a notebook by itself (`addStroke`). All its handwriting is not gone through again. */
  settled?: boolean;
  /** The function is given the note itself, without the blank sheets which are only shown below it (`NextSheets`). For what is done to whole pages. */
  stored?: boolean;
  /** So many pages belong to the note after this, those of the blank sheets included. */
  pages?: number;
};
