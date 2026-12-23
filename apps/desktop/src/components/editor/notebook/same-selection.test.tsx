// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, type ComponentProps, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OverlayShape } from "@/features/document";
import { getSolidStrokes, isSolidShape } from "@/features/drawing";
import { CHOICES, FIGURE_ASSETS, FIGURES, type Choice } from "../../../../tests/helpers/chosen-figures";
import { groupOverlayShapes } from "../overlay-canvas/grouping";
import OverlayCanvasEditorClient from "../OverlayCanvasEditorClient";
import { figureArea, scaleFigure } from "./figures";
import { isGraph } from "./graph-crop";
import { NotebookGraphCrop } from "./NotebookGraphCrop";
import { SelectionFrame } from "./SelectionFrame";
import { shapesArea } from "./use-selection";

/**
 * What is chosen in a note on the iPad has the frame, the handles and the size which the editor of the material shows of
 * it. The same figures are chosen on the canvas of the material itself, and what both put on the page is compared. A frame
 * of its own for the iPad, or a rule which only one of them follows, fails here. How the browser draws it is compared in
 * `apps/ipad/tests/browser/same-selection.spec.ts`.
 */
const unmount: (() => void)[] = [];
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // The page has its size, and one line of what is written in a figure is as high as the figures were given room for.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) { return this.closest("[data-overlay-shape-id]") ? new DOMRect(0, 0, 0, 16) : new DOMRect(0, 0, 794, 1123); });
});
afterEach(() => {
  while (unmount.length) unmount.pop()!();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function render(view: ReactElement) {
  const host = document.body.appendChild(document.createElement("div")), root = createRoot(host);
  unmount.push(() => act(() => root.unmount()));
  act(() => root.render(view));
  return host;
}
const ignore = () => {};
const settle = () => act(() => new Promise(resolve => { setTimeout(resolve, 30); }));
/** What is drawn around the choice: the frames with their handles, the sizes, and the frame which cuts a graph. */
const chrome = (host: HTMLElement) => Array.from(host.querySelectorAll(`.overlay-selection-box, .overlay-shape-dimension-label, .cropping :is(rect[stroke-dasharray], circle:not([fill="transparent"]))`), el => el.outerHTML).toSorted();

/** Chosen in the editor of the material. */
async function inMaterial({ ids, crop, edge }: Choice, { shapes = FIGURES }: { shapes?: OverlayShape[] } = {}) {
  const props: ComponentProps<typeof OverlayCanvasEditorClient> = {
    externalRevision: 0, documentId: "doc", overlay: { overlaySnapshot: { version: 1, shapes, assets: FIGURE_ASSETS } }, canvasWidth: 794, canvasHeight: 1123, bleedValues: { x: 0, top: 0 },
    imageInsertAreaWidth: 600, imageInsertAreaHeight: 800, commandRequest: null, imageRequest: null, selectPointRequest: null, actionRequest: { id: 1, type: "selectShapes", ids },
    onCommandHandled: ignore, onImageHandled: ignore, onActionHandled: ignore, onSelectPointHandled: ignore, onRequestTextMode: ignore, onChange: ignore,
  };
  const host = render(<OverlayCanvasEditorClient {...props}/>);
  await settle();
  const figure = host.querySelector(`[data-overlay-shape-id="${ids[0]}"]`)!, one = shapes.find(s => s.id === ids[0])!;
  if (crop) {
    const { left, top, width, height } = figureArea(one);
    act(() => { figure.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: left + width / 2, clientY: top + height / 2 })); });
  }
  if (edge !== undefined && isSolidShape(one)) {
    // Pressed once more, on that line.
    const [a, b] = getSolidStrokes(one).find(line => line.index === edge)!.points, along = (from: number, to: number) => from + (to - from) * .3;
    act(() => { figure.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: one.x + along(a.x, b.x), clientY: one.y + along(a.y, b.y) })); });
  }
  return host;
}
/** Chosen in a note, on paper which is seen `scale` times as large. */
const inNote = ({ ids, crop, edge }: Choice, { scale = 1, shapes = FIGURES }: { scale?: number; shapes?: OverlayShape[] } = {}) => {
  const chosen = shapes.filter(s => ids.includes(s.id) || (s.parentId && ids.includes(s.parentId))), [one] = chosen;
  return render(crop && isGraph(one)
    ? <NotebookGraphCrop graph={one} canvas={document.body} scale={scale} drawn={() => chosen} crop={ignore} close={ignore}/>
    : <SelectionFrame canvas={document.body} chosen={chosen} assets={FIGURE_ASSETS} area={shapesArea(chosen)!} scale={scale} free={crop} locked={chosen.every(s => s.locked)} edge={edge} reshape={ignore}/>);
};

describe("what is chosen in a note", () => {
  it.each(Object.entries(CHOICES))("has the frame of the editor of the material around %s", async (_, choice) => {
    const material = chrome(await inMaterial(choice)), note = chrome(inNote(choice));
    expect(material.length).toBeGreaterThan(0);
    expect(note).toEqual(material);
  });
  it("has it around a group", async () => {
    const { shapes } = groupOverlayShapes(FIGURES, ["one", "two"], () => "group"), group = { ids: ["group"] }, material = chrome(await inMaterial(group, { shapes }));
    expect(material.length).toBeGreaterThan(0);
    expect(chrome(inNote(group, { shapes }))).toEqual(material);
  });
  it.each(["rectangle", "turned", "image", "graph", "small", "tiny", "an edge of a solid"])("has the frame of one which is as large on the screen, at every zoom: %s", async name => {
    const choice = CHOICES[name];
    for (const scale of [.5, 1.5, 3]) {
      const seen = FIGURES.map(s => scaleFigure(s, scale, { x: 0, y: 0 })), frames = (all: string[]) => all.filter(html => !html.includes("overlay-shape-dimension-label")).map(round);
      expect(frames(chrome(inNote(choice, { scale }))), String(scale)).toEqual(frames(chrome(await inMaterial(choice, { shapes: seen }))));
    }
    // The size is that of the figure, and not that on the screen.
    const sizes = (host: HTMLElement) => Array.from(host.querySelectorAll(".overlay-shape-dimension-label"), el => el.textContent);
    expect(sizes(inNote(choice, { scale: 3 }))).toEqual(sizes(inNote(choice)));
  });
  it.each(Object.entries(CHOICES))("is taken hold of at each handle which is seen: %s", async (name, choice) => {
    const host = inNote(choice), handles = Array.from(host.querySelectorAll<HTMLElement>(".overlay-rotate-handle, .overlay-point-handle, .overlay-line-insert-handle, .overlay-resize-handle, .overlay-crop-handle"));
    const grips = Array.from(host.querySelectorAll<HTMLElement>("[data-grip]"), el => el.dataset.grip!), edges = (all: HTMLElement[]) => all.map(el => el.className.split(" ")[1]);
    const [drawn, hidden] = [false, true].map(only => handles.filter(el => el.classList.contains("hit-only") === only));
    if (name === "locked") { expect([handles, grips]).toEqual([[], []]); return; }
    const kinds = { turn: ".overlay-rotate-handle", point: ".overlay-point-handle", insert: ".overlay-line-insert-handle" };
    for (const [kind, of] of Object.entries(kinds)) expect(grips.filter(id => id.startsWith(kind)), kind).toHaveLength(drawn.filter(el => el.matches(of)).length);
    const sides = grips.filter(id => /^[nsew]+$/.test(id)), shown = edges(drawn.filter(el => el.matches(".overlay-resize-handle, .overlay-crop-handle")));
    expect(sides).toEqual(expect.arrayContaining(shown));
    // The rest of them are where the editor of the material has one which is not drawn.
    expect(edges(hidden)).toEqual(expect.arrayContaining(sides.filter(id => !shown.includes(id))));
  });
});
/** The numbers of a frame which was made larger, without the last of their digits. */
const round = (html: string) => html.replace(/-?\d+\.\d{4,}/g, n => String(Math.round(+n * 1e3) / 1e3));

describe("the look of the frame", () => {
  const read = (path: string) => readFileSync(join(import.meta.dirname, "../../../../../..", path), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = (css: string) => Array.from(css.matchAll(/([^{}]+)\{([^{}]*)\}/g), ([, selector, body]) => ({ selector: selector.trim(), body, names: Array.from(body.matchAll(/(?:^|;)\s*([\w-]+)\s*:/g), m => m[1]) }));
  const FRAME = /\.overlay-(selection-box|resize-handle|crop-handle|rotate-handle|point-handle|adjust-handle|line-insert-handle|shape-dimension-label)/;
  const material = rules(read("apps/desktop/src/app/styles/page-and-selection.css")).filter(({ selector }) => FRAME.test(selector));
  const own = [...rules(read("apps/desktop/src/app/styles/notebook.css")), ...rules(read("apps/ipad/tablet.css"))];

  it("is decided by the editor of the material alone", () => {
    expect(material.length).toBeGreaterThan(20);
    // Where it lies and what takes hold of it is all that a note says of it.
    const allowed = /^(position|left|top|transform-origin|z-index|pointer-events|visibility)$/;
    for (const { selector, names } of own) if ((FRAME.test(selector) || selector.includes(".notebook-chrome")) && !selector.endsWith(":not(.notebook-chrome *)")) {
      expect(names.filter(name => !allowed.test(name) && !name.startsWith("--")), selector).toEqual([]);
    }
  });
  it("has the colors of the editor of the material, where the iPad has others of its own", () => {
    const names = (css: string) => Array.from(css.matchAll(/var\((--[\w-]+)/g), m => m[1]), set = (css: string) => Array.from(css.matchAll(/(?:^|;)\s*(--[\w-]+)\s*:([^;]*)/g), m => [m[1], m[2]] as const);
    const tokens = new Map(["styles/controls", "palette"].flatMap(file => rules(read(`apps/desktop/src/app/${file}.css`)).filter(({ selector }) => selector.split(",").some(one => one.trim() === ":root")).flatMap(({ body }) => set(body))));
    const used = new Set(material.flatMap(({ body }) => names(body)));
    for (const name of used) for (const inner of names(tokens.get(name) ?? "")) used.add(inner);
    const changed = own.filter(({ selector }) => selector === ":root").flatMap(({ body }) => set(body).map(([name]) => name)).filter(name => used.has(name));
    const back = own.filter(({ selector }) => selector.startsWith(":is(.notebook-chrome")).flatMap(({ body }) => set(body));
    expect(changed).toContain("--accent");
    // Set back around the frame: these, and what is made of them.
    const wrong = (name: string): boolean => {
      const again = back.find(([own]) => own === name)?.[1];
      return again === undefined ? changed.includes(name) || names(tokens.get(name) ?? "").some(wrong) : names(again).some(wrong);
    };
    expect(material.flatMap(({ body }) => names(body)).filter(wrong)).toEqual([]);
  });
});
