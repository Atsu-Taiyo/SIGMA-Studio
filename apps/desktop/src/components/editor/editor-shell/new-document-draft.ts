import { applyNewDocumentPageSetup, deriveNewDocumentPageSetup, type SigmaDocument } from "@/features/document";
import { areWholeDocumentsEquivalent } from "@/lib/whole-document-equivalence";
import { createBlankDocument } from "@/lib/blank-document";
import { isDocumentTitleExplicit } from "@/lib/document-title";

// The editor drops zero-length text nodes on mount. That normalization is not an edit.
function normalizeEmptyText(document: SigmaDocument): SigmaDocument {
  return {
    ...document,
    content: document.content.map((block) => block.type === "paragraph"
      ? { ...block, children: block.children.filter((node) => node.type !== "text" || node.text !== "") }
      : block),
  };
}

export function isUntouchedNewDocument(initial: SigmaDocument, current: SigmaDocument): boolean {
  // Only a freshly created blank material is eligible, never a template or imported document.
  if (initial.content.some((block) => block.type !== "paragraph"
    || block.children.some((node) => node.type !== "text" || node.text.length > 0))) return false;
  if (initial.comments?.length) return false;
  if (initial.pageLayout?.overlay?.overlaySnapshot?.shapes.length) return false;
  return areWholeDocumentsEquivalent(normalizeEmptyText(initial), normalizeEmptyText(current));
}

/** Recognize a blank created on the workspace screen before this editor mounted. */
export function isPristineUntitledDocument(document: SigmaDocument, revision: number): boolean {
  if (revision !== 1 || document.content.length !== 1) return false;
  const baseTitle = document.metadata.title.replace(/[ -][1-9]\d*$/, "");
  if (isDocumentTitleExplicit(baseTitle)) return false;
  // 新しい教材は直前の教材の用紙設定を引き継いで作られる (`applyNewDocumentPageSetup`)。
  // revision 1 = 作ってから一度も保存されていないので、用紙設定は作成時のもので、比べなくてよい。
  const blank = applyNewDocumentPageSetup(
    createBlankDocument(document.metadata.title),
    deriveNewDocumentPageSetup(document),
  );
  return isUntouchedNewDocument({
    ...blank,
    docId: document.docId,
    content: [{ ...blank.content[0], id: document.content[0].id }],
  }, document);
}
