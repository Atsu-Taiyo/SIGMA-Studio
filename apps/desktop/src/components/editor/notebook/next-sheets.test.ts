import { describe, expect, it, vi } from "vitest";
import type { OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { settleNotebookEdit, splitSheet, notebookSections } from "@/lib/notebook";
import { createInkLine, withBodyShapes } from "@/lib/notebook-ink";
import { isOnlyShown } from "@/lib/notebook-next-sheets";
import { addSheet, addStroke, removeSheets } from "@/lib/notebook-pages";
import { addBookmark, bookmarksOf } from "@/lib/page-bookmarks";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { NextSheets } from "./next-sheets";

const STRIDE = 1159, HEIGHT = 1123;
const text = (id: string, value: string) => ({ type: "paragraph" as const, id, children: value ? [{ type: "text" as const, text: value }] : [] });
const old = () => parseSigmaDocument({ ...createBlankDocument("ノート"), version: "2.0", content: [text("a", "一枚目"), text("b", "続き")] });
const box = (y: number, value: string, more: object = {}): OverlayShape => ({ id: "t", type: "text", x: 80, y, props: { w: 100, h: 24, blocks: [text("t_p", value)] }, ...more } as unknown as OverlayShape);
const stroke = (y: number, sheet: string, dy = y) => createInkLine([{ x: 100, y }, { x: 160, y: y + 5 }], "pen", "#111111", 2, { type: "sheet", sectionId: sheet, leaf: 0, dx: 100, dy });

/** The editor around the sheets: a note, its changes, and a layout with one page for each section. `figures`: pages made by them. */
function editor(start: SigmaDocument, figures = 1) {
  let note = start, pages: SigmaDocument | undefined;
  const sheets = new NextSheets(() => note), undo: SigmaDocument[] = [];
  const lay = () => {
    const sections = notebookSections(sheets.shown(note));
    sheets.laid = { text: Math.max(1, sections.length), figures, stride: STRIDE, height: HEIGHT, starts: Object.fromEntries(sections.map(({ id }, i) => [id, i])) };
  };
  lay();
  return {
    sheets, lay, undo,
    get note() { return note; },
    get shown() { return sheets.shown(note); },
    /** What a shared note gets of the last change before the rest. */
    get pages() { return pages; },
    /** Pulls up one page more. */
    pull() { sheets.resize(sheets.pages().all + 1); lay(); },
    change(change: (doc: SigmaDocument) => SigmaDocument, { stored = false, layout = true, received = (d: SigmaDocument) => d, ...options }: { stored?: boolean; layout?: boolean; received?: (d: SigmaDocument) => SigmaDocument; pages?: number; derived?: boolean } = {}) {
      const from = stored ? note : sheets.shown(note);
      const taken = sheets.take(settleNotebookEdit(change(from), from), from, { ...options, derived: options.derived || stored });
      pages = taken.pages();
      if (taken.note === note) return false;
      if (!options.derived) undo.push(note);
      note = received(taken.note);
      taken.done(note);
      if (layout) lay();
      return true;
    },
    back() { note = undo.pop()!; lay(); },
  };
}
const starts = (note: SigmaDocument) => notebookSections(note).map(({ id }) => id);
const onlyShown = (note: SigmaDocument) => note.content.filter(isOnlyShown).length;
const withBox = (doc: SigmaDocument, shape: OverlayShape) => withBodyShapes(doc, [...doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [], shape]);
const noBox = (doc: SigmaDocument) => withBodyShapes(doc, []);
/** Hangs on the text of the first page, and lies partly on the next one. */
const across = box(HEIGHT + 20, "字", { anchor: { type: "block", blockId: "b", dx: 0, dy: 900 } });
const reaching: [string, (shown: SigmaDocument) => SigmaDocument][] = [
  ["a figure", shown => withBox(shown, across)],
  ["a stroke", shown => addStroke(shown, createInkLine([{ x: 100, y: HEIGHT - 5 }, { x: 110, y: STRIDE + 5 }], "pen", "#111111", 2, { type: "text", blockId: "b", offset: 0, dx: 0, dy: 900 }))],
  ["a comment", shown => ({ ...shown, comments: [{ id: "c", anchor: { type: "canvasRegion", bounds: { x: 0, y: HEIGHT - 20, w: 50, h: 80 } } }] } as unknown as SigmaDocument)],
];

describe("sheets pulled up below a note", () => {
  it("are none before the paper is laid out", () => {
    const note = old(), sheets = new NextSheets(() => note);
    sheets.resize(3);
    expect(sheets.get()).toEqual([]);
    expect(sheets.at(1)).toBeUndefined();
    expect(sheets.shown(note)).toBe(note);
  });

  it("come one after the other, and go again without a change of the note", () => {
    for (const start of [old(), parseSigmaDocument(splitSheet(old(), "b"))]) {
      const e = editor(start), own = e.sheets.pages().own, told = vi.fn();
      e.sheets.subscribe(told);
      e.pull(); e.pull();
      expect([e.sheets.pages().all, e.sheets.pages().own, onlyShown(e.shown)]).toEqual([own + 2, own, 2]);
      expect(told).toHaveBeenCalledTimes(2);
      // The page of the first one is still laid out when the second has gone.
      e.sheets.resize(own + 1);
      expect([e.sheets.pages().all, e.sheets.pages().own]).toEqual([own + 1, own]);
      e.sheets.resize(own);
      expect([e.sheets.pages().all, e.sheets.pages().own]).toEqual([own, own]);
      e.lay();
      // Never fewer than the note has.
      e.sheets.resize(0);
      expect(e.sheets.pages().all).toBe(own);
      expect(e.note).toBe(start);
      expect(e.shown).toBe(start);
    }
  });

  it("belong to one note", () => {
    let note = old();
    const sheets = new NextSheets(() => note);
    sheets.laid = { text: 1, figures: 1, stride: STRIDE, height: HEIGHT, starts: {} };
    sheets.resize(2);
    expect(sheets.get()).toHaveLength(1);
    note = { ...old(), docId: "another" };
    expect(sheets.get()).toEqual([]);
    expect(sheets.pages().all).toBe(1);
  });

  it("make up for pages which figures alone have made", () => {
    // A figure hangs down to the third page of a note with one page of text.
    const e = editor(old(), 3);
    expect([e.sheets.pages().own, e.sheets.pages().all]).toEqual([3, 3]);
    e.pull();
    // The new sheet is the fourth page, and not the second one, where the text ends.
    expect(e.sheets.pages().all).toBe(4);
    expect(e.sheets.get()).toHaveLength(3);
    expect(e.sheets.pages().own).toBe(3);
    const sheet = e.sheets.at(3)!;
    expect(sheet).toBe(e.sheets.get()[2]);
    e.change(shown => addStroke(shown, stroke(3 * STRIDE + 40, sheet.section, 40)));
    expect(starts(e.note).slice(1)).toEqual(e.sheets.get().map(s => s.section));
    e.sheets.resize(3);
    expect(e.sheets.pages().all).toBe(4);
  });

  it("are written on before they are laid out, one stroke after the other", () => {
    const e = editor(old()), first = e.sheets.at(1)!;
    for (const dy of [40, 90]) {
      expect(e.sheets.at(1)).toBe(first);
      e.change(shown => addStroke(shown, stroke(STRIDE + dy, first.section, dy)), { layout: false });
      // The paper has one page as yet, and the note has two.
      expect([e.sheets.laid!.text, e.sheets.pages().own, e.sheets.pages().all]).toEqual([1, 2, 2]);
    }
    const second = e.sheets.at(2)!;
    e.change(shown => addStroke(shown, stroke(2 * STRIDE + 40, second.section, 40)), { layout: false });
    expect(starts(e.note).slice(1)).toEqual([first.section, second.section]);
    expect([e.sheets.at(1), e.sheets.at(2)]).toEqual([first, second]);
    e.lay();
    expect([e.sheets.pages().own, e.sheets.pages().all, e.sheets.at(1), e.sheets.at(2)]).toEqual([3, 3, first, second]);
  });

  it("are pages of the note once something is on them, and blank again after an undo", () => {
    const e = editor(old());
    e.pull(); e.pull();
    const [first, second] = e.sheets.get();
    e.change(shown => addStroke(shown, stroke(STRIDE + 40, first.section, 40)));
    expect(starts(e.note).slice(1)).toEqual([first.section]);
    expect([e.sheets.pages().own, e.sheets.pages().all, onlyShown(e.shown)]).toEqual([2, 3, 1]);
    e.back();
    expect([e.sheets.pages().own, e.sheets.pages().all, onlyShown(e.shown)]).toEqual([1, 3, 2]);
    // Going up takes away what is blank, and what is written on stays.
    e.change(shown => addStroke(shown, stroke(STRIDE + 40, first.section, 40)));
    e.sheets.resize(1);
    e.lay();
    expect(e.sheets.pages().all).toBe(2);
    expect(e.sheets.get()).toEqual([first]);
    expect(e.sheets.get()).not.toContain(second);
  });

  it("are made up down to a stroke which was written where no page is laid out", () => {
    const e = editor(old());
    expect(e.sheets.at(0)).toBeUndefined();
    const below = e.sheets.at(2)!;
    expect(e.sheets.get()).toHaveLength(2);
    expect(e.sheets.get()[1]).toBe(below);
    // A second stroke, before the paper is laid out.
    expect(e.sheets.at(2)).toBe(below);
    e.change(shown => addStroke(shown, stroke(2 * STRIDE + 40, below.section, 40)), { layout: false });
    e.change(shown => addStroke(shown, stroke(2 * STRIDE + 60, below.section, 60)), { layout: false });
    expect(starts(e.note).slice(1)).toEqual(e.sheets.get().map(s => s.section));
    // Something broken does not add pages without end.
    expect(e.sheets.at(1e9)).toBeUndefined();
  });

  it("come into the note when something reaches them from above", () => {
    for (const [name, change] of reaching) {
      const e = editor(old());
      e.pull(); e.pull();
      e.change(change);
      expect(starts(e.note).slice(1), name).toEqual([e.sheets.get()[0].section]);
      // What follows from a change by itself puts nothing anywhere.
      const other = editor(old());
      other.pull();
      other.change(change, { derived: true });
      expect(starts(other.note), name).toEqual([]);
    }
    // Something which stays on its page, and ends in the gap below it at most.
    const e = editor(old());
    e.pull();
    e.change(shown => addStroke(shown, createInkLine([{ x: 100, y: HEIGHT - 5 }, { x: 110, y: STRIDE - 5 }], "pen", "#111111", 2, { type: "text", blockId: "b", offset: 0, dx: 0, dy: 900 })));
    expect(starts(e.note)).toEqual([]);
  });

  it("does not take in more for a figure which already lies there", () => {
    const e = editor(withBox(old(), across), 2);
    e.pull();
    e.change(shown => withBodyShapes(shown, [...structuredClone(shown.pageLayout!.overlay!.overlaySnapshot!.shapes)]));
    expect(starts(e.note)).toEqual([]);
  });

  it("go again with an empty text box, wherever that hangs", () => {
    for (const hangs of [(paragraph: string) => ({ anchor: { type: "block", blockId: paragraph, dx: 0, dy: 20 } }), () => ({ anchor: { type: "block", blockId: "b", dx: 0, dy: 1100 } }), () => ({})]) {
      for (const laid of [true, false]) {
        const e = editor(old()), before = e.note;
        e.pull();
        // The sheet may be tapped before it is laid out.
        if (laid) e.pull(); else e.sheets.resize(3);
        const [, sheet] = e.sheets.get();
        e.change(shown => withBox(shown, box(2 * STRIDE + 60, "", hangs(sheet.paragraph))));
        expect(starts(e.note)).toHaveLength(3);
        e.change(noBox, { derived: true });
        expect(starts(e.note)).toEqual([]);
        expect(e.note.content).toEqual(before.content);
        // They are still in sight.
        expect(onlyShown(e.shown)).toBe(2);
      }
    }
  });

  it("go again with an empty text box which begins above them, or lies below figures of before", () => {
    // One figure reaches down from the first page. The other lies on the second one, which has no text.
    for (const [figures, y] of [[[], STRIDE - 10], [[across], 2 * STRIDE + 60], [[box(STRIDE + 200, "字")], 2 * STRIDE + 60]] as const) {
      const own = figures.map(figure => ({ ...figure, id: "f" }));
      const e = editor(withBodyShapes(old(), own), 1 + figures.length), before = e.note;
      e.pull();
      e.change(shown => withBox(shown, box(y, "")));
      expect([starts(e.note).length, e.pages]).toEqual([2 + figures.length, undefined]);
      e.change(shown => withBodyShapes(shown, own), { derived: true });
      expect(e.note.content).toEqual(before.content);
    }
  });

  it("stay with a text box in which something was written", () => {
    const e = editor(old());
    e.pull();
    const [sheet] = e.sheets.get();
    e.change(shown => withBox(shown, box(STRIDE + 60, "", { anchor: { type: "block", blockId: sheet.paragraph, dx: 0, dy: 20 } })));
    e.change(shown => withBodyShapes(shown, [box(STRIDE + 60, "字", { anchor: { type: "block", blockId: sheet.paragraph, dx: 0, dy: 20 } })]));
    e.change(noBox);
    expect(starts(e.note).slice(1)).toEqual([sheet.section]);
    // Undone down to the blank sheet. The box of before is forgotten then.
    e.back(); e.back(); e.back();
    expect(starts(e.note)).toEqual([]);
    e.change(shown => ({ ...shown, content: shown.content.map(block => block.id === "a" ? text("a", "直した") as SigmaBlock : block) }));
    expect(e.note.content).toEqual([text("a", "直した"), text("b", "続き")]);
  });

  it("stay with a text box without a letter which has a frame, wherever that hangs", () => {
    for (const hangs of [(paragraph: string) => ({ anchor: { type: "block", blockId: paragraph, dx: 0, dy: 20 } }), () => ({})]) {
      const e = editor(old());
      e.pull();
      const [sheet] = e.sheets.get(), empty = box(STRIDE + 60, "", hangs(sheet.paragraph));
      e.change(shown => withBox(shown, empty));
      e.change(shown => withBodyShapes(shown, [{ ...empty, props: { ...empty.props, dash: "solid" } } as OverlayShape]));
      e.change(noBox);
      expect(starts(e.note).slice(1)).toEqual([sheet.section]);
    }
  });

  it("are pages of the note when the user asks for them", () => {
    const e = editor(old());
    e.pull(); e.pull();
    e.change(note => note, { stored: true, pages: 2 });
    expect(starts(e.note).slice(1)).toEqual([e.sheets.get()[0].section]);
    e.change(noBox, { derived: true });
    expect(starts(e.note)).toHaveLength(2);
    expect(onlyShown(e.shown)).toBe(1);
  });

  it("are pages of the note with a bookmark, and blank again after an undo", () => {
    for (const start of [old(), parseSigmaDocument(splitSheet(old(), "b"))]) {
      const e = editor(start), { own } = e.sheets.pages();
      e.pull(); e.pull();
      const sheet = e.sheets.at(own)!;
      expect(e.change(note => addBookmark(note, { key: sheet.section, blocks: [sheet.paragraph] }), { stored: true, pages: own + 1 })).toBe(true);
      expect(starts(e.note).at(-1)).toBe(sheet.section);
      expect(e.sheets.pages()).toMatchObject({ own: own + 1, all: own + 2 });
      expect(bookmarksOf(e.note)).toHaveLength(1);
      e.back();
      expect(e.note).toBe(start);
      expect(onlyShown(e.shown)).toBe(2);
    }
  });

  it("stay with a bookmark which was put on them while a text box was open there", () => {
    const e = editor(old());
    e.pull();
    const [sheet] = e.sheets.get();
    e.change(shown => withBox(shown, box(STRIDE + 60, "", { anchor: { type: "block", blockId: sheet.paragraph, dx: 0, dy: 20 } })));
    e.change(note => addBookmark(note, { key: sheet.section, blocks: [sheet.paragraph] }), { stored: true });
    e.change(noBox, { derived: true });
    expect(starts(e.note).slice(1)).toEqual([sheet.section]);
    expect(bookmarksOf(e.note)).toHaveLength(1);
  });

  it("stay below the note when its own pages change", () => {
    const e = editor(old());
    e.pull();
    e.change(note => addSheet(note), { stored: true });
    expect(e.sheets.get()).toHaveLength(1);
    expect(e.shown.content.at(-2)?.id).toBe(e.sheets.get()[0].section);
    expect([e.sheets.pages().own, e.sheets.pages().all]).toEqual([2, 3]);
  });

  it("come into a shared note before what is on them, when that is something", () => {
    const e = editor(old());
    e.pull(); e.pull();
    const [first, second] = e.sheets.get();
    e.change(shown => ({ ...shown, content: shown.content.map(block => block.id === "a" ? text("a", "直した") as SigmaBlock : block) }));
    expect(e.pages).toBeUndefined();
    e.change(shown => withBox(shown, box(STRIDE + 60, "", { anchor: { type: "block", blockId: first.paragraph, dx: 0, dy: 20 } })));
    // Nothing is written in the box, and it can still go again with its sheet.
    expect([starts(e.note).length, e.pages]).toEqual([2, undefined]);
    e.back();
    const { pageLayout } = e.note;
    e.change(shown => addStroke(shown, stroke(2 * STRIDE + 40, second.section, 40)));
    expect(starts(e.note).slice(1)).toEqual([first.section, second.section]);
    expect([e.pages!.content, e.pages!.ink, e.pages!.pageLayout]).toEqual([e.note.content, undefined, pageLayout]);
    e.change(shown => addStroke(shown, stroke(2 * STRIDE + 80, second.section, 80)));
    expect(e.pages).toBeUndefined();
    // Pages which were asked for are the whole change.
    e.pull();
    e.change(note => note, { stored: true, pages: 4 });
    expect([starts(e.note).length, e.pages]).toEqual([4, undefined]);
  });

  it("come into a shared note before what reaches them from above", () => {
    for (const [name, change] of reaching) {
      const e = editor(old());
      e.pull(); e.pull();
      const { comments, ink, pageLayout } = e.note;
      e.change(change);
      expect(e.pages?.content, name).toEqual(e.note.content);
      expect([e.pages!.comments, e.pages!.ink, e.pages!.pageLayout], name).toEqual([comments, ink, pageLayout]);
    }
  });

  it("stay the same pages in a shared note of version 2.0, which has them as page breaks", () => {
    // What `for20` of the iPad app makes of a change: no starts of pages.
    const received = (note: SigmaDocument): SigmaDocument => ({ ...note, version: "2.0", content: note.content.flatMap((block, i) =>
      block.type === "pageSection" ? [] : [i > 1 && note.content[i - 1].type === "pageSection" ? { ...block, pagination: { break: true } } as SigmaBlock : block]) });
    const e = editor(old());
    e.pull(); e.pull();
    const [first, second] = e.sheets.get(), seen = starts(e.shown), before = e.note;
    e.change(shown => withBox(shown, box(STRIDE + 60, "", { anchor: { type: "block", blockId: first.paragraph, dx: 0, dy: 20 } })), { received });
    expect(e.note.content.map(({ id }) => id)).toEqual(["a", "b", first.paragraph]);
    // Nothing on the paper has another name now, and there is no page more.
    expect([starts(e.shown), e.sheets.get(), onlyShown(e.shown)]).toEqual([seen, [first, second], 1]);
    expect([e.sheets.pages().own, e.sheets.pages().all]).toEqual([2, 3]);
    // A page of the paper is not written on twice.
    expect(e.sheets.at(1)).toBe(first);
    // Left without a letter.
    e.change(noBox, { derived: true, received });
    expect([e.note.content, onlyShown(e.shown), starts(e.shown)]).toEqual([before.content, 2, seen]);

    // Written in the text of the page, and then in the note above it.
    const write = (id: string, value: string) => (shown: SigmaDocument): SigmaDocument => ({ ...shown, content: shown.content.map(block => block.id === id ? { ...text(id, value), ..."pagination" in block && { pagination: block.pagination } } as SigmaBlock : block) });
    e.change(write(first.paragraph, "次"), { received });
    expect(e.pages!.content.map(({ id }) => id)).toEqual(seen.flatMap((start, i) => [[start, "a", "b"], [start, first.paragraph]][i] ?? []));
    e.change(write("a", "直した"), { received });
    expect(e.note.content).toEqual([text("a", "直した"), text("b", "続き"), { ...text(first.paragraph, "次"), pagination: { break: true } }]);
    expect(e.note.version).toBe("2.0");
    e.sheets.resize(2);
    expect([starts(e.shown), onlyShown(e.shown)]).toEqual([seen.slice(0, 2), 0]);
    // Gone again, with the undo or by the page list.
    e.back(); e.back();
    expect(starts(e.shown)).toEqual(seen.slice(0, 2));
    expect(onlyShown(e.shown)).toBe(1);
  });

  it("does not come back when somebody else removed it from a shared note", () => {
    const e = editor(old());
    e.pull(); e.pull();
    const [first, second] = e.sheets.get();
    e.change(shown => addStroke(shown, stroke(STRIDE + 40, first.section, 40)));
    const before = e.note, told = vi.fn();
    e.sheets.subscribe(told);
    e.sheets.left(before, before);
    expect(told).not.toHaveBeenCalled();
    e.sheets.left(before, removeSheets(before, new Set([first.section])));
    expect(e.sheets.get()).toEqual([second]);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("does not come back when it was removed, or when a shared note gave it another name", () => {
    const e = editor(old());
    e.pull();
    const [sheet] = e.sheets.get();
    e.change(shown => addStroke(shown, stroke(STRIDE + 40, sheet.section, 40)));
    e.change(note => removeSheets(note, new Set([sheet.section])), { stored: true });
    expect(e.sheets.get()).toEqual([]);
    expect(e.sheets.pages().all).toBe(1);

    const shared = editor(old());
    shared.pull();
    const [first] = shared.sheets.get();
    shared.change(shown => addStroke(shown, stroke(STRIDE + 40, first.section, 40)),
      { received: note => ({ ...note, content: note.content.map(block => block.id === first.section ? { ...block, id: "page_section_other" } as SigmaBlock : block) }) });
    expect(shared.sheets.get()).toEqual([]);
    expect(starts(shared.note)).toEqual([expect.any(String), "page_section_other"]);
  });
});
