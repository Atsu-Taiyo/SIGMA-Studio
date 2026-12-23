import { describe, expect, it } from "vitest";
import type { InlineNode, OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";
import { afterReplacing, asOnPaper, findInNote, replaceInNote, type Hit } from "./note-search";

const line = (id: string, ...children: (string | InlineNode)[]) => ({ id, type: "paragraph",
  children: children.map(child => typeof child === "string" ? { type: "text", text: child } : child) }) as SigmaBlock;
const formula: InlineNode = { id: "f", type: "mathInline", tex: "word", display: "inline" };
const box = (id: string, blocks: SigmaBlock[], more: object = {}) => ({ id, type: "text", x: 0, y: 0, props: { w: 100, h: 30, blocks }, ...more }) as unknown as OverlayShape;
const note = (content: SigmaBlock[], shapes: OverlayShape[] = []) => ({
  version: "2.1", docId: "note", content, pageLayout: { overlay: { overlaySnapshot: { version: 1, assets: {}, shapes } } },
}) as unknown as SigmaDocument;
const shapes = (doc: SigmaDocument) => doc.pageLayout!.overlay!.overlaySnapshot!.shapes;
const words = (blocks: unknown) => (blocks as { children: { text?: string; tex?: string }[] }[]).map(b => b.children.map(c => c.text ?? c.tex).join("|"));
const said = (hits: readonly Hit[]) => hits.map(hit => `${hit.box ?? ""}/${hit.blockId}@${hit.offset}${hit.fixed ? " fixed" : ""}`);
const nothing = { blocks: new Set<string>() };

const doc = note([line("a", "word and word"), line("b", "a ", formula, " word")], [
  box("free", [line("p1", "none"), line("p2", "one word")]), box("locked", [line("p3", "word")], { locked: true }), box("member", [line("p4", "word")], { parentId: "locked" }),
]);

describe("what is found in a note", () => {
  it("has every place, also those which cannot be changed", () => {
    expect(said(findInNote(doc, "word", nothing))).toEqual(["/a@0", "/a@9", "/b@undefined fixed", "/b@3",
      "free/p2@4", "locked/p3@0 fixed", "member/p4@0 fixed"]);
    expect(findInNote(doc, "word", nothing)[4]).toMatchObject({ line: 1 });
    expect(findInNote(doc, "", nothing)).toEqual([]);
  });

  it("leaves out what is hidden", () => {
    expect(said(findInNote(doc, "word", { blocks: new Set(["a"]), shapes: new Set(["locked", "member"]) }))).toEqual(["/b@undefined fixed", "/b@3", "free/p2@4"]);
  });

  it("is gone through as it lies on the paper, a box before the lines which begin below it", () => {
    const hits = findInNote(doc, "word", nothing), top: Record<string, number> = { a: 100, b: 200, free: 150, locked: 150, member: 900 };
    const left: Record<string, number> = { free: 300, locked: 20 };
    const place = (hit: Hit) => ({ top: top[hit.box ?? hit.blockId], left: left[hit.box ?? ""] ?? 0 });
    expect(asOnPaper(hits, place).map(hit => hit.box ?? hit.blockId)).toEqual(["a", "a", "locked", "free", "b", "b", "member"]);
    // The second column of the body begins higher up. Its lines stay behind those of the first.
    top.b = 40;
    expect(asOnPaper(hits, place).map(hit => hit.box ?? hit.blockId)).toEqual(["a", "a", "b", "b", "locked", "free", "member"]);
  });
});

describe("other words in their place", () => {
  it("goes into one of them, and all else is the same as before", () => {
    const [, second, , , inBox] = findInNote(doc, "word", nothing);
    const body = replaceInNote(doc, "word", "text", { only: second });
    expect(words(body.content)).toEqual(["word and text", "a |word| word"]);
    expect(body.content[1]).toBe(doc.content[1]);
    expect(shapes(body)).toBe(shapes(doc));
    const boxed = replaceInNote(doc, "word", "text", { only: inBox });
    expect(boxed.content).toBe(doc.content);
    expect(words((shapes(boxed)[0].props as { blocks?: unknown }).blocks)).toEqual(["none", "one text"]);
    expect(shapes(boxed)[1]).toBe(shapes(doc)[1]);
    expect(replaceInNote(doc, "word", "text", { only: findInNote(doc, "word", nothing)[2] })).toBe(doc);
  });

  it("goes into all which can be changed: neither formulas, nor locked boxes, nor what is hidden", () => {
    const all = replaceInNote(doc, "word", "text");
    expect(words(all.content)).toEqual(["text and text", "a |word| text"]);
    expect(words((shapes(all)[0].props as { blocks?: unknown }).blocks)).toEqual(["none", "one text"]);
    expect(shapes(all).slice(1)).toEqual(shapes(doc).slice(1));
    const shown = replaceInNote(doc, "word", "text", { hidden: { blocks: new Set(["a"]), shapes: new Set(["free"]) } });
    expect(shown.content[0]).toBe(doc.content[0]);
    expect(shapes(shown)).toBe(shapes(doc));
    expect(replaceInNote(doc, "missing", "text")).toBe(doc);
  });

  it("goes on with the next one which can be changed, wherever that is then", () => {
    const hits = findInNote(doc, "word", nothing), next = (at: number, by: string) => afterReplacing(hits, hits[at], "word", by);
    // In the same line it has moved by what the words are longer.
    expect(next(0, "longer")).toMatchObject({ hit: { blockId: "a", offset: 11 }, index: 0 });
    expect(next(1, "x")).toMatchObject({ hit: { blockId: "b", offset: 3 }, index: 2 });
    // After the last one it begins again.
    expect(next(4, "x")).toMatchObject({ hit: { blockId: "a", offset: 0 }, index: 0 });
    expect(afterReplacing([hits[0], hits[2]], hits[0], "word", "x")).toBeUndefined();
    // They are found there.
    const after = replaceInNote(doc, "word", "longer", { only: hits[0] });
    expect(said(findInNote(after, "word", nothing))[0]).toBe("/a@11");
  });
});
