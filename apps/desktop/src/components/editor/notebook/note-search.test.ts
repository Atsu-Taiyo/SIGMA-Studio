import { describe, expect, it } from "vitest";
import type { InlineNode, OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";
import { afterReplacing, asOnPaper, findInHandwriting, findInNote, firstFrom, replaceInNote, type HiddenParts, type Hit } from "./note-search";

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
const nothing: HiddenParts = { blocks: new Set(), shapes: new Set() };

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

  it("leaves out what is hidden, and what a proposal has before of which only the result is shown", () => {
    const parts = { blocks: new Set(["a"]), shapes: new Set(["locked", "member"]) };
    expect(said(findInNote(doc, "word", parts))).toEqual(["/b@undefined fixed", "/b@3", "free/p2@4"]);
    expect(said(findInNote(doc, "word", { ...nothing, before: { blockIds: new Set(["b"]), shapeIds: new Set(["free"]) } })))
      .toEqual(["/a@0", "/a@9", "locked/p3@0 fixed", "member/p4@0 fixed"]);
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

  it("is also what was written by hand, which cannot be changed, and lies in its lines however high their letters are", () => {
    const sheet = { text: "word, word word", strokes: Array.from("wordwordword", (_, i) => `s${i}`), at: [0, 1, 2, 3, 6, 7, 8, 9, 11, 12, 13, 14] };
    const written = (hidden = nothing) => findInHandwriting([sheet, { text: "none", strokes: [], at: [] }], "word", hidden);
    expect(written().map(({ blockId, ink, ...hit }) => [blockId, ink!.length, hit])).toEqual(["s0", "s4", "s8"].map(first => [first, 4, { line: 0, fixed: true }]));
    expect(written({ ...nothing, shapes: new Set(["s5"]) }).map(hit => hit.blockId)).toEqual(["s0", "s8"]);
    expect(written({ ...nothing, before: { blockIds: new Set(), shapeIds: new Set(["s0", "s11"]) } }).map(hit => hit.blockId)).toEqual(["s4"]);

    // The first two stand in one line, though the second begins a little higher up, and the third below a line of the body.
    const lines: Record<string, { top: number; left: number; height?: number }> = {
      a: { top: 100, left: 0 }, b: { top: 200, left: 0 }, s0: { top: 153, left: 20, height: 24 }, s4: { top: 150, left: 90, height: 26 }, s8: { top: 210, left: 20, height: 25 } };
    const hits = [...findInNote(note([line("a", "word"), line("b", "word")]), "word", nothing), ...written()], place = (hit: Hit) => lines[hit.blockId];
    const order = asOnPaper(hits, place);
    expect(order.map(hit => hit.blockId)).toEqual(["a", "s0", "s4", "b", "s8"]);
    expect(order[firstFrom(order, note([line("a", "word"), line("b", "word")]), "b", place)].blockId).toBe("b");
    // Nothing is known of one whose strokes were erased meanwhile: it comes last.
    delete lines.s0;
    expect(asOnPaper(hits, place).map(hit => hit.blockId)).toEqual(["a", "s4", "b", "s8", "s0"]);
    expect(replaceInNote(doc, "word", "text", { only: written()[0] })).toBe(doc);
  });

  it("lies in the same order when only few of thousands are looked at", () => {
    // Twenty pages with two columns of fifty lines each, and here and there a line which is not drawn.
    const long = note(Array.from({ length: 2000 }, (_, i) => line(`l${i}`, "word")), [box("beside", [line("p", "word")])]), hits = findInNote(long, "word", nothing);
    let beside = 0, looks = 0;
    const place = ({ blockId, box }: Hit) => {
      looks++;
      const i = Number(blockId.slice(1));
      return box ? { top: beside, left: 0 } : i % 7 === 3 ? null : { top: Math.floor(i / 100) * 1000 + i % 50 * 20, left: 0 };
    };
    const at = (page?: number) => { looks = 0; return { index: asOnPaper(hits, place, page).findIndex(hit => hit.box), looks }; };
    let slowly = 0, quickly = 0;
    for (beside = -10; beside < 20_100; beside += 130) {
      const all = at(), few = at(1000);
      expect(few.index).toBe(all.index);
      slowly += all.looks;
      quickly += few.looks;
    }
    expect(quickly).toBeLessThan(slowly / 5);
  });

  it("goes on from the block which is selected, and from the top again when nothing comes after it", () => {
    const frame = { id: "frame", type: "boxBlock", blocks: [line("in", "none"), line("d", "word")] } as unknown as SigmaBlock;
    const long = note([line("a", "word"), line("b", "none"), frame, line("z", "none")], [box("beside", [line("p1", "word")]), box("low", [line("p2", "word")])]);
    const top: Record<string, number> = { a: 100, b: 200, in: 300, d: 400, z: 600, beside: 200, low: 500 };
    const place = (hit: Hit) => ({ top: top[hit.box ?? hit.blockId], left: 0 }), order = asOnPaper(findInNote(long, "word", nothing), place);
    expect(order.map(hit => hit.box ?? hit.blockId)).toEqual(["a", "beside", "d", "low"]);
    const from = (block: string | null) => { const hit = order[firstFrom(order, long, block, place)]; return hit.box ?? hit.blockId; };
    expect([from(null), from("a"), from("b"), from("in"), from("d"), from("z")]).toEqual(["a", "a", "beside", "d", "d", "a"]);
    // A frame begins with its first line, and what is not in the body is no place to go on from.
    expect([from("frame"), from("p1"), from("gone")]).toEqual(["d", "a", "a"]);
    expect(firstFrom([], long, "a", place)).toBe(0);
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

  it("goes into one of them in every kind of line: a section, an item of a list and what follows it, and the title of a box", () => {
    const own = [{ type: "text", text: "word" }];
    const kinds = note([
      { id: "section", type: "section", title: "word" },
      { id: "list", type: "list", listType: "bullet", items: [{ type: "listItem", id: "item", children: own, continuations: [{ type: "paragraph", id: "more", children: own }] }] },
      { id: "frame", type: "boxBlock", styleId: "frame", title: own, blocks: [line("in", "word")] },
    ] as SigmaBlock[]);
    const hits = findInNote(kinds, "word", nothing), before = JSON.stringify(kinds.content), places = [...before.matchAll(/(?<=")word(?=")/g)].map(({ index }) => index);
    expect(hits.map(hit => hit.blockId)).toEqual(["section", "item", "more", "frame", "in"]);
    expect(hits.map(only => JSON.stringify(replaceInNote(kinds, "word", "text", { only }).content)))
      .toEqual(places.map(at => before.slice(0, at) + "text" + before.slice(at + 4)));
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
