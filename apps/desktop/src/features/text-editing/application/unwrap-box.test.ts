import { describe, expect, it } from "vitest";
import type { SigmaBodyBlock, BoxBlockNode, ParagraphNode, SigmaBlock, SigmaDocument } from "@/features/document";
import { SharedDocument, collectIds } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { unwrapBoxBlock } from "./unwrap-box";

const p = (id: string, text = id): ParagraphNode => ({ id, type: "paragraph", children: [{ type: "text", text }] });
const box = (id: string, blocks: SigmaBlock[], extra?: Partial<BoxBlockNode>): BoxBlockNode =>
  ({ id, type: "boxBlock", styleId: "fancybox", blocks: blocks as SigmaBodyBlock[], ...extra });
const doc = (...content: SigmaBlock[]): SigmaDocument =>
  ({ version: "2.0", docId: "unwrap-fixture", metadata: { title: "Synthetic" }, content, outputProfiles: { student: {}, teacher: {}, answerBook: {} } });

describe("remove the frame only", () => {
  it("lifts the children in authored order without touching their ids or style", () => {
    const formula = { type: "mathInline", id: "formula", tex: "x+1", display: "inline", fontSize: 17 } as const;
    const first = { ...p("a"), children: [formula] };
    const nested = box("b", [p("c")]);
    const before = doc(p("head"), box("box", [first, nested]), p("end"));
    const bytes = JSON.stringify(before);
    const result = unwrapBoxBlock(before, "box");
    expect(result).toEqual({ ok: true, firstBlockId: "a", document: { ...before, content: [before.content[0], first, nested, before.content[2]] } });
    expect(JSON.stringify(before)).toBe(bytes);
    if (!result.ok) return;
    expect(result.document.content[1]).toBe(first);
    expect(result.document.content[2]).toBe(nested);
    expect(parseSigmaDocument(JSON.parse(JSON.stringify(result.document))).content.map(b => b.id)).toEqual(["head", "a", "b", "end"]);
    expect(unwrapBoxBlock(result.document, "box")).toEqual({ ok: false, reason: "not-box" });
  });

  it("keeps both captions and their inline ids on the original anchor id, even when hidden", () => {
    const title = [{ type: "mathInline" as const, id: "caption-math", display: "inline" as const, tex: "x" }];
    const subtitle = [{ type: "text" as const, text: "Subtitle" }];
    const before = doc(box("box", [p("content")], { title, subtitle, frame: { titleVisible: false }, pagination: { break: true } }));
    before.comments = [{ id: "comment", anchor: { type: "inlineMath", blockId: "box", mathInlineId: "caption-math" }, messages: [], createdAt: "2026-12-17T00:00:00.000Z" }];
    const result = unwrapBoxBlock(before, "box");
    expect(result).toMatchObject({ ok: true, firstBlockId: "box", document: { comments: before.comments, content: [
      { id: "box", type: "paragraph", pagination: { break: true }, children: [...title, { type: "text", text: "\n" }, ...subtitle] },
      { id: "content", type: "paragraph" },
    ] } });
  });

  it("keeps an untitled frame's anchor as a plain landmark without reanchoring existing figures", () => {
    const before = doc(box("box", [p("content")]));
    before.comments = [{ id: "comment", anchor: { type: "block", blockId: "box" }, messages: [], createdAt: "2026-12-17T00:00:00.000Z" }];
    const result = unwrapBoxBlock(before, "box");
    expect(result).toMatchObject({ ok: true, firstBlockId: "box", document: { comments: before.comments, content: [
      { id: "box", type: "paragraph", children: [] }, { id: "content" },
    ] } });
  });

  it("moves a manual break and updates only the owner's column start, preserving unrelated widths and breaks", () => {
    const before = doc({
      id: "columns", type: "layoutSection", layout: { columnCount: 2, columnStartIds: ["left", "box"], columnWidths: [3, 2] },
      children: [p("left"), box("box", [p("first"), { ...p("second"), pagination: { break: true } }], { pagination: { break: true } }), p("last")],
    });
    const result = unwrapBoxBlock(before, "box");
    expect(result).toMatchObject({ ok: true, firstBlockId: "first", document: { content: [
      { layout: { columnStartIds: ["left", "first"], columnWidths: [3, 2] }, children: [
        { id: "left" }, { id: "first", pagination: { break: true } }, { id: "second", pagination: { break: true } }, { id: "last" },
      ] },
    ] } });
  });

  it("allows a nested box in a problem's own area, but refuses an illegal child without touching the rest", () => {
    const problem = (id: string, prompt: Extract<SigmaBlock, { type: "problem" }>["prompt"] = []) =>
      ({ type: "problem" as const, id, tags: [], lead: [], prompt, hints: [], solution: [] });
    const safe = doc(problem("problem", [box("inside", [p("a")]), p("b")]));
    expect(unwrapBoxBlock(safe, "inside")).toMatchObject({ ok: true, document: { content: [{ prompt: [p("a"), p("b")] }] } });
    const impossible = doc(problem("problem", [box("inside", [p("a"), problem("child")]), p("b")]));
    expect(unwrapBoxBlock(impossible, "inside")).toEqual({ ok: false, reason: "invalid-parent" });
    expect(unwrapBoxBlock(impossible, "problem")).toEqual({ ok: false, reason: "not-box" });
  });

  it.each([false, true])("keeps a peer's edit on a moved plain child and converges when reopened (title %s)", titled => {
    const original = doc(box("box", [p("edit", "before"), p("keep")], titled ? { title: [{ type: "text", text: "Original title" }] } : undefined));
    const seed = new SharedDocument();
    seed.initialize(JSON.parse(JSON.stringify(original)), { epoch: 1, sharedDocumentId: "00000000-0000-4000-8000-000000000001" });
    const a = new SharedDocument(seed.snapshot()), peer = new SharedDocument(seed.snapshot());
    try {
      const initial = a.project();
      const plan = unwrapBoxBlock(initial as unknown as SigmaDocument, "box");
      expect(plan.ok).toBe(true);
      if (!plan.ok) return;
      const aVector = a.vector(), bVector = peer.vector();
      a.change(initial, plan.document as unknown as ObjectValue);
      const opening = peer.project();
      const next = structuredClone(opening);
      collectIds(next).get("edit")!.children = [{ type: "text", text: "peer changed" }];
      peer.change(opening, next);
      const aDelta = a.difference(aVector), bDelta = peer.difference(bVector);
      a.applyUpdate(bDelta); peer.applyUpdate(aDelta);
      expect(peer.project()).toStrictEqual(a.project());
      expect(parseSigmaDocument(a.project()).content.map(b => b.id)).toEqual(titled ? ["box", "edit", "keep"] : ["edit", "keep"]);
      expect(collectIds(a.project()).get("edit")!.children).toEqual([{ type: "text", text: "peer changed" }]);
      const reopened = new SharedDocument(peer.snapshot());
      try { expect(reopened.project()).toStrictEqual(peer.project()); } finally { reopened.destroy(); }
    } finally { a.destroy(); peer.destroy(); seed.destroy(); }
  });
});
