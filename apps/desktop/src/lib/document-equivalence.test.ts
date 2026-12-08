import { describe, expect, it } from "vitest";

import { ensurePageLayout, type SigmaDocument } from "@/features/document";

import { areSigmaDocumentsEquivalent, sigmaDocumentContentFingerprint } from "./document-equivalence";

function documentWith(text: string): SigmaDocument {
  return ensurePageLayout({
    version: "2.0", docId: "document-a", metadata: { title: "指紋", styleUnits: { fontSize: "pt" } },
    content: [{ type: "paragraph", id: "first", children: [{ type: "text", text }] }],
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
  });
}

describe("sigmaDocumentContentFingerprint", () => {
  it("is the same for documents the equivalence calls the same (key order, updatedAt)", () => {
    const document = documentWith("同じ本文");
    const reordered = Object.fromEntries(Object.entries(document).reverse()) as unknown as SigmaDocument;
    const saved = { ...document, updatedAt: "2026-12-08T00:00:00.000Z" };
    expect(areSigmaDocumentsEquivalent(document, reordered)).toBe(true);
    expect(sigmaDocumentContentFingerprint(reordered)).toBe(sigmaDocumentContentFingerprint(document));
    expect(sigmaDocumentContentFingerprint(saved)).toBe(sigmaDocumentContentFingerprint(document));
  });

  it("differs when the content differs, even by one character", () => {
    expect(sigmaDocumentContentFingerprint(documentWith("本文あ"))).not.toBe(sigmaDocumentContentFingerprint(documentWith("本文い")));
  });
});
