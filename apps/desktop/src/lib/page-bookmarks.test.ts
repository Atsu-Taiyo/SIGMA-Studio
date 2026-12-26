import { describe, expect, it } from "vitest";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { ensurePageLayout, mergeOverlaySnapshot, normalizeOverlaySnapshot, recoverOverlaySnapshot, type SigmaDocument } from "@/features/document";
import { sectionsOf } from "@/features/document/model/page-section";
import { createBlankDocument } from "./blank-document";
import { appendSheet, convertToSections, notebookSections, setSheetBackground, settleNotebookEdit, splitSheet } from "./notebook";
import { createInkLine, inkShapes, withInkShapes } from "./notebook-ink";
import { addSheet, carryFigures, duplicateSheets, editSelectedPages, joinSheet, moveSheets, ownSheets } from "./notebook-pages";
import { addBookmark, bookmarkFor, BOOKMARKS_EXTENSION, bookmarksOf, pageOfBookmark, removeBookmarks, withoutLostBookmarks } from "./page-bookmarks";
import { parseSigmaDocument } from "./sigma-doc-schema";

const LINES = 10;
/** A paragraph as many lines high as `lines` says. Ten of them fill a page. */
const text = (id: string, lines = 1) => ({ type: "paragraph" as const, id, children: [{ type: "text" as const, text: "行".repeat(lines) }] });
const reopen = (doc: unknown) => parseSigmaDocument(JSON.parse(JSON.stringify(doc)));
const note = (content: object[] = [text("a")]) => reopen({ ...createBlankDocument("ノート"), content });
/** A note of four sheets, with a paragraph on each: a, b, c, d. */
const sheets = () => ["b", "c", "d"].reduce((doc, id) => splitSheet(doc, id), note([text("a"), text("b"), text("c"), text("d")]));
/** One section over several pages: twelve paragraphs of three lines each, p0 to p11. */
const long = () => note(Array.from({ length: 12 }, (_, i) => text("p" + i, 3)));

/** Where a note has its pages. */
function lay(doc: SigmaDocument) {
  const pages = new Map<string, number>(), blocks = new Map<string, number>();
  let count = 0;
  for (const run of sectionsOf(convertToSections(doc).content)) {
    pages.set(run.section.id, count);
    let line = 0;
    for (const block of run.blocks) {
      blocks.set(block.id, count + Math.floor(line / LINES));
      line += block.type === "paragraph" ? block.children.map(child => "text" in child ? child.text : "").join("").length || 1 : 1;
    }
    count += Math.max(1, Math.ceil(line / LINES));
  }
  return { places: { pages, count, stride: 1000 }, blocks };
}
const mark = (doc: SigmaDocument, page: number) => { const { places, blocks } = lay(doc); return addBookmark(doc, bookmarkFor(page, places, blocks)!); };
/** The bookmarked pages, from 0. */
const marked = (doc: SigmaDocument) => { const { places, blocks } = lay(doc); return bookmarksOf(doc).map(bookmark => pageOfBookmark(bookmark, places, blocks)); };
const only = (id: string) => new Set([id]);
const change = (doc: SigmaDocument, block: string, lines: number) => ({ ...doc, content: doc.content.map(b => b.id === block ? text(block, lines) : b) }) as SigmaDocument;

describe("bookmarks on the sheets of a note", () => {
  it("stays with its sheet when others are put in, moved, copied and removed before it", () => {
    const doc = mark(sheets(), 2), [a, b, c, d] = notebookSections(doc).map(({ id }) => id);
    expect(bookmarksOf(doc)).toEqual([{ key: c, blocks: ["c"] }]);
    expect(marked(doc)).toEqual([2]);
    expect(marked(addSheet(doc, a))).toEqual([3]);
    expect(marked(moveSheets(doc, only(c), a))).toEqual([0]);
    expect(marked(moveSheets(doc, only(a)))).toEqual([1]);
    expect(marked(moveSheets(doc, only(c)))).toEqual([3]);
    // The copy is another page. It has no bookmark.
    expect(marked(duplicateSheets(doc, only(c)))).toEqual([2]);
    expect(marked(duplicateSheets(doc, new Set([a, b])))).toEqual([4]);
    expect(marked(setSheetBackground(doc, c, "dots"))).toEqual([2]);
    const { places } = lay(doc), act = (id: string, kind: "duplicate" | "remove") => {
      const owned = ownSheets(doc, places);
      return settleNotebookEdit(editSelectedPages(owned, places, only(id), kind), doc);
    };
    expect(marked(act(a, "remove"))).toEqual([1]);
    expect(marked(act(d, "remove"))).toEqual([2]);
    expect(marked(act(b, "duplicate"))).toEqual([3]);
    const owned = ownSheets(doc, places);
    expect(marked(carryFigures(addSheet(owned, b), owned, places))).toEqual([3]);
  });

  it("is gone with its sheet, and back with it: the row is kept for an undo", () => {
    const doc = mark(sheets(), 1), [, b, c] = notebookSections(doc).map(({ id }) => id), { places } = lay(doc);
    const gone = editSelectedPages(doc, places, only(b), "remove");
    // The page which has the number now is another one.
    expect(marked(gone)).toEqual([undefined]);
    expect(notebookSections(gone)[1].id).toBe(c);
    expect(bookmarksOf(gone)).toHaveLength(1);
    // Another device put the sheet back.
    expect(marked({ ...gone, content: doc.content })).toEqual([1]);
    // A copy of the note does without the row, and one which has its page keeps it.
    expect(bookmarksOf(withoutLostBookmarks(gone))).toEqual([]);
    expect(gone.pageLayout?.overlay?.overlaySnapshot?.extensions).toBeDefined();
    expect(withoutLostBookmarks(gone).pageLayout?.overlay?.overlaySnapshot?.extensions).toBeUndefined();
    expect(withoutLostBookmarks(doc)).toBe(doc);
  });

  it("goes with the text of a sheet which is joined to the one before it, and with what is parted from it", () => {
    const doc = mark(change(sheets(), "b", 25), 4), [, , , d] = notebookSections(doc).map(({ id }) => id);
    expect(marked(doc)).toEqual([4]);
    expect(marked(mark(doc, 5))).toEqual([4, 5]);
    // "d" goes on right below "c".
    expect(marked(joinSheet(mark(doc, 5), d, 1))).toEqual([4, 4]);
    const parted = splitSheet(mark(long(), 2), "p7");
    expect(lay(parted).places.count).toBe(5);
    expect(marked(parted)).toEqual([3]);
  });

  it("takes a sheet without a text", () => {
    const doc = mark(appendSheet(sheets()), 4);
    expect(bookmarksOf(doc)).toEqual([{ key: notebookSections(doc)[4].id, blocks: [] }]);
    expect(marked(reopen(doc))).toEqual([4]);
    expect(bookmarksOf(withoutLostBookmarks(doc))).toHaveLength(1);
  });
});

describe("bookmarks on pages of a long text", () => {
  it("goes with most of what begins on the page, not with its first line", () => {
    const doc = mark(long(), 1);
    // Page 2 has the paragraphs 4 to 6: three lines each, the first of them begins with its third line.
    expect(bookmarksOf(doc)).toEqual([{ key: "p4", blocks: ["p4", "p5", "p6"] }]);
    // Two lines less take its first paragraph to the page before, and the bookmark stays with the others.
    const shorter = change(doc, "p0", 1);
    expect(lay(shorter).blocks.get("p4")).toBe(1);
    expect(lay(change(shorter, "p1", 1)).blocks.get("p4")).toBe(0);
    expect(marked(change(shorter, "p1", 1))).toEqual([1]);
    // A page more above it: it is still on what it was on.
    expect(marked(change(doc, "p0", 13))).toEqual([2]);
    expect(marked({ ...doc, content: doc.content.filter(({ id }) => id !== "p4") })).toEqual([1]);
    expect(marked({ ...doc, content: doc.content.filter(({ id }) => !["p4", "p5", "p6"].includes(id)) })).toEqual([undefined]);
  });

  it("names at most five blocks, from the top of the page to its end", () => {
    const { places, blocks } = lay(note(Array.from({ length: 30 }, (_, i) => text("p" + i))));
    expect(bookmarkFor(1, places, blocks)).toEqual({ key: "p10", blocks: ["p10", "p12", "p15", "p17", "p19"] });
    expect(bookmarkFor(0, places, blocks)?.blocks).toEqual(["p0", "p2", "p5", "p7", "p9"]);
  });

  it("counts from the last block above a page on which nothing begins, and stays in its section", () => {
    const doc = splitSheet(note([text("a", 3), text("b", 35), text("c", 3)]), "c"), third = mark(doc, 2);
    expect(bookmarksOf(third)).toEqual([{ key: "b+2", blocks: ["b"], after: 2 }]);
    expect(marked(reopen(third))).toEqual([2]);
    expect(marked(mark(third, 3))).toEqual([2, 3]);
    // "b" has become shorter. The page after it is one of the next sheet, on which there never was a bookmark.
    const shorter = change(third, "b", 9);
    expect(lay(shorter).places.count).toBe(3);
    expect(marked(shorter)).toEqual([1]);
    // Figures can take pages below a sheet without a text.
    const bare = notebookSections(appendSheet(note([])))[0].id, places = { pages: new Map([[bare, 0]]), count: 3 };
    const below = bookmarkFor(2, places, new Map())!;
    expect(below).toEqual({ key: bare + "+2", blocks: [bare], after: 2 });
    expect(pageOfBookmark(below, places, new Map())).toBe(2);
    expect(bookmarkFor(0, { pages: new Map(), count: 1 }, new Map())).toBeUndefined();
  });

  it("knows a material of version 2.0 by the sections it is shown with, also in a copy with another id", () => {
    const broken = note([text("a"), { ...text("b"), pagination: { break: true } }, text("c", 12)]);
    const doc = mark(mark(broken, 1), 2);
    expect(doc.version).toBe("2.0");
    expect(doc.content).toBe(broken.content);
    expect(bookmarksOf(doc)).toEqual([{ key: notebookSections(convertToSections(doc))[1].id, blocks: ["b", "c"] }, { key: "c+1", blocks: ["c"], after: 1 }]);
    expect(marked(doc)).toEqual([1, 2]);
    // The first change of a page gives the note its sections.
    expect(marked(addSheet(convertToSections(doc), notebookSections(convertToSections(doc))[0].id))).toEqual([2, 3]);
    const copy = withoutLostBookmarks({ ...doc, docId: "doc_copy" });
    expect(notebookSections(convertToSections(copy))[1].id).not.toBe(notebookSections(convertToSections(doc))[1].id);
    expect(marked(copy)).toEqual([1, 2]);
  });
});

describe("the rows of bookmarks in the file", () => {
  it("changes nothing else, and leaves nothing behind", () => {
    const line = createInkLine([{ x: 20, y: 40 }, { x: 220, y: 44 }], "pen", "#222222", 3), written = withInkShapes(sheets(), [line]);
    for (const plain of [sheets(), written, note()]) {
      const doc = mark(plain, 0), rows = doc.pageLayout!.overlay!.overlaySnapshot!.extensions![BOOKMARKS_EXTENSION];
      expect(JSON.stringify(rows)).not.toContain('"id"');
      expect(doc.version).toBe(plain.version);
      expect(doc.content).toBe(plain.content);
      expect(doc.ink).toBe(plain.ink);
      expect(inkShapes(doc)).toEqual(inkShapes(plain));
      expect(bookmarksOf(reopen(ensurePageLayout(doc)))).toEqual(bookmarksOf(doc));
      expect(reopen(doc).version).toBe(plain.version);
      const off = removeBookmarks(doc, bookmarksOf(doc).map(({ key }) => key));
      expect(off.pageLayout?.overlay?.overlaySnapshot?.extensions).toBeUndefined();
      expect(removeBookmarks(off, ["other"])).toBe(off);
    }
    const doc = mark(written, 1);
    expect(bookmarksOf(doc)).toBe(bookmarksOf(withInkShapes(doc, [line, { ...line, id: "more" }])));
  });

  it("passes over rows which it cannot read, and keeps them", () => {
    const doc = mark(sheets(), 0), overlay = doc.pageLayout!.overlay!, snapshot = overlay.overlaySnapshot!;
    const rows = { ...snapshot.extensions![BOOKMARKS_EXTENSION] as object, later: { color: "red" }, bad: { blocks: ["a"], after: -1 }, worse: 3, none: null };
    const other = reopen({ ...doc, pageLayout: { ...doc.pageLayout, overlay: { ...overlay, overlaySnapshot: { ...snapshot, extensions: { "vendor.other": { a: 1 }, [BOOKMARKS_EXTENSION]: rows } } } } });
    expect(bookmarksOf(other)).toEqual(bookmarksOf(doc));
    const extensions = removeBookmarks(mark(other, 1), [bookmarksOf(doc)[0].key]).pageLayout!.overlay!.overlaySnapshot!.extensions!;
    expect(Object.keys(extensions[BOOKMARKS_EXTENSION] as object)).toEqual(["later", "bad", "worse", "none", notebookSections(doc)[1].id]);
    expect(extensions["vendor.other"]).toEqual({ a: 1 });
    expect(bookmarksOf(reopen({ ...doc, pageLayout: { ...doc.pageLayout, overlay: { ...overlay, overlaySnapshot: { ...snapshot, extensions: { [BOOKMARKS_EXTENSION]: ["a"] } } } } }))).toEqual([]);
  });

  it("survives the load, the recovery and the merge of the figure layer", () => {
    const plain = sheets(), doc = mark(withInkShapes(plain, []), 1), snapshot = doc.pageLayout!.overlay!.overlaySnapshot!;
    expect(normalizeOverlaySnapshot(snapshot).extensions).toEqual(snapshot.extensions);
    expect(recoverOverlaySnapshot(snapshot).snapshot.extensions).toEqual(snapshot.extensions);
    const base = withInkShapes(plain, []).pageLayout!.overlay!.overlaySnapshot!;
    const box = { id: "box", type: "geo", x: 40, y: 40, props: { w: 100, h: 60, geo: "rectangle", fill: "none", color: "#222222", labelColor: "#222222", dash: "solid", size: "m" } } as const;
    const merged = mergeOverlaySnapshot(base, { ...base, shapes: [box] }, snapshot);
    expect(merged.shapes).toHaveLength(1);
    expect(merged.extensions).toEqual(snapshot.extensions);
  });

  it("keeps the bookmarks which two devices put on and take off at once", () => {
    const start = mark(mark(sheets(), 0), 1), ids = notebookSections(start).map(({ id }) => id);
    const a = new SharedDocument();
    a.initialize(JSON.parse(JSON.stringify(start)) as ObjectValue, { sharedDocumentId: "shared-1", epoch: 1 });
    const b = new SharedDocument(a.snapshot());
    const edit = (replica: SharedDocument, by: (doc: SigmaDocument) => SigmaDocument) => {
      const before = replica.project();
      replica.change(before, JSON.parse(JSON.stringify(by(reopen(before)))) as ObjectValue);
    };
    edit(a, doc => mark(doc, 2));
    edit(a, doc => moveSheets(doc, only(ids[3]), ids[0]));
    edit(b, doc => mark(removeBookmarks(doc, [ids[0]]), 3));
    edit(b, doc => mark(doc, 2));
    const [first, second] = [a.snapshot(), b.snapshot()];
    a.applyUpdate(second);
    b.applyUpdate(first);
    expect(a.project()).toEqual(b.project());
    const both = reopen(a.project());
    expect(notebookSections(both).map(({ id }) => id)).toEqual([ids[3], ids[0], ids[1], ids[2]]);
    // The one on the first sheet was taken off, and the same page marked by both has one row.
    expect(bookmarksOf(both).map(({ key }) => key).sort()).toEqual([ids[1], ids[2], ids[3]].sort());
    expect(marked(both).sort()).toEqual([0, 2, 3]);
  });
});
