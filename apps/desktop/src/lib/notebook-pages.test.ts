import { describe, expect, it } from "vitest";
import { ensurePageLayout, type SigmaDocument } from "@/features/document";
import { isInk } from "@/features/drawing";
import { allInkStrokes, createInkLine, eraseInkLine, inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { createBlankDocument } from "./blank-document";
import { appendSheet, convertToSections, notebookSections, setSheetBackground, settleNotebookEdit, splitSheet } from "./notebook";
import { addSheet, addStroke, carryFigures, duplicateSheets, editSelectedPages, joinSheet, moveSheets, ownSheets, removeSheets } from "./notebook-pages";
import { parseSigmaDocument } from "./sigma-doc-schema";

const path = [{ x: 19, y: 60, pressure: .2 }, { x: 219, y: 66, pressure: .7 }];
const text = (id: string, value: string, more: object = {}) => ({ type: "paragraph" as const, id, children: [{ type: "text" as const, text: value }], ...more });
const note = () => parseSigmaDocument({
  ...createBlankDocument("ノート"), content: [
    { type: "paragraph", id: "a", children: [{ type: "text", text: "微分を考える" }, { type: "mathInline", id: "m", display: "inline", tex: "x^2" }] },
    text("b", "次の問題"),
  ],
});
type Pin = Parameters<typeof createInkLine>[4];
const pen = (pin?: Pin) => createInkLine(path, "pen", "#111111", 2, pin);
const tape = () => createInkLine(path, "tape", "#47a098", 16, { type: "formula", mathInlineId: "m", rx: .4, ry: .5 });
const reopen = (doc: unknown) => parseSigmaDocument(JSON.parse(JSON.stringify(doc)));
/** The text blocks of each sheet, and its ID before them. */
const order = (doc: SigmaDocument) => doc.content.map(block => block.id);
const pins = (doc: SigmaDocument) => inkShapes(doc).filter(isInk).map(line => line.props.ink.pin);
const drawn = (doc: SigmaDocument) => inkShapes(doc).map(shape => shape.id);
const only = (id: string) => new Set([id]);

describe("pages of a notebook", () => {
  it("splits, appends, copies with local references, moves and joins independent sheets", () => {
    const split = splitSheet(withInkShapes(note(), [tape()]), "b");
    const [s1, s2] = notebookSections(split);
    const added = reopen(appendSheet(split, s1.id)), blank = notebookSections(added)[1];
    expect(order(added)).toEqual([s1.id, "a", blank.id, s2.id, "b"]);
    const copy = reopen(duplicateSheets(added, only(s1.id))), copied = notebookSections(copy)[1];
    const stroke = inkShapes(copy)[1], paragraph = copy.content.find(block => block.id === copied.firstBlockId);
    if (!isInk(stroke) || paragraph?.type !== "paragraph" || paragraph.children[1].type !== "mathInline") throw Error();
    expect(paragraph.id).not.toBe("a");
    expect(paragraph.children[1].id).not.toBe("m");
    expect(stroke.id).not.toBe(inkShapes(copy)[0].id);
    expect(stroke.props.ink.pin).toEqual({ type: "formula", mathInlineId: paragraph.children[1].id, rx: .4, ry: .5 });
    expect(notebookSections(moveSheets(copy, only(s2.id), blank.id)).map(s => s.id)).toEqual([s1.id, copied.id, s2.id, blank.id]);
    expect(notebookSections(moveSheets(copy, only(s2.id), s1.id)).map(s => s.id)).toEqual([s2.id, s1.id, copied.id, blank.id]);
    expect(moveSheets(copy, only(s2.id))).toBe(copy);
    const joined = reopen(joinSheet(moveSheets(copy, only(s2.id), blank.id), s2.id, 1));
    expect(notebookSections(joined).map(s => s.id)).toEqual([s1.id, copied.id, blank.id]);
    expect(order(joined).slice(-2)).toEqual(["b", blank.id]);
  });
  it("joins a sheet which began with a page break without leaving the break", () => {
    const base = note(), broken = { ...base, content: [base.content[0], { ...base.content[1], pagination: { break: true } }] } as SigmaDocument;
    const split = convertToSections(broken), [s1, s2] = notebookSections(split);
    const joined = reopen(joinSheet(split, s2.id, 1));
    expect(order(joined)).toEqual([s1.id, "a", "b"]);
    expect(joined.content[2]).toEqual(base.content[1]);
  });
  it("gives a new sheet the paper of the sheet before it, and keeps it through saving", () => {
    const first = appendSheet(note()), [s1, s2] = notebookSections(first);
    expect(s2).not.toHaveProperty("background");
    // The desktop app reads these three. The others are papers of the iPad.
    for (const paper of ["lines", "dots", "cornell"] as const) {
      const ruled = setSheetBackground(first, s2.id, paper);
      expect(notebookSections(reopen(appendSheet(ruled))).map(s => s.background)).toEqual([undefined, paper, paper]);
      expect(notebookSections(appendSheet(ruled, s1.id)).map(s => s.background)).toEqual([undefined, undefined, paper]);
    }
  });
  it("removes a sheet with what is on it and leaves the others alone", () => {
    const split = splitSheet(note(), "b"), [s1, s2] = notebookSections(split);
    const onFirst = [tape(), pen({ type: "sheet", sectionId: s1.id, leaf: 0, dx: 0, dy: 0 })];
    const onSecond = [pen({ type: "text", blockId: "b", offset: 1, dx: 0, dy: 0 }), pen({ type: "sheet", sectionId: s2.id, leaf: 0, dx: 0, dy: 0 })];
    const loose = pen(), names = (lines: { id: string }[]) => lines.map(line => line.id);
    const doc = withInkShapes(split, [...onFirst, ...onSecond, loose]);
    const rest = reopen(removeSheets(doc, only(s1.id)));
    expect(order(rest)).toEqual([s2.id, "b"]);
    expect(drawn(rest)).toEqual(names([...onSecond, loose]));
    expect(drawn(removeSheets(doc, only(s2.id), only(loose.id)))).toEqual(names(onFirst));
    // A note never becomes a file without a page.
    const blank = reopen(removeSheets(rest, only(s2.id)));
    expect(blank.content).toMatchObject([{ type: "pageSection" }, { type: "paragraph", children: [] }]);
    expect(notebookSections(blank)[0].id).not.toBe(s2.id);
    expect(drawn(blank)).toEqual([loose.id]);
  });
  it("keeps paper ink visible on the last page of the sheet before when it is joined", () => {
    const doc = appendSheet(note()), [a, b] = notebookSections(doc);
    const written = withInkShapes(doc, [pen({ type: "sheet", sectionId: b.id, leaf: 0, dx: 19, dy: 60 })]);
    expect(pins(reopen(joinSheet(written, b.id, 1)))).toEqual([{ type: "sheet", sectionId: a.id, leaf: 0, dx: 19, dy: 60 }]);
    expect(pins(joinSheet(written, b.id, 3))).toMatchObject([{ sectionId: a.id, leaf: 2 }]);
  });
  it("lets marks follow the text into the new paragraph, back again, and through saving", () => {
    const mark = (offset: number) => createInkLine(path, "highlighter", "#ffce33", 21, { type: "text", blockId: "a", offset, dx: 3, dy: 4 });
    const before = withInkShapes(note(), [mark(1), mark(4)]), split = structuredClone(before), a = split.content[0];
    if (a.type !== "paragraph") throw Error();
    const tail = { type: "paragraph" as const, id: "new", children: [{ type: "text" as const, text: "考える" }, a.children[1]] };
    a.children = [{ type: "text", text: "微分を" }];
    split.content.splice(1, 0, tail);
    const settled = settleNotebookEdit(split, before);
    expect(pins(reopen(settled))).toMatchObject([{ blockId: "a", offset: 1, dx: 3 }, { blockId: "new", offset: 1, dx: 3 }]);
    expect(pins(reopen(settleNotebookEdit({ ...settled, content: before.content }, settled)))).toMatchObject([{ blockId: "a", offset: 1 }, { blockId: "a", offset: 4 }]);
  });
  it("leaves a gap as wide as the eraser between the round ends of a pen", () => {
    const line = createInkLine([{ x: 0, y: 0 }, { x: 100, y: 0 }], "pen", "#111111", 6);
    const [left, right] = eraseInkLine(line, { x: 50, y: 0 }, 5, false).map(s => s.props.points);
    expect(left.at(-1)!.x + 3).toBeCloseTo(45);
    expect(right[0].x - 3).toBeCloseTo(55);
    // Beside the line only the rim of the eraser touches it, and only that is taken away.
    const [near, far] = eraseInkLine(line, { x: 50, y: 7 }, 5, false).map(s => s.props.points);
    expect(far[0].x - near.at(-1)!.x).toBeCloseTo(12);
    expect(eraseInkLine(line, { x: 50, y: 8.1 }, 5, false)).toEqual([line]);
    expect(eraseInkLine(line, { x: 50, y: 0 }, 5, true)).toEqual([]);
  });
});

describe("what is fixed to the paper", () => {
  const figure = (id: string, y: number, more: object = {}) => ({ id, type: "geo", x: 100, y, props: { w: 20, h: 20, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" }, ...more });
  const STRIDE = 1000;
  /** Three sheets of one, two and one pages, each with a figure of its own, and one figure tied to the text. */
  const three = () => {
    const base = note();
    const doc = splitSheet(splitSheet({ ...base, content: [...base.content, text("c", "三枚目")] }, "b"), "c"), [a, b, c] = notebookSections(doc);
    const shapes = [figure("on-a", 10), figure("on-b", 2 * STRIDE + 20), figure("on-c", 3 * STRIDE + 30, { anchor: { type: "page" } }), figure("tied", 40, { anchor: { type: "block", blockId: "c", dy: 0 } })];
    return { doc: reopen(withInkShapes(doc, shapes as never)), a, b, c, places: { pages: new Map([[a.id, 0], [b.id, 1], [c.id, 3]]), count: 4, stride: STRIDE } };
  };
  const at = (doc: SigmaDocument) => Object.fromEntries(inkShapes(doc).map(s => [s.id, s.y]));

  it("duplicates and removes separate papers together, preserving their pins and the paper that follows", () => {
    const base = appendSheet(appendSheet(splitSheet(note(), "b"))), sections = notebookSections(base);
    const places = { pages: new Map(sections.map((s, i) => [s.id, i])), count: 4, stride: STRIDE };
    const selected = new Set([sections[2].id, sections[0].id]);
    const linked = pen({ type: "figure", shapeId: "third", rx: .3, ry: .5 });
    const doc = reopen(withInkShapes(base, [figure("first", 10), tape(), linked, figure("third", 2030), figure("last", 3040)] as never));
    const copied = reopen(editSelectedPages(doc, places, selected, "duplicate"));
    const [, , , firstCopy, thirdCopy, last] = notebookSections(copied);
    expect(last).toEqual(sections[3]);
    expect(thirdCopy.id).not.toBe(sections[2].id);
    const copies = inkShapes(copied).filter(shape => !inkShapes(doc).some(old => old.id === shape.id));
    const [firstFigure, thirdFigure] = copies.filter(shape => !isInk(shape)), [formula, joined] = copies.filter(isInk).map(shape => shape.props.ink.pin);
    expect([firstFigure.y, thirdFigure.y, at(copied).last]).toEqual([3010, 4030, 5040]);
    const block = copied.content.find(b => b.id === firstCopy.firstBlockId);
    expect(formula).toMatchObject({ type: "formula", mathInlineId: block?.type === "paragraph" && block.children[1].type === "mathInline" && block.children[1].id });
    expect(joined).toMatchObject({ type: "figure", shapeId: thirdFigure.id });
    const removed = reopen(editSelectedPages(doc, places, selected, "remove"));
    expect(notebookSections(removed)).toEqual([sections[1], sections[3]]);
    expect(at(removed)).toEqual({ last: 1040 });
    expect(editSelectedPages(doc, places, new Set([...selected, "stale"]), "remove")).toBe(doc);
    // While the paper does not show a sheet yet, nothing is known of what lies on it.
    expect(editSelectedPages(doc, { ...places, pages: new Map([...places.pages].slice(0, 3)) }, selected, "duplicate")).toBe(doc);
  });
  it("copies and removes a sheet of several pages with all of them", () => {
    const { doc, a, b, c, places } = three();
    const copied = editSelectedPages(doc, places, new Set([a.id, b.id]), "duplicate");
    expect(notebookSections(copied).map(s => s.id)).toEqual([a.id, b.id, expect.any(String), expect.any(String), c.id]);
    expect(inkShapes(copied).filter(s => s.id !== "tied").map(s => s.y).sort((m, n) => m - n)).toEqual([10, 2 * STRIDE + 20, 3 * STRIDE + 10, 5 * STRIDE + 20, 6 * STRIDE + 30]);
    expect(at(editSelectedPages(doc, places, new Set([b.id]), "remove"))).toEqual({ "on-a": 10, "on-c": STRIDE + 30, tied: 40 });
  });

  it("has an empty paragraph to hang on where a sheet is added, and nothing else changes", () => {
    const { doc, a, b, c, places } = three();
    const added = reopen(addSheet(doc, b.id)), fresh = notebookSections(added)[2], blank = { type: "paragraph", id: fresh.firstBlockId, children: [] };
    expect(order(added)).toEqual([a.id, "a", b.id, "b", fresh.id, blank.id, c.id, "c"]);
    expect(added.content[5]).toEqual(blank);
    expect(added.content.filter(block => block.id !== fresh.id && block.id !== blank.id)).toEqual(doc.content);
    expect(added.pageLayout).toEqual(doc.pageLayout);
    expect(at(carryFigures(addSheet(doc, b.id), doc, places))).toMatchObject({ "on-b": 2 * STRIDE + 20, "on-c": 4 * STRIDE + 30 });
    // A material without sections gets them, and keeps its text as it is. A board has no pages.
    const [first, last] = notebookSections(addSheet(note()));
    expect(order(addSheet(note())).slice(1, 3)).toEqual(["a", "b"]);
    expect([first.firstBlockId, last.firstBlockId]).toEqual(["a", expect.stringMatching(/^p_/)]);
    const board: SigmaDocument = { ...note(), pageLayout: { ...ensurePageLayout(note()).pageLayout!, preset: "whiteboard" } };
    expect(addSheet(board)).toBe(board);
  });

  describe("and hangs on the text of the sheet before", () => {
    /** An empty sheet between the first and the last, as 1.0 (13) added it, with figures which hang on the text of the first. */
    const strays = () => {
      const doc = splitSheet(note(), "b"), paged = appendSheet(doc, notebookSections(doc)[0].id), [a, blank, b] = notebookSections(paged);
      const tied = (id: string, dy: number, more: object = {}) => figure(id, 60 + dy, { anchor: { type: "block", blockId: "a", dx: 80, dy, line: { index: 0, dy } }, ...more });
      const shapes = [tied("on-a", 200), tied("box", STRIDE + 200), { ...tied("set", STRIDE + 400), type: "group", props: { w: 60, h: 40 } },
        tied("part", STRIDE + 400, { parentId: "set" }), tied("other", STRIDE + 420, { parentId: "set" }), figure("label", 0, { anchor: { type: "shape", shapeId: "box", dx: 5, dy: 30 } }),
        figure("top-b", 2 * STRIDE + 10, { anchor: { type: "block", blockId: "a", dy: 2 * STRIDE - 50 } }), figure("on-b", 2 * STRIDE + 90, { anchor: { type: "block", blockId: "b", dy: 30 } })];
      const made = reopen(withInkShapes(paged, [...shapes, pen({ type: "sheet", sectionId: blank.id, leaf: 0, dx: 19, dy: 60 })] as never));
      // Three lines were added above since: all of them are drawn lower than the file says. Groups are not drawn themselves.
      const lower = 45, drawn = (id: string) => { const s = inkShapes(made).find(shape => shape.id === id); return !s || s.type === "group" ? undefined : id === "label" ? { x: 105, y: STRIDE + 335 } : { x: s.x + 3, y: s.y + (id === "on-b" ? 0 : lower) }; };
      return { doc: made, a, blank, b, places: { pages: new Map([[a.id, 0], [blank.id, 1], [b.id, 2]]), count: 3, stride: STRIDE, drawn }, lower };
    };
    const kept = (doc: SigmaDocument) => inkShapes(doc).filter(s => !isInk(s)).map(s => s.id).sort();
    const all = ["box", "label", "on-a", "on-b", "other", "part", "set", "top-b"];

    it("belongs to the sheet it is seen on, where it is drawn", () => {
      const { doc, a, places, lower } = strays(), owned = reopen(ownSheets(doc, places));
      const anchors = Object.fromEntries(inkShapes(owned).filter(s => !isInk(s)).map(s => [s.id, s.anchor?.type]));
      expect(anchors).toEqual({ "on-a": "block", box: "page", set: "page", part: "page", other: "page", label: "shape", "top-b": "page", "on-b": "block" });
      expect(at(owned)).toMatchObject({ "on-a": 260, box: STRIDE + 260 + lower, set: STRIDE + 460 + lower, part: STRIDE + 460 + lower, other: STRIDE + 480 + lower, "top-b": 2 * STRIDE + 10 + lower, "on-b": 2 * STRIDE + 90 });
      expect(inkShapes(owned).find(s => s.id === "box")!.x).toBe(103);
      expect(ownSheets(owned, places)).toBe(owned);
      // Nothing is known of a figure which is not drawn, or whose text is gone.
      expect(ownSheets(doc, { ...places, drawn: () => undefined })).toBe(doc);
      const orphan = reopen(withInkShapes(doc, [figure("orphan", STRIDE + 5, { anchor: { type: "block", blockId: "gone", dy: 0 } })] as never));
      expect(ownSheets(orphan, { ...places, drawn: () => ({ x: 0, y: STRIDE + 5 }) })).toBe(orphan);
      expect(notebookSections(owned)[0]).toEqual(a);
    });
    it("stays when the sheet before is removed, and goes with its own", () => {
      const { doc, a, blank, b, places, lower } = strays();
      const without = reopen(editSelectedPages(doc, places, new Set([a.id]), "remove"));
      expect(kept(without)).toEqual(all.filter(id => id !== "on-a"));
      expect(at(without)).toMatchObject({ box: 260 + lower, part: 460 + lower, "top-b": STRIDE + 10 + lower });
      expect(pins(without)).toEqual([{ type: "sheet", sectionId: blank.id, leaf: 0, dx: 19, dy: 60 }]);
      expect(kept(reopen(editSelectedPages(doc, places, new Set([blank.id]), "remove")))).toEqual(["on-a", "on-b", "top-b"]);
      expect(kept(reopen(editSelectedPages(doc, places, new Set([b.id]), "remove")))).toEqual(all.filter(id => !["on-b", "top-b"].includes(id)));
    });
    it("moves with its sheet, and not with the one before", () => {
      const { doc, a, blank, b, places, lower } = strays(), owned = ownSheets(doc, places);
      const front = reopen(carryFigures(moveSheets(owned, new Set([blank.id]), a.id), owned, places));
      expect(notebookSections(front).map(s => s.id)).toEqual([blank.id, a.id, b.id]);
      expect(at(front)).toMatchObject({ box: 260 + lower, set: 460 + lower, part: 460 + lower, "top-b": 2 * STRIDE + 10 + lower });
      const back = reopen(carryFigures(moveSheets(owned, new Set([a.id])), owned, places));
      expect(notebookSections(back).map(s => s.id)).toEqual([blank.id, b.id, a.id]);
      expect(at(back)).toMatchObject({ box: 260 + lower, "top-b": STRIDE + 10 + lower });
    });
    it("is copied with its sheet, and not with the one before", () => {
      const { doc, a, blank, places, lower } = strays(), ys = (next: SigmaDocument) => inkShapes(next).filter(s => s.anchor?.type === "page" && !s.parentId && s.type === "geo").map(s => s.y).sort((m, n) => m - n);
      const top = 2 * STRIDE + 10 + lower, box = STRIDE + 260 + lower;
      expect(ys(reopen(editSelectedPages(doc, places, new Set([a.id]), "duplicate")))).toEqual([box + STRIDE, top + STRIDE]);
      expect(ys(reopen(editSelectedPages(doc, places, new Set([blank.id]), "duplicate")))).toEqual([box, box + STRIDE, top + STRIDE]);
    });
    it("does not take the picture of a page for a figure of the page before when it is drawn a hair above the paper", () => {
      const { doc, places } = strays(), first = doc.content.find(block => block.id === "b")!;
      const pictured = reopen(withInkShapes(doc, [figure("pdf", 0, { locked: true, stackLayer: "background", anchor: { type: "block", blockId: first.id, dx: -2, dy: -2 } })] as never));
      expect(ownSheets(pictured, { ...places, drawn: id => id === "pdf" ? { x: 0, y: 2 * STRIDE - .01 } : undefined })).toBe(pictured);
    });
  });

  it("goes with its sheet when the sheets change places", () => {
    const { doc, b, c, places } = three();
    expect(at(carryFigures(moveSheets(doc, only(c.id), b.id), doc, places))).toEqual({ "on-a": 10, "on-b": 3 * STRIDE + 20, "on-c": STRIDE + 30, tied: 40 });
  });
  it("moves several sheets at once, in the order they had, with all that lies on their pages", () => {
    const { doc, a, b, c, places } = three(), ids = (next: SigmaDocument) => notebookSections(next).map(s => s.id);
    const moved = reopen(carryFigures(moveSheets(doc, new Set([c.id, a.id])), doc, places));
    expect(order(moved)).toEqual([b.id, "b", a.id, "a", c.id, "c"]);
    expect(at(moved)).toEqual({ "on-b": STRIDE + 20, "on-a": 2 * STRIDE + 10, "on-c": 3 * STRIDE + 30, tied: 40 });
    expect(ids(moveSheets(doc, new Set([c.id, b.id]), a.id))).toEqual([b.id, c.id, a.id]);
    // Where they are already, or in front of a sheet which is gone or goes with them, nothing changes.
    for (const [chosen, before] of [[[a.id, b.id], c.id], [[b.id, c.id], undefined], [[a.id], "gone"], [[a.id, b.id], b.id], [["gone"], a.id], [[], a.id]] as const) {
      expect(moveSheets(doc, new Set(chosen), before)).toBe(doc);
    }
    // One of them was removed on another device in the meantime.
    expect(ids(moveSheets(doc, new Set([a.id, "gone"])))).toEqual([b.id, c.id, a.id]);
  });
  it("gives a stroke without a place one on its sheet, and leaves it alone from then on", () => {
    const { doc, a, b, c, places } = three(), loose = (y: number) => ({ ...pen(), y });
    const strokes = [loose(70), loose(2 * STRIDE + 80), loose(3 * STRIDE + 90)], written = reopen(withInkShapes(doc, [...inkShapes(doc), ...strokes] as never));
    const moved = reopen(carryFigures(moveSheets(written, new Set([c.id]), b.id), written, places));
    // The first page stays where it is, and so does what is on it.
    expect(pins(moved)).toEqual([undefined, { type: "sheet", sectionId: b.id, leaf: 1, dx: 19, dy: 80 }, { type: "sheet", sectionId: c.id, leaf: 0, dx: 19, dy: 90 }]);
    const [first, ...others] = allInkStrokes(moved), again = { ...places, pages: new Map([[a.id, 0], [c.id, 1], [b.id, 2]]) };
    expect([first, ...others].map(s => s.data)).toEqual(allInkStrokes(written).map(s => s.data));
    const back = carryFigures(moveSheets(moved, new Set([c.id])), moved, again);
    expect(allInkStrokes(back).every((stroke, i) => stroke === allInkStrokes(moved)[i])).toBe(true);
    expect(at(back)).toMatchObject(at(doc));
  });
  it("takes the comments on a part of the paper along", () => {
    const { doc, b, c, places } = three();
    const comment = (id: string, y: number) => ({ id, anchor: { type: "canvasRegion", bounds: { x: 5, y, w: 40, h: 30 } }, status: "open", messages: [], createdAt: "2026-12-23T00:00:00.000Z", updatedAt: "2026-12-23T00:00:00.000Z" });
    const discussed = { ...doc, comments: [comment("on-a", 100), comment("on-b", 2 * STRIDE + 100), comment("on-c", 3 * STRIDE + 100)] } as unknown as SigmaDocument;
    const moved = carryFigures(moveSheets(discussed, new Set([c.id]), b.id), discussed, places);
    expect(moved.comments!.map(({ anchor }) => anchor.type === "canvasRegion" && anchor.bounds.y)).toEqual([100, 3 * STRIDE + 100, STRIDE + 100]);
    expect(moved.comments![0]).toBe(discussed.comments![0]);
  });
  it("makes room for a sheet which is added between", () => {
    const { doc, a, places } = three();
    expect(at(carryFigures(appendSheet(doc, a.id), doc, places))).toMatchObject({ "on-a": 10, "on-b": 3 * STRIDE + 20, "on-c": 4 * STRIDE + 30 });
    expect(at(carryFigures(appendSheet(doc), doc, places))).toEqual(at(doc));
  });
  it("closes the gap of a removed sheet", () => {
    const { doc, b, places } = three();
    expect(at(carryFigures(removeSheets(doc, only(b.id), only("on-b")), doc, places))).toEqual({ "on-a": 10, "on-c": STRIDE + 30, tied: 40 });
  });
  it("stays on the last page of the sheet before when two sheets are joined", () => {
    const { doc, a, b, places } = three();
    expect(at(carryFigures(joinSheet(doc, b.id, 1), doc, places, { joined: b.id }))).toMatchObject({ "on-a": 10, "on-b": STRIDE + 20, "on-c": 2 * STRIDE + 30 });
    expect(at(carryFigures(joinSheet(doc, a.id, 1), doc, places, { joined: a.id }))).toEqual(at(doc));
  });
  it("is copied with its sheet", () => {
    const { doc, b, places } = three();
    const copied = carryFigures(duplicateSheets(doc, only(b.id), new Map([["on-b", 2 * STRIDE]])), doc, places, { added: 2 });
    expect(at(copied)).toMatchObject({ "on-b": 2 * STRIDE + 20, "on-c": 5 * STRIDE + 30 });
    expect(inkShapes(copied).map(s => s.y)).toContain(4 * STRIDE + 20);
  });
  it("leaves the picture of a page where it hangs, whichever page it becomes", () => {
    const { doc, a, b, c } = three();
    const picture = (id: string, blockId: string) => figure(id, 0, { locked: true, stackLayer: "background", anchor: { type: "block", blockId, dx: -2, dy: -2 } });
    const pictured = parseSigmaDocument(withInkShapes(doc, [picture("pdf-1", a.firstBlockId!), picture("pdf-2", b.firstBlockId!)] as never));
    const hangs = (next: SigmaDocument) => inkShapes(next).map(s => s.anchor?.type === "block" && s.anchor.dy);
    for (const next of [moveSheets(pictured, only(a.id), c.id), moveSheets(pictured, only(c.id), b.id), duplicateSheets(pictured, only(a.id)), removeSheets(pictured, only(a.id))]) {
      expect(new Set(hangs(next))).toEqual(new Set([-2]));
    }
  });
  it("drops the break a sheet began with in version 2.0 when it becomes the first one", () => {
    const broken = (id: string) => text(id, id, { pagination: { break: true } });
    const doc = convertToSections(parseSigmaDocument({ ...createBlankDocument("教材"), content: [text("a", "a"), broken("b"), broken("c")] }));
    const [a, b] = notebookSections(doc), breaks = (next: SigmaDocument) => next.content.flatMap(block => block.type === "paragraph" ? [[block.id, block.pagination]] : []);
    const kept = { break: true };
    expect(breaks(moveSheets(doc, only(b.id), a.id))).toEqual([["b", undefined], ["a", undefined], ["c", kept]]);
    expect(breaks(removeSheets(doc, only(a.id)))).toEqual([["b", undefined], ["c", kept]]);
    expect(breaks(removeSheets(doc, only(b.id)))).toEqual([["a", undefined], ["c", kept]]);
    expect(breaks(joinSheet(doc, b.id, 1))).toEqual([["a", undefined], ["b", undefined], ["c", kept]]);
  });
  it("gives ink to the sheet it lies on before the sheets change", () => {
    const { doc, a, b, c, places } = three();
    const ink = (sectionId: string, leaf: number) => pen({ type: "sheet", sectionId, leaf, dx: 19, dy: 60 });
    const written = withInkShapes(doc, [ink(a.id, 0), ink(a.id, 2), ink(a.id, 3), ink(b.id, 1)]);
    expect(pins(ownSheets(written, places))).toMatchObject([
      { sectionId: a.id, leaf: 0 }, { sectionId: b.id, leaf: 1 }, { sectionId: c.id, leaf: 0 }, { sectionId: b.id, leaf: 1 }]);
    expect(ownSheets(doc, places)).toBe(doc);
  });
});

describe("a stroke on top of the others", () => {
  const box = { id: "box", type: "geo", x: 1, y: 2, props: { geo: "rectangle", w: 40, h: 30, fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "m" } };
  /** Without the names of new chunks, which are different each time. */
  const named = (doc: SigmaDocument, before: SigmaDocument) => {
    const known = new Set(before.ink?.chunks.map(c => c.id)), names = (doc.ink?.chunks ?? []).filter(c => !known.has(c.id)).map(c => c.id);
    return names.reduce((json, id, i) => json.replaceAll(id.replace("ink_chunk", ""), `_new_${i}`), JSON.stringify(doc));
  };
  const many = (count: number) => Array.from({ length: count }, () => createInkLine(path.slice(0, 1), "pen", "#111111", 2));
  const notes = {
    "an empty note": note(),
    "a note with strokes": withInkShapes(convertToSections(note()), [pen(), tape()]),
    "a note with a figure on top": withInkShapes(convertToSections(note()), [pen(), box] as never),
    "a full layer": withInkShapes(convertToSections(note()), many(1_000)),
    "a layer of another kind on top": withInkShapes(convertToSections(note()), [pen(), { ...pen(), locked: true }]),
  };
  const lines = {
    "a stroke": pen({ type: "text", blockId: "a", offset: 1, dx: 2, dy: 3 }),
    "a locked stroke": { ...pen(), locked: true },
    "a stroke behind": { ...pen(), stackLayer: "background" as const },
    "a piece left by the eraser": eraseInkLine(pen({ type: "text", blockId: "a", offset: 1, dx: 2, dy: 3 }), { x: 119, y: 63 }, 12, false)[1],
  };
  for (const [where, doc] of Object.entries(notes)) for (const [what, line] of Object.entries(lines)) {
    it(`lies where the last one of all lies: ${what}, ${where}`, () => {
      const next = settleNotebookEdit(withInkShapes(doc, [...inkShapes(doc), line]), doc), added = addStroke(doc, line);
      expect(named(added, doc)).toBe(named(next, doc));
      expect(settleNotebookEdit(added, doc)).toBe(added);
    });
  }
});

describe("a material of version 2.0", () => {
  it("stays 2.0 without sheets of its own when it is read, laid out, edited and saved", () => {
    const [first, second] = note().content;
    const material = reopen({ ...note(), content: [first, { ...second, pagination: { break: true } }] });
    const open = ensurePageLayout(material);
    const edited = settleNotebookEdit({ ...open, content: open.content.slice(0, 1) }, open);
    for (const doc of [material, open, edited, reopen(edited)]) {
      expect(doc.version).toBe("2.0");
      expect(notebookSections(doc)).toEqual([]);
    }
  });
});
