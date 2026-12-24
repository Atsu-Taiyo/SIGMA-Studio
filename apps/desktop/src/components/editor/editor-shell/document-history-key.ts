"use client";

import { type SigmaDocument } from "@/features/document";
import { wholeDocumentFingerprint } from "@/lib/whole-document-equivalence";

/** 何十件も覚えておくので、教材の中身の文字列ではなく指紋にする。 */
export function documentHistoryKey(document: SigmaDocument): string {
  return wholeDocumentFingerprint(document);
}
