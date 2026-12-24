import { describe, expect, it } from "vitest";
import type { InkStyle, OverlayShape } from "@/features/document";
import { createInkLine } from "@/lib/notebook-ink";
import { buildInsertShape } from "../overlay-canvas/shapes/create-shape";
import { figureArea, type Figure } from "./figures";
import { ERASABLE, type Erasable } from "./ink-preferences";
import { eraseAll, kindsOn, pageOf } from "./page-eraser";

const PAGE = 1123, STRIDE = PAGE + 24;
const area = (top: number, height = 10) => ({ left: 0, top, width: 10, height });
const make = (command: Parameters<typeof buildInsertShape>[0]["command"], y = 100) =>
  buildInsertShape({ kind: "insert", command } as Parameters<typeof buildInsertShape>[0], { x: 100, y }, { x: 200, y: y + 60 }, command + y)! as Figure;
const stroke = (brush: InkStyle["brush"], y = 100) => createInkLine([{ x: 0, y }, { x: 40, y: y + 4 }], brush, "#1e263b", 2);
const only = (...kinds: Erasable[]) => Object.fromEntries(ERASABLE.map(kind => [kind, kinds.includes(kind)])) as Record<Erasable, boolean>;
const everywhere = () => true;

describe("the page on which something is seen", () => {
  it("is the one with its middle, from edge to edge", () => {
    expect([area(0), area(PAGE - 10), area(STRIDE), area(2 * STRIDE + 500)].map(a => pageOf(a, STRIDE, 3))).toEqual([0, 0, 1, 2]);
  });
  it("is one only for what reaches over two of them", () => {
    expect(pageOf(area(STRIDE - 100, 160), STRIDE, 3)).toBe(0);
    expect(pageOf(area(STRIDE - 60, 160), STRIDE, 3)).toBe(1);
  });
  it("is the first or the last one for what lies beyond them", () => {
    expect([pageOf(area(-300), STRIDE, 3), pageOf(area(9 * STRIDE), STRIDE, 3), pageOf(area(500), STRIDE, 1)]).toEqual([0, 2, 0]);
  });
});

describe("everything of a page at once", () => {
  const brushes = ["pen", "fountain", "pencil", "highlighter", "tape"] as const, kinds: Record<typeof brushes[number], Erasable> = { pen: "pen", fountain: "pen", pencil: "pencil", highlighter: "highlighter", tape: "tape" };
  const ink = brushes.map(brush => stroke(brush)), figures = [make("rectangle"), make("line"), make("arrow"), make("arc"), make("sphere")];

  it.each(ERASABLE)("takes the kind “%s” when only this one is on, and leaves only it when only this one is off", kind => {
    const mine = (id: string) => ink.some(s => s.id === id && kinds[s.props.ink.brush as typeof brushes[number]] === kind);
    const on = eraseAll(ink, figures, only(kind), everywhere), off = eraseAll(ink, figures, only(...ERASABLE.filter(k => k !== kind)), everywhere);
    expect([...on.rest.keys()]).toEqual(ink.map(s => s.id).filter(mine));
    expect([...off.rest.keys()]).toEqual(ink.map(s => s.id).filter(id => !mine(id)));
    expect([on.cuts.length, off.cuts.length]).toEqual(kind === "shape" ? [figures.length, 0] : [0, figures.length]);
    // Nothing is left of what goes.
    expect([...on.rest.values(), ...on.cuts.map(cut => cut.pieces)].flat()).toEqual([]);
    expect(on.cuts.every(cut => cut.whole)).toBe(true);
  });

  it("never takes a table, a text, a graph, a photo, a video or what is locked", () => {
    const photo = { id: "photo", type: "image", x: 0, y: 0, props: { assetId: "a", w: 40, h: 30 } } as OverlayShape as Figure;
    const stays = [make("table"), make("text"), make("graph"), make("graph3d"), photo, { ...make("rectangle"), locked: true }, { ...make("line"), hidden: true }] as Figure[];
    expect(eraseAll([], [...stays, make("diamond")], only(...ERASABLE), everywhere).cuts.map(cut => cut.figure.id)).toEqual(["diamond100"]);
  });

  it("takes a surface whose line was erased, of which the eraser finds nothing any more", () => {
    const bare = make("circle"), left = { ...bare, props: { ...bare.props, fill: "solid", strokeOpacity: 0 } } as Figure;
    expect(eraseAll([], [left], only("shape"), everywhere).cuts.map(cut => cut.figure)).toEqual([left]);
  });

  it("takes each thing with one page only, whatever reaches over the edge", () => {
    const all = [stroke("pen", 100), stroke("tape", STRIDE - 14), stroke("pencil", STRIDE + 4), stroke("pen", 2 * STRIDE + 80)], boxes = [make("rectangle", STRIDE - 40), make("rectangle", STRIDE - 20)];
    const taken = [0, 1, 2].map(page => { const { rest, cuts } = eraseAll(all, boxes, only(...ERASABLE), a => pageOf(a, STRIDE, 3) === page); return [...rest.keys(), ...cuts.map(cut => cut.figure.id)]; });
    expect(taken.map(ids => ids.length)).toEqual([3, 2, 1]);
    expect(taken.flat().sort()).toEqual([...all, ...boxes].map(s => s.id).sort());
    expect(boxes.map(box => pageOf(figureArea(box), STRIDE, 3))).toEqual([0, 1]);
  });
});

describe("the kinds which lie on a page", () => {
  const here = (page: number) => (a: ReturnType<typeof area>) => pageOf(a, STRIDE, 3) === page;

  it("are told once each, and those of the other pages are not", () => {
    const ink = [stroke("pen"), stroke("fountain", 200), stroke("tape", 300), stroke("tape", 400), stroke("highlighter", STRIDE + 100)];
    expect([0, 1, 2].map(page => [...kindsOn(ink, [make("rectangle", STRIDE + 100), make("line", STRIDE + 300)], here(page))])).toEqual([["pen", "tape"], ["highlighter", "shape"], []]);
  });

  it("are the ones of which something goes when they alone are on", () => {
    const ink = (["fountain", "pencil", "tape"] as const).map(brush => stroke(brush));
    for (const figures of [[], [make("arrow")], [make("table"), make("graph")], [{ ...make("rectangle"), locked: true }]]) {
      const found = ERASABLE.filter(kind => { const { rest, cuts } = eraseAll(ink, figures, only(kind), everywhere); return rest.size + cuts.length > 0; });
      expect([...kindsOn(ink, figures, everywhere)]).toEqual(found);
    }
  });
});
