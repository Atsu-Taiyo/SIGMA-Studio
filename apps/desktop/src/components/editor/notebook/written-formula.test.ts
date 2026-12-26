import { describe, expect, it } from "vitest";
import { ptToPx } from "@/features/document/overlay-text-font";
import { scaleInk } from "@/features/drawing";
import { decodeInkData } from "@/features/drawing/ink-data";
import { createBlankDocument } from "@/lib/blank-document";
import { createInkLine, eraseInkLine, inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { shapesArea } from "./figures";
import { formulaInPlaceOf, saysTheSame, strokesToRead, withFormula, type FormulaMeasure } from "./written-formula";

const line = (x: number, y: number, dx: number, dy: number, color = "#111111", width = 2) =>
  createInkLine([{ x, y, pressure: .4, time: 0 }, { x: x + dx / 2, y: y + dy, pressure: .6, time: 9 }, { x: x + dx, y, pressure: .5, time: 20 }], "pen", color, width);
/** Letters which go up by .7 em and down by .3 em, on a line which is .9 em down in a box of 1.4 em. */
const measure = (widthEm: number): FormulaMeasure => ({
  letters: () => ({ ascentEm: .7, descentEm: .3, widthEm }),
  box: ({ props }) => ({ width: widthEm * ptToPx(props.fontSize!) + 1.4, height: 1.4 * ptToPx(props.fontSize!), baseline: .9 * ptToPx(props.fontSize!) }),
});
/** Where its letters are on the paper. */
const letters = ({ x, y, props }: ReturnType<typeof formulaInPlaceOf>, widthEm: number) => {
  const em = ptToPx(props.fontSize!);
  return { left: x, right: x + widthEm * em, top: y + .2 * em, bottom: y + 1.2 * em };
};
const edges = (strokes: ReturnType<typeof line>[]) => {
  const { left, top, width, height } = shapesArea(strokes)!;
  return { left, top, right: left + width, bottom: top + height };
};

describe("a formula in the place of handwriting", () => {
  it.each([["one which is as high as the writing", 2], ["one which is as wide as the writing", 9]])("covers nothing beside it: %s", (_which, widthEm) => {
    const strokes = [line(100, 200, 60, 50), line(180, 210, 70, 30)], ink = edges(strokes);
    const box = formulaInPlaceOf(strokes, "x^2", measure(widthEm)), drawn = letters(box, widthEm);
    expect(drawn.left).toBe(ink.left);
    expect(drawn.right).toBeLessThanOrEqual(ink.right);
    expect(drawn.top).toBeGreaterThanOrEqual(ink.top);
    expect(drawn.bottom).toBeLessThanOrEqual(ink.bottom);
    expect((drawn.top + drawn.bottom) / 2).toBeCloseTo((ink.top + ink.bottom) / 2, 6);
    // As large as a size of the list allows: with the next one it would be larger than the writing.
    expect(ptToPx(box.props.fontSize!) * 1.4).toBeGreaterThan(Math.min(ink.bottom - ink.top, (ink.right - ink.left) / widthEm));
  });
  it("is as wide as the formula, so that it goes on following it, and is one formula which can be written in", () => {
    const box = formulaInPlaceOf([line(0, 0, 200, 40)], "\\frac{1}{2}", measure(2));
    expect(box.props.w).toBe(Math.ceil(2 * ptToPx(box.props.fontSize!) + 1.4));
    expect(box.props.blocks).toMatchObject([{ type: "paragraph", children: [{ type: "mathInline", tex: "\\frac{1}{2}" }] }]);
    expect(box.props.blocks).toHaveLength(1);
    expect(box.anchor).toBeUndefined();
  });
  it("can be read where the writing is tiny, and stays large where it is huge", () => {
    expect(formulaInPlaceOf([line(0, 0, 9, 4)], "x", measure(1)).props.fontSize).toBe(8);
    const huge = [line(0, 0, 4000, 300)];
    expect(formulaInPlaceOf(huge, "x", measure(1)).props.fontSize).toBe(Math.floor(shapesArea(huge)!.height * .75));
    expect(formulaInPlaceOf([line(0, 0, 9000, 9000)], "x", measure(1)).props.fontSize).toBe(512);
  });
  it("has the color of most of the strokes", () => {
    expect(formulaInPlaceOf([line(0, 0, 40, 40, "#c40000"), line(50, 0, 40, 40, "#1e263b"), line(100, 0, 40, 40, "#1e263b")], "x", measure(1)).props.color).toBe("#1e263b");
  });

  it("goes in and the strokes go out in one change, which leaves the other strokes as they are", () => {
    const [before, a, b, after] = [line(0, 0, 40, 40), line(100, 0, 40, 40), line(150, 0, 40, 40), line(300, 0, 40, 40)];
    const note = withInkShapes(createBlankDocument(), [before, a, b, after]), box = formulaInPlaceOf([a, b], "x", measure(1));
    const next = withFormula(note, [a, b], box);
    expect(inkShapes(next).map(shape => shape.id)).toEqual([before.id, after.id, box.id]);
    const strokes = (doc: typeof note) => doc.ink!.chunks.flatMap(chunk => chunk.strokes);
    expect(strokes(next)).toEqual(strokes(note).filter(({ id }) => id === before.id || id === after.id));
    const read = parseSigmaDocument(JSON.parse(JSON.stringify(next)));
    expect(inkShapes(read).at(-1)).toEqual(box);
  });
});

describe("handwriting which is read as a formula", () => {
  it("is told by where its lines go, wherever its strokes are kept", () => {
    const stroke = line(100, 200, 60, 50), moved = { ...stroke, x: stroke.x + 7, y: stroke.y - 3 };
    const [{ id, data }] = strokesToRead([moved]), read = decodeInkData(data);
    expect(id).toBe(stroke.id);
    expect(read).toEqual({ ok: true, samples: false, roll: false, points: [{ x: 107, y: 197 }, { x: 137, y: 247 }, { x: 167, y: 197 }] });
  });
  it("still says the same in another place, size and color, and no longer when a part of it is gone", () => {
    const a = line(0, 0, 80, 60), b = line(100, 0, 80, 60), more = line(300, 0, 80, 60);
    expect(saysTheSame([a, b], [more, { ...b, x: b.x + 40 }, scaleInk(a, 2, { x: 0, y: 0 })])).toBe(true);
    expect(saysTheSame([a, b], [a, more])).toBe(false);
    const [first, ...rest] = eraseInkLine(createInkLine([0, 20, 40, 60, 80, 100].map(x => ({ x, y: 0 })), "pen", "#111111", 2), { x: 100, y: 0 }, 5, false);
    expect(saysTheSame([{ ...first, props: { ...first.props, points: [...first.props.points, { x: 100, y: 0 }] } }], [first, ...rest])).toBe(false);
  });
});
