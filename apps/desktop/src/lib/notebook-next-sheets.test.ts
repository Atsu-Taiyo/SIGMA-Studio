import { describe, expect, it } from "vitest";
import type { OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";
import { allInkStrokes, createInkLine, withBodyShapes } from "@/lib/notebook-ink";
import { createBlankDocument } from "./blank-document";
import { convertToSections, notebookSections, setSheetBackground, settleNotebookEdit, splitSheet } from "./notebook";
import { addSheet, addStroke, removeSheets } from "./notebook-pages";
import { addBookmark, bookmarksOf } from "./page-bookmarks";
import { blankSheet, isOnlyShown, putBack, storedNote, takeSheets, whatIsOn, withSheets, type BlankSheet } from "./notebook-next-sheets";
import { parseSigmaDocument } from "./sigma-doc-schema";

const text = (id: string, value: string) => ({ type: "paragraph" as const, id, children: value ? [{ type: "text" as const, text: value }] : [] });
/** A note as an older app made it, without sections. */
const old = () => parseSigmaDocument({ ...createBlankDocument("ノート"), version: "2.0", content: [text("a", "一枚目"), text("b", "続き")] });
const paged = () => parseSigmaDocument(splitSheet(old(), "b"));
const stroke = (sheet: string, dy = 40) => createInkLine([{ x: 100, y: 0 }, { x: 160, y: 5 }], "pen", "#111111", 2, { type: "sheet", sectionId: sheet, leaf: 0, dx: 100, dy });
const box = (id: string, value: string, paragraph?: string): OverlayShape => ({
  id, type: "text", x: 80, y: 2400, ...(paragraph && { anchor: { type: "block", blockId: paragraph, dx: 0, dy: 30 } }),
  props: { w: 100, h: 24, blocks: [text(id + "_p", value)] },
} as unknown as OverlayShape);
const framed = (shape: OverlayShape) => ({ ...shape, props: { ...shape.props, dash: "solid" } }) as OverlayShape;
const withBox = (doc: SigmaDocument, shape: OverlayShape) => withBodyShapes(doc, [...doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [], shape]);
const typed = (doc: SigmaDocument, id: string, value: string): SigmaDocument => ({ ...doc, content: doc.content.map(block => block.id === id ? text(id, value) as SigmaBlock : block) });
const ids = (doc: SigmaDocument) => doc.content.map(block => block.id);
const sheets = (count: number) => Array.from({ length: count }, blankSheet);

/** A change as the editor makes it: of the note which is shown, settled, and taken back into the note. */
function edit(note: SigmaDocument, below: readonly BlankSheet[], change: (shown: SigmaDocument) => SigmaDocument, options: { shown?: number; reached?: number } = {}) {
  const from = withSheets(note, below.slice(0, options.shown ?? below.length));
  return takeSheets(settleNotebookEdit(change(from), from), { from, note, sheets: below, reached: options.reached });
}

describe("sheets below the note", () => {
  it("shows blank sheets at the end, and the note does not know of them", () => {
    const note = paged(), below = sheets(2), before = structuredClone(note), shown = withSheets(note, below);
    expect(ids(shown)).toEqual([...ids(note), ...below.flatMap(s => [s.section, s.paragraph])]);
    expect(shown.content.map(isOnlyShown)).toEqual([...note.content.map(() => false), true, false, true, false]);
    expect(note).toEqual(before);
    expect(storedNote(shown)).toBe(note);
    expect(storedNote(note)).toBe(note);
    // The same note with the same sheets is the same object, and its blocks stay the same ones with other sheets.
    expect(withSheets(note, [...below])).toBe(shown);
    expect(withSheets(note, below.slice(0, 1)).content.at(-1)).toBe(shown.content.at(-3));
    expect(withSheets(note, [])).toBe(note);
    expect(() => parseSigmaDocument(shown)).not.toThrow();
  });

  it("goes on with the paper of the last sheet", () => {
    const note = paged(), [first, last] = notebookSections(note), lined = setSheetBackground(setSheetBackground(note, first.id, "dots"), last.id, "lines");
    const [below] = sheets(1);
    expect(notebookSections(withSheets(lined, [below])).at(-1)).toMatchObject({ id: below.section, background: "lines" });
    expect(notebookSections(withSheets(note, [below])).at(-1)).toEqual({ id: below.section, firstBlockId: below.paragraph });
  });

  it("has no sheets below a whiteboard", () => {
    const board = { ...old(), pageLayout: { ...old().pageLayout!, preset: "whiteboard" as const } };
    expect(withSheets(board, sheets(1))).toBe(board);
  });

  it("leaves the note as it is when nothing was changed", () => {
    for (const note of [old(), paged()]) {
      expect(edit(note, sheets(2), shown => shown)).toBe(note);
      expect(edit(note, sheets(2), shown => ({ ...shown, content: [...shown.content] }))).toBe(note);
    }
  });

  it("takes a change of another page without the sheets below", () => {
    // A note without sections does not get them from being shown with sheets, nor their version.
    for (const note of [old(), paged()]) expect(edit(note, sheets(2), shown => typed(shown, "a", "直した"))).toEqual(typed(note, "a", "直した"));
  });

  it("keeps a sheet with text in it, and those above it", () => {
    for (const note of [old(), paged()]) {
      const below = sheets(3), next = edit(note, below, shown => typed(shown, below[1].paragraph, "書いた"));
      expect(ids(next).slice(-4)).toEqual(below.slice(0, 2).flatMap(s => [s.section, s.paragraph]));
      expect(next.content.some(isOnlyShown)).toBe(false);
      expect(next.version).toBe("2.1");
      expect(() => parseSigmaDocument(next)).not.toThrow();
      // The next change has these as pages of the note, and only the last one below it.
      const again = edit(next, below, shown => typed(shown, "a", "直した"));
      expect(ids(again)).toEqual(ids(next));
      expect(withSheets(next, below).content.map(isOnlyShown).filter(Boolean)).toHaveLength(1);
    }
  });

  it("keeps a sheet with a stroke, a figure, a comment or another paper on it", () => {
    const note = paged(), below = sheets(1), [{ section, paragraph }] = below;
    const changes: ((shown: SigmaDocument) => SigmaDocument)[] = [
      shown => addStroke(shown, stroke(section)),
      shown => withBox(shown, box("t", "", paragraph)),
      shown => withBox(withBox(shown, box("t", "", paragraph)), { ...box("u", ""), anchor: { type: "shape", shapeId: "t", dx: 0, dy: 0 } } as OverlayShape),
      shown => ({ ...shown, comments: [{ id: "c", anchor: { type: "block", blockId: paragraph } }] } as unknown as SigmaDocument),
      shown => setSheetBackground(shown, section, "grid"),
      shown => ({ ...shown, content: [...shown.content, text("new", "")] }),
    ];
    for (const change of changes) expect(notebookSections(edit(note, below, change)).at(-1)?.id).toBe(section);
  });

  it("takes in a sheet which something was written on before it was shown as a page", () => {
    for (const note of [old(), paged()]) {
      const below = sheets(2);
      // The last sheet is still coming up: it is no page of the note which is shown.
      const next = edit(note, below, shown => addStroke(shown, stroke(below[1].section)), { shown: 1 });
      expect(ids(next).slice(-4)).toEqual(below.flatMap(s => [s.section, s.paragraph]));
      expect(allInkStrokes(next)[0].pin).toMatchObject({ type: "sheet", sectionId: below[1].section });
      expect(next.content.some(isOnlyShown)).toBe(false);
    }
  });

  it("keeps the sheets which something reaches from the page above", () => {
    const note = paged(), below = sheets(2), [, last] = notebookSections(note);
    const next = edit(note, below, shown => addStroke(shown, stroke(last.id, 1100)), { reached: 1 });
    expect(ids(next)).toEqual([...ids(note), below[0].section, below[0].paragraph]);
    expect(ids(edit(note, below, shown => addStroke(shown, stroke(last.id, 1100))))).toEqual(ids(note));
  });

  it("makes blank sheets pages of the note when they are asked for", () => {
    for (const note of [old(), paged()]) {
      const below = sheets(3);
      for (const from of [note, withSheets(note, below)]) {
        const next = takeSheets(from, { from, note, sheets: below, reached: 2 });
        expect(ids(next).slice(-4)).toEqual(below.slice(0, 2).flatMap(s => [s.section, s.paragraph]));
        expect(next.content.some(isOnlyShown)).toBe(false);
        expect(() => parseSigmaDocument(next)).not.toThrow();
        // They are there by now.
        expect(takeSheets(next, { from: next, note: next, sheets: below.slice(0, 2), reached: 1 })).toBe(next);
      }
    }
  });

  it("leaves out what is left of a sheet which was removed or joined", () => {
    const note = paged(), below = sheets(2);
    expect(edit(note, below, shown => removeSheets(shown, new Set([below[0].section])))).toBe(note);
    // Its blank paragraph went to the sheet above.
    expect(edit(note, below, shown => ({ ...shown, content: shown.content.filter(block => block.id !== below[0].section) }))).toBe(note);
    // The sheet above one which is written on was removed: it does not come back.
    const next = edit(note, below, shown => typed(removeSheets(shown, new Set([below[0].section])), below[1].paragraph, "書いた"));
    expect(notebookSections(next).map(s => s.id)).toEqual([...notebookSections(note).map(s => s.id), below[1].section]);
  });

  it("takes a whole document which was made of the note itself", () => {
    for (const note of [old(), paged()]) {
      const below = sheets(1), comments = (blockId: string) => [{ id: "c", anchor: { type: "block", blockId } }] as unknown as SigmaDocument["comments"];
      const other = { ...note, comments: comments("a") };
      expect(takeSheets(other, { from: note, note, sheets: below })).toEqual(other);
      const there = takeSheets({ ...note, comments: comments(below[0].paragraph) }, { from: note, note, sheets: below });
      expect(notebookSections(there).at(-1)?.id).toBe(below[0].section);
    }
  });

  it("keeps the sections which a change made or fixed something to", () => {
    const note = old(), below = sheets(1), shown = withSheets(note, below), [first] = notebookSections(shown);
    // A stroke which is fixed to the first sheet needs its start.
    const pinned = edit(note, below, d => addStroke(d, stroke(first.id)));
    expect(notebookSections(pinned).map(s => s.id)).toEqual([first.id]);
    expect(notebookSections(edit(note, below, d => setSheetBackground(d, first.id, "lines")))).toEqual([{ id: first.id, background: "lines", firstBlockId: "a" }]);
    expect(notebookSections(edit(note, below, d => splitSheet(d, "b")))).toHaveLength(2);
    // Another page is added before the sheets which are only shown.
    const added = edit(note, below, d => addSheet(d, first.id));
    expect(notebookSections(added)).toHaveLength(2);
    expect(notebookSections(added).some(s => s.id === below[0].section)).toBe(false);
  });

  it("tells what is on a sheet of the note", () => {
    const note = paged(), below = sheets(1), [sheet] = below;
    const on = (change: (shown: SigmaDocument) => SigmaDocument) => whatIsOn(edit(note, below, change), sheet);
    expect(on(shown => typed(shown, sheet.paragraph, "書いた"))).toBe("something");
    expect(on(shown => addStroke(shown, stroke(sheet.section)))).toBe("something");
    expect(on(shown => withBox(shown, box("t", "", sheet.paragraph)))).toBe("box");
    // Without a letter it can still be something to see, and stays.
    expect(on(shown => withBox(shown, framed(box("t", "", sheet.paragraph))))).toBe("something");
    expect(on(shown => withBox(shown, box("t", "字", sheet.paragraph)))).toBe("something");
    // Only where it lies tells of a figure which hangs on nothing.
    expect(whatIsOn(edit(note, below, shown => withBox(shown, box("t", "字")), { reached: 1 }), sheet)).toBe("nothing");
    expect(whatIsOn(addSheet(note), sheet)).toBe("nothing");
  });

  it("gives back the note as it was when an empty box goes from a sheet", () => {
    for (const note of [old(), paged(), convertToSections(old())]) {
      // The box was put on the second sheet, so the first one came in with it.
      const below = sheets(2), [, sheet] = below;
      const boxed = edit(note, below, shown => withBox(shown, box("t", "", sheet.paragraph)));
      expect(notebookSections(boxed).slice(-2).map(s => s.id)).toEqual(below.map(s => s.section));
      const left = withBodyShapes(boxed, []);
      expect(whatIsOn(left, sheet)).toBe("nothing");
      const back = putBack(left, below, note);
      expect(back).toBe(note);
      // Something else was changed meanwhile: only the sheet goes.
      expect(putBack(typed(left, "a", "直した"), below, note).content.find(block => block.id === "a")).toEqual(text("a", "直した"));
    }
  });

  it("puts the same note back though the overlay was saved in between, and keeps a stroke which was written meanwhile", () => {
    const [sheet] = sheets(1), bare = convertToSections(old()), [first] = ids(bare), note = addStroke(bare, stroke(first));
    const boxed = edit(note, [sheet], shown => withBox(shown, box("t", "", sheet.paragraph)));
    const timed = (doc: SigmaDocument): SigmaDocument => ({ ...doc, updatedAt: "2026-12-24T07:38:29.753Z", pageLayout: { ...doc.pageLayout!, overlay: { ...doc.pageLayout!.overlay!, updatedAt: "2026-12-24T07:38:29.753Z" } } });
    const left = timed(withBodyShapes(boxed, boxed.pageLayout!.overlay!.overlaySnapshot!.shapes.filter(shape => shape.id !== "t")));
    expect(putBack(left, [sheet], note)).toBe(note);

    const more = addStroke(left, stroke(first, 300));
    expect(more.ink!.chunks).toHaveLength(1);
    const back = putBack(more, [sheet], note);
    expect(back.ink!.chunks[0].strokes).toHaveLength(2);
    expect(ids(back)).toEqual(ids(note));
  });

  it("keeps a sheet with a bookmark, and a bookmark put on another page, when an empty box goes", () => {
    for (const note of [old(), paged()]) {
      const [sheet] = sheets(1), boxed = edit(note, [sheet], shown => withBox(shown, box("t", "", sheet.paragraph)));
      const onSheet = withBodyShapes(addBookmark(boxed, { key: sheet.section, blocks: [sheet.paragraph] }), []);
      expect(whatIsOn(onSheet, sheet)).toBe("something");
      const [first] = notebookSections(convertToSections(note)), left = withBodyShapes(addBookmark(boxed, { key: first.id, blocks: ["a"] }), []);
      expect(whatIsOn(left, sheet)).toBe("nothing");
      const back = putBack(left, [sheet], note);
      expect([ids(back), back.version]).toEqual([ids(note), note.version]);
      expect(bookmarksOf(back)).toEqual([{ key: first.id, blocks: ["a"] }]);
    }
  });
});
