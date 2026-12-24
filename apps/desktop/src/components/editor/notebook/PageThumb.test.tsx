// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OverlayShape } from "@/features/document";
import { createInkLine, type InkPoint } from "@/lib/notebook-ink";
import { OverlayShapeReadOnlyView } from "../overlay-canvas/shape-renderer";
import type { PageLook } from "./page-pictures";
import { PageThumb } from "./PageThumb";

const points: InkPoint[] = Array.from({ length: 24 }, (_, i) =>
  ({ x: 80 + i * 6, y: 90 + 12 * Math.sin(i / 3), pressure: .3 + i / 60, altitude: i < 12 ? 1.2 : .45, azimuth: .8, time: i * 8 }));
type Brush = Parameters<typeof createInkLine>[1];
const stroke = (id: string, brush: Brush, more: object = {}, props: object = {}) => {
  const line = createInkLine(points, brush, "#1e263b", 4);
  return { ...line, id, ...more, props: { ...line.props, ...props } } as OverlayShape;
};
const box = { id: "box", type: "geo", x: 100, y: 80, props: { geo: "rectangle", w: 60, h: 40, fill: "solid", fillPattern: "diagonalHatch", fillColor: "#dbeafe", color: "#1d4ed8", labelColor: "#111111", dash: "solid", size: "m" } } as OverlayShape;
const arrow = { id: "arrow", type: "arrow", x: 40, y: 60, props: { start: { x: 0, y: 0 }, end: { x: 90, y: 30 }, arrowheadStart: "dot", arrowheadEnd: "arrow", color: "#111111", dash: "solid", size: "m" } } as unknown as OverlayShape;
/** On the paper from below to above, and which are drawn as one with those beside them. */
const SHAPES: [OverlayShape, "joined"?][] = [
  [stroke("pen", "pen"), "joined"], [stroke("pencil", "pencil"), "joined"], [box], [stroke("fountain", "fountain"), "joined"], [stroke("mark", "highlighter")],
  [stroke("tape", "tape")], [stroke("late", "pen"), "joined"], [stroke("turned", "pencil", { rotation: .4 })], [stroke("mirrored", "pencil", { flipX: true })],
  [stroke("pale", "pen", { opacity: .4 })], [stroke("dashed", "pen", {}, { dash: "dashed" })], [stroke("named", "pen", {}, { label: "A" })], [arrow],
];

let paper: HTMLElement, list: HTMLElement, roots: Root[];
const show = (shapes: OverlayShape[]) => act(() => {
  const look: PageLook = { page: 0, text: [], under: [], over: shapes.map(shape => ({ shape, table: null })), assets: {} };
  roots[0].render(shapes.map(shape => <OverlayShapeReadOnlyView key={shape.id} shape={shape} assets={{}}/>));
  roots[1].render(<PageThumb look={look} page={0} count={1} width={120} paper={{ width: 794, height: 1123, stride: 1200, title: "" }}/>);
});
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = "<div></div><div></div>";
  [paper, list] = [...document.body.children] as HTMLElement[];
  roots = [createRoot(paper), createRoot(list)];
  show(SHAPES.map(([shape]) => shape));
});
afterEach(() => act(() => { for (const root of roots) root.unmount(); }));

/** One after the other from below: a stroke drawn with others, and each figure or stroke with a box of its own. */
const drawn = () => [...list.querySelectorAll(".notebook-page-lines > g, .overlay-shape")];
const names = (root: Element) => Array.from(root.querySelectorAll("[id]"), el => el.id);

describe("figures and strokes on the small picture of a page", () => {
  it("are those of the paper, in its order", () => {
    const own = (html: string) => html.replaceAll(/ data-overlay-shape-id="[^"]*"/g, "");
    const onPaper = [...paper.children].map((el, i) => SHAPES[i][1] ? el.querySelector("[data-ink]")!.innerHTML : own(el.outerHTML));
    // Only the names of their parts are not those of the paper.
    expect(drawn().map((el, i) => (SHAPES[i][1] ? el.innerHTML : el.outerHTML).replaceAll("small-", ""))).toEqual(onPaper);
  });

  it("are one drawing where strokes follow each other. What mixes with its ground, lies over all, or is more than its line stays by itself", () => {
    expect(drawn().map(el => el.matches("g") ? "joined" : undefined)).toEqual(SHAPES.map(([, joined]) => joined));
    expect(Array.from(list.querySelectorAll(".notebook-page-lines"), el => el.childElementCount)).toEqual([2, 1, 1]);
    expect(drawn().map(el => el.getAttribute("data-ink-brush"))).toEqual(SHAPES.map(([{ props }]) => "ink" in props && props.ink ? props.ink.brush : null));
  });

  it("look up their arrowheads, their hatching and their grain in the picture, so that the paper keeps its own when the list is closed", () => {
    const wanted = [...list.innerHTML.matchAll(/url\((?:&quot;)?#([^)&]+)/g)].map(([, name]) => name);
    expect(new Set(wanted).size).toBeGreaterThan(6);
    expect(wanted.filter(name => !names(list).includes(name))).toEqual([]);
    expect(names(paper).length).toBeGreaterThan(6);
    expect(names(list).filter(name => names(paper).includes(name))).toEqual([]);
  });

  it("stay as they are while another stroke is written", () => {
    const before = drawn();
    show([...SHAPES.map(([shape]) => shape), stroke("new", "pen")]);
    expect(drawn().slice(0, -1).every((el, i) => el === before[i])).toBe(true);
    expect(drawn()).toHaveLength(before.length + 1);
  });
});
