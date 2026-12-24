import type { ExtensionImportIssue } from "./extension-contracts";
import type { SigmaDocumentRecoveryIssue } from "./sigma-doc-schema";

/**
 * 教材一覧で取り込んだときに分かったこと。教材一覧と編集画面は別のページなので、移る前に置き、
 * 編集画面がその教材を開いたときに一度だけ受け取って見せる。ウィンドウごと (sessionStorage) に1件。
 */
export interface ImportNotes {
  /** 読めずに除いた所。 */
  recoveryIssues: SigmaDocumentRecoveryIssue[];
  /** 拡張機能が添えた所見。 */
  importIssues?: ExtensionImportIssue[];
}

const STORAGE_KEY = "sigma-studio:import-notes";

export function leaveImportNotes(fileId: string, notes: ImportNotes): void {
  if (notes.recoveryIssues.length === 0 && !notes.importIssues) return;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ fileId, notes }));
  } catch {
    // 置けない環境でも、教材は取り込めている。
  }
}

/** この教材に置いたもの。ほかの教材のものは残す。 */
export function takeImportNotes(fileId: string): ImportNotes | null {
  try {
    const left = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? "null") as { fileId: string; notes: ImportNotes } | null;
    if (left?.fileId !== fileId) return null;
    window.sessionStorage.removeItem(STORAGE_KEY);
    return left.notes;
  } catch {
    return null;
  }
}
