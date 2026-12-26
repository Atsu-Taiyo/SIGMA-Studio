import { describe, expect, it } from "vitest";
import { lassoHits } from "@/components/editor/notebook/lasso";
import type { OverlayShape, SigmaDocument } from "@/features/document";
import { isInk, resolveInk, type InkLine } from "@/features/drawing";
import { decodeInkData } from "@/features/drawing/ink-data";
import {
  addInkStrokes, allInkStrokes, createInkLine, createInkStroke, eraseInk, eraseInkLine, expandInkOverlay, foldInkOverlay, forTapeExport, inkShapes, mapInkStrokes, settleInk,
  withBodyShapes, withInkShapes,
} from "@/lib/notebook-ink";
import { createBlankDocument } from "./blank-document";
import { parseSigmaDocument } from "./sigma-doc-schema";
import { tiptapNodesToInlineNodes } from "./tiptap-adapter";
import { placeStrokesOnNewSheet } from "./ink-stash";
import { addStroke } from "@/components/editor/overlay-canvas/ink-overlay";
import { convertToSections, insertInk, settleNotebookEdit } from "./notebook";

/*
 * 編集面の線 (InkLine) と保存される手書き (`ink` のまとまりと `inkLayer` 図形) の行き来。
 * 区間の操作は notebook-sections.test.ts、形と版は sigma-doc-version.test.ts が確かめる。
 */

const path = [{ x: 19, y: 60, pressure: .2 }, { x: 219, y: 66, pressure: .7 }];
const note = () => parseSigmaDocument({
  ...createBlankDocument("ノート"), content: [
    { type: "paragraph", id: "a", children: [{ type: "text", text: "微分を考える" }, { type: "mathInline", id: "m", display: "inline", tex: "x^2" }] },
    { type: "paragraph", id: "b", children: [{ type: "text", text: "次の問題" }] },
  ],
});
const tape = () => createInkLine(path, "tape", "#47a098", 16, { type: "formula", mathInlineId: "m", rx: .4, ry: .5 });
const reopen = (doc: unknown) => parseSigmaDocument(JSON.parse(JSON.stringify(doc)));
const lines = (doc: SigmaDocument) => inkShapes(doc).filter(isInk);
const layers = (doc: SigmaDocument) => (doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).filter((s) => s.type === "inkLayer");
const figure = (id: string): OverlayShape => ({
  id, type: "geo", x: 300, y: 100,
  props: { geo: "rectangle", w: 100, h: 50, fill: "none", color: "#000000", labelColor: "#000000", dash: "solid", size: "m" },
} as OverlayShape);
/** What a line looks like after it is folded and expanded again (its layer and chunk are filled in). */
const plain = (line: OverlayShape) => {
  if (!isInk(line)) return line;
  const ink = { ...line.props.ink };
  delete ink.chunkId;
  delete ink.layerId;
  return { ...line, props: { ...line.props, ink } };
};

describe("handwriting in the editor", () => {
  it("keeps 2.2 even without a template through sections, ink, figures and text", () => {
    const original = { ...note(), version: "2.2" as const };
    const sections = convertToSections(original);
    const inked = addInkStrokes(sections, [createInkStroke(path, "pen", "#222222", 2)]);
    const figures = withBodyShapes(inked, [...inked.pageLayout!.overlay!.overlaySnapshot!.shapes, figure("box")]);
    const written = settleNotebookEdit({ ...figures, content: [...figures.content,
      { type: "paragraph", id: "extra", children: [{ type: "text", text: "追加" }] },
    ] }, figures);
    for (const doc of [sections, inked, figures, written]) {
      expect(doc.version).toBe("2.2");
      expect(reopen(doc).version).toBe("2.2");
    }
    const saved = reopen(written);
    expect(saved.content[0].type).toBe("pageSection");
    expect(saved.content.at(-1)?.id).toBe("extra");
    expect(allInkStrokes(saved)).toEqual(allInkStrokes(inked));
    expect(inkShapes(saved).some(shape => shape.id === "box")).toBe(true);
    expect(settleNotebookEdit({ ...original, content: [] }, original).content).toMatchObject([{ type: "pageSection" }]);
  });

  it("removes a chunk together with its layer when its last stroke is erased, on every path", () => {
    // 不透明度の違う線は別の層になる。
    const two = withInkShapes(note(), [createInkLine(path, "pen", "#111111", 2), { ...createInkLine(path, "pen", "#222222", 2), opacity: 0.5 }]);
    expect(layers(two)).toHaveLength(2);
    const [first] = two.ink!.chunks;
    // 消しゴム (AI・CLI の経路) は線だけを消し、まとまりを空にする。整えで層ごと消える。
    const erased = settleInk(mapInkStrokes(two, (stroke, chunk) => (chunk.id === first.id ? null : stroke)));
    expect(erased.ink!.chunks.map((chunk) => chunk.id)).not.toContain(first.id);
    expect(layers(erased).map((layer) => (layer.props as { chunkId: string }).chunkId)).toEqual(erased.ink!.chunks.map((chunk) => chunk.id));
    const none = settleInk(mapInkStrokes(two, () => null));
    expect(none.ink).toBeUndefined();
    expect(layers(none)).toEqual([]);
    expect(reopen(none).version).toBe("2.1");
  });

  it("stores 100 strokes as ink, keeps the body and the 2.0 original, and opens them as the same lines", () => {
    const doc = note();
    const strokes = Array.from({ length: 100 }, (_, i) => (i % 2 ? tape() : createInkLine(path, "highlighter", "#ffdd00", 12)));
    const result = withInkShapes(doc, strokes);
    expect(result.content).toBe(doc.content);
    expect(reopen(doc).version).toBe("2.0");
    const saved = reopen(result);
    expect(saved.version).toBe("2.1");
    expect(saved.content).toEqual(doc.content);
    expect(saved.ink?.chunks).toHaveLength(1);
    expect(layers(saved)).toHaveLength(1);
    expect(saved.pageLayout?.overlay?.overlaySnapshot?.shapes.some((s) => s.type === "line")).toBe(false);
    expect(lines(saved).map(plain)).toEqual(strokes);
    expect(lines(forTapeExport(saved, "omit"))).toHaveLength(50);
    expect(lines(forTapeExport(saved, "cover"))).toHaveLength(100);
  });

  it("keeps the stored data of a stroke whose points did not change, also after it was placed elsewhere", () => {
    const saved = reopen(withInkShapes(note(), [tape()]));
    const [line] = lines(saved);
    const placed = { ...line, x: line.x + 300, y: line.y - 40 };
    const again = withInkShapes(saved, [placed]);
    expect(again.ink).toEqual(saved.ink);
    expect(withInkShapes(saved, inkShapes(saved)).ink).toEqual(saved.ink);
  });

  it("keeps the path rigid through a line wrap and a page turn", () => {
    const shape = createInkLine(path, "highlighter", "#ffde2e", 8, { type: "text", blockId: "a", offset: 1, dx: 2, dy: -4 });
    const moved = resolveInk(shape, { text: () => ({ x: 40, y: 1540 }), formula: () => undefined, sheet: () => undefined, figure: () => undefined });
    expect(moved).toMatchObject({ id: shape.id, x: 42, y: 1536 });
    expect(moved.props).toBe(shape.props);
  });

  it("splits a stroke at the eraser into strokes whose pins place their own first point", () => {
    const stroke = createInkLine(path, "pen", "#111111", 2, { type: "text", blockId: "a", offset: 1, dx: 2, dy: -4 });
    const pieces = eraseInkLine(stroke, { x: 119, y: 63 }, 8, false);
    expect(pieces).toHaveLength(2);
    expect(pieces[0].id).not.toBe(pieces[1].id);
    const saved = reopen(withInkShapes(note(), pieces));
    const [first, second] = allInkStrokes(saved);
    expect(first.pin).toEqual({ type: "text", blockId: "a", offset: 1, dx: 2, dy: -4 });
    if (second.pin.type !== "text") throw Error();
    const start = pieces[1].props.points[0];
    expect(second.pin.dx).toBeCloseTo(2 + start.x, 5);
    expect(second.pin.dy).toBeCloseTo(-4 + start.y, 5);
    const decoded = decodeInkData(second.data);
    expect(decoded.ok && decoded.points[0].x).toBeCloseTo(stroke.x + start.x, 1);
    expect(decoded.ok && decoded.points[0].time).toBe(0);
    expect(eraseInkLine(stroke, { x: 119, y: 63 }, 8, true)).toEqual([]);
  });

  it("turns the azimuth and the roll the short way round where the eraser cuts", () => {
    const deg = (d: number) => d * Math.PI / 180;
    const points = [
      { x: 0, y: 0, pressure: .5, altitude: 1, azimuth: deg(350), time: 0, roll: deg(350) },
      { x: 100, y: 0, pressure: .5, altitude: 1, azimuth: deg(10), time: 100, roll: deg(10) },
    ];
    const near0 = (angle: number) => Math.min(angle, Math.PI * 2 - angle);
    // The stored strokes (eraseInk) and the lines of the editor (eraseInkLine) cut alike.
    for (const piece of eraseInk(createInkStroke(points, "pen", "#111111", 2), { x: 50, y: 0 }, 4)) {
      const decoded = decodeInkData(piece.data);
      if (!decoded.ok) throw Error();
      const cut = decoded.points[decoded.points[0].x < 50 ? decoded.points.length - 1 : 0];
      expect(near0(cut.azimuth!)).toBeLessThan(deg(6));
      expect(near0(cut.roll!)).toBeLessThan(deg(6));
    }
    const line = createInkLine(points, "pen", "#111111", 2);
    for (const piece of eraseInkLine(line, { x: 50, y: 0 }, 4, false)) {
      const at = piece.props.points[0].x < 1 ? piece.props.points.length - 1 : 0;
      const azimuth = ((piece.props.ink.samples![at * 4 + 2] % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const roll = ((piece.props.ink.roll![at] % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      expect(near0(azimuth)).toBeLessThan(deg(6));
      expect(near0(roll)).toBeLessThan(deg(6));
    }
    // The roll survives folding into the document and opening again.
    const saved = reopen(withInkShapes(note(), [line]));
    const [stored] = allInkStrokes(saved);
    const decoded = decodeInkData(stored.data);
    expect(decoded.ok && decoded.roll).toBe(true);
    expect(lines(saved)[0].props.ink.roll).toHaveLength(2);
  });

  it("shifts a figure pin of an erased piece with the figure's frame", () => {
    const doc = withBodyShapes(note(), [figure("f")]);
    const stroke = createInkLine(path, "pen", "#111111", 2, { type: "figure", shapeId: "f", rx: -0.2, ry: 0 });
    const [, second] = eraseInkLine(stroke, { x: 119, y: 63 }, 8, false);
    const saved = withInkShapes(doc, [figure("f"), second]);
    const [stored] = allInkStrokes(saved);
    if (stored.pin.type !== "figure") throw Error();
    expect(stored.pin.rx).toBeCloseTo(-0.2 + second.props.points[0].x / 100, 5);
  });

  it("puts a stroke written after a figure into a new layer above that figure", () => {
    const first = createInkLine(path, "pen", "#111111", 2);
    const before = withInkShapes(note(), [first, figure("f")]);
    const added = withInkShapes(before, [...inkShapes(before), createInkLine(path, "pen", "#222222", 2)]);
    const order = added.pageLayout!.overlay!.overlaySnapshot!.shapes.map((s) => s.type);
    expect(order).toEqual(["inkLayer", "geo", "inkLayer"]);
    expect(added.ink?.chunks.map((c) => c.strokes.length)).toEqual([1, 1]);
    // The first layer keeps its id and its chunk.
    expect(layers(added)[0]).toEqual(layers(before)[0]);
  });

  it("adds a new stroke to a layer that names the foreground, the place a layer without a name is drawn too", () => {
    // The iPad writes `stackLayer: "foreground"` on its layers; a line written on the PC names none. Both are the foreground.
    const doc = withInkShapes(note(), [createInkLine(path, "pen", "#111111", 2)]);
    const named = withBodyShapes(doc, (doc.pageLayout!.overlay!.overlaySnapshot!.shapes).map((s) => ({ ...s, stackLayer: "foreground" as const })));
    const added = withInkShapes(named, [...inkShapes(named), createInkLine(path, "pen", "#222222", 2)]);
    expect(added.ink?.chunks.map((c) => c.strokes.length)).toEqual([2]);
    expect(layers(added)).toEqual(layers(named));
  });

  it("keeps the layer's group, lock and order, and drops a layer whose strokes were all deleted", () => {
    const doc = withInkShapes(note(), [createInkLine(path, "pen", "#111111", 2), figure("f")]);
    const grouped = inkShapes(doc).map((s) => (isInk(s) ? { ...s, parentId: "g", locked: true } : s));
    const saved = withInkShapes(doc, grouped);
    expect(layers(saved)[0]).toMatchObject({ parentId: "g", locked: true });
    expect(lines(saved)[0]).toMatchObject({ parentId: "g", locked: true });
    const emptied = withInkShapes(saved, inkShapes(saved).filter((s) => !isInk(s)));
    expect(layers(emptied)).toEqual([]);
    expect(emptied.ink).toBeUndefined();
  });

  it("folds what the figure layer returns, and drops the strokes it deleted", () => {
    const doc = withInkShapes(note(), [tape(), createInkLine(path, "pen", "#111111", 2)]);
    const overlay = expandInkOverlay(doc.pageLayout!.overlay!, doc.ink);
    const kept = overlay.overlaySnapshot!.shapes.slice(1);
    const written = foldInkOverlay(withBodyShapes(doc, kept));
    expect(allInkStrokes(written).map((s) => s.brush)).toEqual(["pen"]);
    const plainNote = note();
    expect(foldInkOverlay(plainNote)).toBe(plainNote);
    // A writer which kept the layers folds to the same document.
    expect(foldInkOverlay(doc).ink).toEqual(doc.ink);
  });

  it("does not reuse the index of a missing formula ID in two different paragraphs", () => {
    const formula = () => tiptapNodesToInlineNodes([{ type: "mathInline", attrs: { tex: "a" } }])[0];
    expect(formula()).not.toEqual(formula());
  });

  it("moves a single unmodified stroke with its leading glyph and leaves it on the line if that glyph is removed", () => {
    const highlighter = createInkLine(path, "highlighter", "#ffce33", 21, { type: "text", blockId: "a", offset: 1, dx: 0, dy: 4 });
    const before = withInkShapes(note(), [highlighter]);
    const edited = structuredClone(before);
    const head = edited.content[0];
    if (head.type !== "paragraph" || head.children[0].type !== "text") throw Error();
    head.children[0].text = "ここで微分を考える";
    const updated = settleNotebookEdit(edited, before);
    expect(allInkStrokes(updated)[0]).toMatchObject({ id: highlighter.id, pin: { offset: 4 } });
    expect(allInkStrokes(updated)[0].data).toBe(allInkStrokes(before)[0].data);
  });
});

describe("ink as independent figures", () => {
  it("selects a straight stroke crossing the lasso with both endpoints outside", () => {
    const area = [{ x: 85, y: 10 }, { x: 155, y: 10 }, { x: 155, y: 118 }, { x: 85, y: 118 }];
    expect(lassoHits(area, tape())).toBe(true);
    expect(lassoHits(area, { ...tape(), y: 200 } as InkLine)).toBe(false);
  });

  it("allocates space only for an explicit insert, as an ordinary line", () => {
    const shape = tape();
    const d = withInkShapes(note(), [shape]);
    const inserted = reopen(insertInk(d, new Set([shape.id]), "a", 440));
    expect(inserted.content).toHaveLength(d.content.length + 1);
    expect(inserted.content[0]).toEqual(d.content[0]);
    expect(inserted.content[2]).toEqual(d.content[1]);
    expect(inserted.content[1].spaceAfterPx).toBeGreaterThan(20);
    const [line] = inkShapes(inserted);
    expect(line.anchor).toMatchObject({ type: "block", blockId: inserted.content[1].id });
    expect(isInk(line)).toBe(false);
    expect(inserted.ink).toBeUndefined();
  });
});

describe("strokes kept aside when their page was removed", () => {
  it("go onto a new last page, keeping their offset, and are saved and reopened there", () => {
    const material = parseSigmaDocument({
      ...createBlankDocument("ノート"), version: "2.1",
      content: [{ type: "pageSection", id: "s0" }, { type: "paragraph", id: "a", children: [{ type: "text", text: "一" }] }],
    });
    const kept = [
      { ...createInkStroke(path, "pen", "#111111", 2, { type: "sheet", sectionId: "gone", leaf: 0, dx: 30, dy: 50 }), id: "k1" },
      { ...createInkStroke(path, "pen", "#111111", 2, { type: "figure", shapeId: "gone_shape", rx: 0.5, ry: 0.5 }), id: "k2" },
    ];
    const placed = reopen(placeStrokesOnNewSheet(material, kept));
    const sections = placed.content.filter((block) => block.type === "pageSection").map((block) => block.id);
    expect(sections).toHaveLength(2);
    expect(sections[0]).toBe("s0");
    expect(allInkStrokes(placed).map((stroke) => [stroke.id, stroke.pin])).toEqual([
      ["k1", { type: "sheet", sectionId: sections[1], leaf: 0, dx: 30, dy: 50 }],
      ["k2", { type: "sheet", sectionId: sections[1], leaf: 0, dx: 0, dy: 0 }],
    ]);
    expect(placeStrokesOnNewSheet(material, [])).toBe(material);
  });
});

describe("a stroke on top of the others", () => {
  const pen = (pin?: Parameters<typeof createInkLine>[4]) => createInkLine(path, "pen", "#111111", 2, pin);
  const box = figure("box");
  /** Without the names of new chunks, which are different each time. */
  const named = (doc: SigmaDocument, before: SigmaDocument) => {
    const known = new Set(before.ink?.chunks.map(c => c.id)), names = (doc.ink?.chunks ?? []).filter(c => !known.has(c.id)).map(c => c.id);
    return names.reduce((json, id, i) => json.replaceAll(id.replace("ink_chunk", ""), `_new_${i}`), JSON.stringify(doc));
  };
  const many = (count: number) => Array.from({ length: count }, () => createInkLine(path.slice(0, 1), "pen", "#111111", 2));
  const notes = {
    "an empty note": note(),
    "a note with strokes": withInkShapes(convertToSections(note()), [pen(), tape()]),
    "a note with a figure on top": withInkShapes(convertToSections(note()), [pen(), box]),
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
