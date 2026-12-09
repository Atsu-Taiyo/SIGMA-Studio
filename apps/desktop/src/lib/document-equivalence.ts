import { pruneUnusedDocumentOverlayAssets, type SigmaDocument } from "@/features/document";
import { cyrb53 } from "@/lib/string-hash";
import { areStructurallyEqual, canonicalizeStructuralValue } from "@/lib/structural-equality";

/**
 * 「教材の中身が変わったか」を判定するときに見る値。
 *
 * `updatedAt` のような保存のたびに動く記録用フィールドは **意図的に含めない**。保存経路は
 * `documentRef.current` そのものではなく `{...doc, updatedAt: now}` という別コピーを書き、その
 * コピーを `lastSaved`/`lastSynced` として覚える。`updatedAt` を内容差分として数えると
 * 「保存直後の文書が必ず変更済み」になり、3-wayマージが常にメタ競合で失敗していた。
 */
export function comparableDocumentValue(document: SigmaDocument): unknown {
  const canonical = pruneUnusedDocumentOverlayAssets(document);
  return {
    version: document.version,
    docId: document.docId,
    metadata: document.metadata,
    content: document.content,
    comments: document.comments,
    outputProfiles: document.outputProfiles,
    pageLayout: canonical.pageLayout,
  };
}

/** 内容として同じ教材か (キー順と `updatedAt` などの記録用フィールドは無視する)。 */
export function areSigmaDocumentsEquivalent(left: SigmaDocument, right: SigmaDocument): boolean {
  return areStructurallyEqual(comparableDocumentValue(left), comparableDocumentValue(right));
}

/**
 * 教材の中身の指紋。`areSigmaDocumentsEquivalent` が同じとみなす 2 つの教材は同じ指紋になる (キー順・`updatedAt`・
 * 使われていない overlay の素材は見ない)。プロセスをまたいで「読んだ版が、あのとき書いた版そのものか」を
 * 確かめるために使う (main が書いた版を、レンダラが読んだ版と比べる)。種を変えた 2 本の 53 bit ハッシュで、
 * 暗号学的な強さは持たない。
 */
export function sigmaDocumentContentFingerprint(document: SigmaDocument): string {
  const text = JSON.stringify(canonicalizeStructuralValue(comparableDocumentValue(document)));
  return `${cyrb53(text, 0)}.${cyrb53(text, 1)}`;
}
