import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { drawnLineTargets } from "@/components/editor/page-canvas/placed-anchors";
import { ensurePageLayout } from "@/features/document/application/page-layout";
import type { OverlayShape, SigmaDocument } from "@/features/document";
import { requiredSigmaDocVersion } from "@/features/document/model/version";
import { createInkStroke } from "@/lib/notebook-ink";
import { createBlankDocument } from "./blank-document";
import { parseSigmaDocument, recoverSigmaDocument } from "./sigma-doc-schema";

/** 版の決め方 (docs/sigma-doc-schema.md「版の決め方」)。 */
const base = (): SigmaDocument => parseSigmaDocument({
  ...createBlankDocument("版"),
  content: [{ type: "paragraph", id: "a", children: [{ type: "text", text: "本文" }] }],
});
const stroke = () => createInkStroke([{ x: 10, y: 10 }, { x: 40, y: 12 }], "pen", "#222222", 2, { type: "text", blockId: "a", offset: 0, dx: 0, dy: 0 });
const reopen = (doc: unknown) => parseSigmaDocument(JSON.parse(JSON.stringify(doc)));
const rectangle = (id: string, follow?: "text"): OverlayShape => ({
  id, type: "geo", x: 0, y: 0,
  anchor: { type: "block", blockId: "a", dx: 0, dy: 10, ...(follow && { follow }) },
  props: { w: 40, h: 20, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" },
} as OverlayShape);
const withShapes = (doc: SigmaDocument, shapes: OverlayShape[]): SigmaDocument => ({
  ...doc, pageLayout: { ...doc.pageLayout!, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes } } },
});

describe("SigmaDoc version", () => {
  it("keeps a 2.0 document 2.0, byte for byte, through open and save", () => {
    // 固定の 2.0 の入力 (main の保存と同じ形)。正規化した同士ではなく、ファイルの文字列そのものと比べる。
    const raw = readFileSync(new URL("../../tests/fixtures/sigmadoc-2.0/plain.sigma", import.meta.url), "utf8");
    const opened = parseSigmaDocument(JSON.parse(raw));
    expect(requiredSigmaDocVersion(opened)).toBe("2.0");
    expect(JSON.stringify(ensurePageLayout(opened), null, 2) + "\n").toBe(raw);
  });

  it.each([
    ["a section start", (doc: SigmaDocument) => ({ ...doc, content: [{ type: "pageSection", id: "s0" }, ...doc.content] })],
    ["ink", (doc: SigmaDocument) => ({ ...doc, ink: { chunks: [{ id: "chunk_body", strokes: [stroke()] }] } })],
    ["ruled paper", (doc: SigmaDocument) => ({ ...doc, pageLayout: { ...doc.pageLayout!, background: "lines" } })],
    ["a figure that follows its characters", (doc: SigmaDocument) => withShapes(doc, [rectangle("figure", "text")])],
  ] as const)("asks for 2.1 for %s, in the parser and in the save normalization alike", (_, use) => {
    const used = { ...use(base()), version: "2.0" } as SigmaDocument;
    expect(requiredSigmaDocVersion(used)).toBe("2.1");
    expect(ensurePageLayout(used).version).toBe("2.1");
    expect(reopen(used).version).toBe("2.1");
  });

  it.each(["cornell", "halves", "checklist", "staff"] as const)("keeps %s only in 2.2, for the default and for one section", background => {
    const original = base();
    const used = { ...original, pageLayout: { ...original.pageLayout!, background } };
    expect(ensurePageLayout(used).version).toBe("2.2");
    expect(reopen(used)).toMatchObject({ version: "2.2", pageLayout: { background } });
    const content = [{ type: "pageSection" as const, id: "s", background }, ...original.content];
    expect(reopen({ ...original, content })).toMatchObject({ version: "2.2", content });
    for (const input of [used, { ...original, content: [{ type: "pageSection" as const, id: "first" }, ...content] }]) {
      const oldNote = { ...input, version: "2.1" as const };
      const saved = ensurePageLayout(reopen(oldNote));
      expect(saved.version).toBe("2.2");
      expect(saved.content).toEqual(input.content);
      expect(saved.pageLayout?.background).toBe(input.pageLayout?.background);
      const plain = { ...saved, pageLayout: original.pageLayout, content: original.content };
      expect(reopen(plain).version).toBe("2.2");
      expect(ensurePageLayout(plain).version).toBe("2.2");
    }
    expect(original.version).toBe("2.0");
    expect(() => reopen({ ...original, pageLayout: { ...original.pageLayout, background: background + "?" } })).toThrow();
  });

  it("never lowers a 2.1 document to 2.0", () => {
    const doc = { ...base(), version: "2.1" as const };
    expect(requiredSigmaDocVersion(doc)).toBe("2.1");
    expect(reopen(doc).version).toBe("2.1");
    expect(ensurePageLayout(doc).version).toBe("2.1");
  });

  it("places existing figures the same way whatever the version: only a figure that asks to follow its characters does", () => {
    const shapes = [rectangle("old"), rectangle("new", "text")];
    expect([...drawnLineTargets(shapes)]).toEqual(["new"]);
    const inked = { ...withShapes(base(), shapes), ink: { chunks: [{ id: "chunk_body", strokes: [stroke()] }] } };
    // 層を補っても、前からある図形は同じ (補った層は一番上に足すだけ)。
    const reopened = reopen(inked).pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
    expect(reopened.filter((shape) => shape.type !== "inkLayer")).toEqual(shapes);
    expect(reopened.at(-1)).toMatchObject({ type: "inkLayer", props: { chunkId: "chunk_body" } });
  });
});

describe("a document from a newer app", () => {
  it("refuses the trial 2.1 shape with a message, instead of dropping its sections and ink", () => {
    const trial = {
      ...base(), version: "2.1",
      pageLayout: { ...base().pageLayout!, sections: [{ id: "s0", firstBlockId: "a" }] },
    };
    const result = recoverSigmaDocument(trial);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("試験版");
    expect(result.failures[0]).toMatchObject({ code: "trial_format" });
  });

  it("says a newer version of the app is needed, instead of a broken structure", () => {
    const result = recoverSigmaDocument({ ...base(), version: "2.3" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("新しい版");
    expect(result.failures[0]).toMatchObject({ path: "version", code: "newer_version" });
  });
});
