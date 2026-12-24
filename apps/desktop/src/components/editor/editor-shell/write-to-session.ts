import { quoteNames } from "@/components/editor/overlay-canvas/graph3d-still-problems";
import { normalizeOverlaySnapshot, listNewText, type SigmaDocument } from "@/features/document";
import { DocumentChangeRefused, type DocumentSession } from "@/features/document-session/contracts";
import { collectOverlayShapeOutline } from "@/lib/document-tree";
import { countPerformanceEvent } from "@/lib/performance";
import { areStructurallyEqual } from "@/lib/structural-equality";
import type { DocumentWriteReport } from "../document-session-context";
import { tAi, tEditor, tShape } from "./editor-translations";

/** Changes that a shared session could not take (MISS R3 / R39). Zero unless something is wrong with a change or its size. */
export const SESSION_WRITE_FAILED_COUNTER = "EditorShell.sessionWriteFailed";

/**
 * Hands a change to the shared session, and returns the document it made of it. Undefined when the session could not
 * write it (MISS.md R39): it left the document as it was, the surface that wrote goes back to that (`report`), and
 * `announce` gets what to tell the user. Without `announce`, the change was not the user's and there is nothing to tell.
 */
export function writeToSession(
  session: DocumentSession,
  current: SigmaDocument,
  next: SigmaDocument,
  { derived, coalesce, historyGroup, pages, report, announce }: {
    derived: boolean; coalesce?: boolean; historyGroup?: string; pages?: SigmaDocument; report: DocumentWriteReport; announce?: (message: string) => void;
  },
): SigmaDocument | undefined {
  // The session decides what the document becomes; it may not be what the surface wrote.
  report.markUnsettled();
  try {
    return session.change(current, next, { derived, ...(coalesce ? { coalesce } : {}), ...(historyGroup ? { historyGroup } : {}), ...(pages ? { pages } : {}) });
  } catch (error) {
    report.markFailed();
    countPerformanceEvent(SESSION_WRITE_FAILED_COUNTER);
    console.error("Failed to write a change to the shared material.", error);
    // After the command that made the change, which says at its end that it is done.
    if (announce) queueMicrotask(() => announce(error instanceof DocumentChangeRefused ? error.message : describeFailedWrite(current, next)));
    return undefined;
  }
}

/** The length at which an outline cuts a name too (`collectOverlayShapeOutline`). */
const MAX_NAME_LENGTH = 60;
const shorten = (text: string) => text.length > MAX_NAME_LENGTH ? `${text.slice(0, MAX_NAME_LENGTH - 1)}…` : text;

/** Says that the change was not saved, and names what is gone with it: its new text, or else the figures it changed. */
export function describeFailedWrite(current: SigmaDocument, next: SigmaDocument): string {
  const text = listNewText(current, next).map(shorten);
  const names = text.length > 0 ? text : listChangedShapeNames(current, next);
  const failed = tEditor("status.saveFailed");
  return names.length > 0 ? tAi("dock.labelWithSuffix", { label: failed, suffix: quoteNames(names, tShape) }) : failed;
}

function listChangedShapeNames(current: SigmaDocument, next: SigmaDocument): string[] {
  const shapesOf = ({ pageLayout }: SigmaDocument) => normalizeOverlaySnapshot(pageLayout?.overlay?.overlaySnapshot).shapes;
  const before = new Map(shapesOf(current).map((shape) => [shape.id, shape]));
  const changed = new Set(shapesOf(next).filter((shape) => !areStructurallyEqual(before.get(shape.id), shape)).map(({ id }) => id));
  return changed.size === 0 ? [] : collectOverlayShapeOutline(next, tShape).filter(({ id }) => changed.has(id)).map(({ description }) => description);
}
