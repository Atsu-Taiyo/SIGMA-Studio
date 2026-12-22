import { describe, expect, it } from "vitest";

import { ensurePageLayout } from "@/features/document/application/page-layout";
import type { SigmaDocument } from "@/features/document";
import { requiredSigmaDocVersion } from "@/features/document/model/version";
import { createInkStroke, withInkShapes } from "@/lib/notebook-ink";
import { createBlankDocument } from "./blank-document";
import { parseSigmaDocument, recoverSigmaDocument } from "./sigma-doc-schema";

const base = (): SigmaDocument => parseSigmaDocument({
  ...createBlankDocument("版"),
  content: [{ type: "paragraph", id: "a", children: [{ type: "text", text: "本文" }] }],
});
const stroke = () => createInkStroke([{ x: 10, y: 10 }, { x: 40, y: 12 }], "pen", "#222222", 2);
const reopen = (doc: unknown) => parseSigmaDocument(JSON.parse(JSON.stringify(doc)));

describe("SigmaDoc version", () => {
  it("keeps a 2.0 document 2.0, byte for byte, through open and the save normalization", () => {
    const doc = base();
    expect(doc.version).toBe("2.0");
    const saved = ensurePageLayout(reopen(doc));
    expect(JSON.stringify(saved)).toBe(JSON.stringify(ensurePageLayout(doc)));
    expect(saved.version).toBe("2.0");
  });

  it("asks for 2.1 when ruled paper is used, since 2.0 readers refuse the background", () => {
    const ruled = { ...base(), pageLayout: { ...base().pageLayout!, background: "lines" as const } };
    expect(requiredSigmaDocVersion(ruled)).toBe("2.1");
    expect(ensurePageLayout(ruled).version).toBe("2.1");
    expect(reopen(ruled).version).toBe("2.1");
  });

  it("asks for 2.1 for ink in the save normalization as well as in the parser", () => {
    const inked = { ...withInkShapes(base(), [stroke()]), version: "2.0" as const };
    expect(requiredSigmaDocVersion(inked)).toBe("2.1");
    expect(ensurePageLayout(inked).version).toBe("2.1");
    expect(reopen(inked).version).toBe("2.1");
  });

  it("never lowers a 2.1 document to 2.0", () => {
    const doc = { ...base(), version: "2.1" as const };
    expect(requiredSigmaDocVersion(doc)).toBe("2.1");
    expect(reopen(doc).version).toBe("2.1");
    expect(ensurePageLayout(doc).version).toBe("2.1");
  });
});

describe("a document from a newer app", () => {
  it("says a newer version of the app is needed, instead of a broken structure", () => {
    const result = recoverSigmaDocument({ ...base(), version: "2.2" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("新しい版");
    expect(result.error).toContain("2.2");
    expect(result.failures[0]).toMatchObject({ path: "version", code: "newer_version" });
  });

  it("still reports an unknown older or malformed version as a broken structure", () => {
    for (const version of ["1.0", "two", 2.1]) {
      const result = recoverSigmaDocument({ ...base(), version });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.failures[0]?.code).not.toBe("newer_version");
    }
  });
});
