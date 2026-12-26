// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, type ComponentProps, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPageMetrics, type OverlayPoint, type OverlayShape } from "@/features/document";
import { getSolidStrokes, isSolidShape } from "@/features/drawing";
import { CHOICES, FIGURE_ASSETS, FIGURES, type Choice } from "../../../../tests/helpers/chosen-figures";
import { DEFAULT_FONT_FAMILY_VALUE } from "../editor-shell/constants";
import { SelectionToolbarProvider, type SelectionToolbarShapeBinding } from "../editor-shell/selection-toolbar/binding";
import { createSelectionToolbarExtension } from "../editor-shell/selection-toolbar/extension";
import { ShapeSelectionTools } from "../editor-shell/selection-toolbar/ShapeSelectionTools";
import { useShapeMenuLabels } from "../overlay-canvas/context-menu";
import { groupOverlayShapes, normalizeOverlayGroups } from "../overlay-canvas/grouping";
import type { ShapeMenuItemId } from "../overlay-canvas/shape-action-menu";
import OverlayCanvasEditorClient from "../OverlayCanvasEditorClient";
import { SelectionActionPopover } from "../page-canvas/SelectionActionPopover";
import type { OverlayActionRequest, OverlaySelectionSummary } from "../page-overlay-types";
import { actOnFigures } from "./figure-actions";
import { TABLET_MENU } from "./figure-format";
import { figureArea, scaleFigure, shapesArea } from "./figures";
import { isGraph } from "./graph-crop";
import { afterReshaping, laidGrips } from "./grips";
import { DEFAULT_INK_PREFERENCES } from "./ink-preferences";
import { NotebookGraphCrop } from "./NotebookGraphCrop";
import { cropped } from "./photos";
import { SelectionActions } from "./SelectionActions";
import { SelectionFrame } from "./SelectionFrame";
import { snapping } from "./snap";
import type { TextFormat } from "./text-format";
import { TextIsland } from "./TextIsland";
import type { Selection } from "./use-selection";

/**
 * What is chosen in a note on the iPad has the frame, the handles and the size which the editor of the material shows of
 * it. The same figures are chosen on the canvas of the material itself, and what both put on the page is compared. A frame
 * of its own for the iPad, or a rule which only one of them follows, fails here. How the browser draws it is compared in
 * `apps/ipad/tests/browser/same-selection.spec.ts`.
 */
// Both editors are opened many times, with charts and solids in them.
vi.setConfig({ testTimeout: 60_000 });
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
  return Object.assign(host, { show: (view: ReactElement) => act(() => root.render(view)) });
}
const ignore = () => {};
const settle = () => act(() => new Promise(resolve => { setTimeout(resolve, 30); }));
/** What is drawn around the choice: the frames with their handles, the sizes, and the frame which cuts a graph. */
const chrome = (host: HTMLElement) => Array.from(host.querySelectorAll(`.overlay-selection-box, .overlay-shape-dimension-label, .cropping :is(rect[stroke-dasharray], circle:not([fill="transparent"]))`), el => el.outerHTML).toSorted();

/** Chosen in the editor of the material. `menu`: with its menu open, whose first row the toolbar around the canvas makes (`within`). */
async function inMaterial({ ids, crop, edge }: Choice, { shapes = FIGURES, told = ignore, menu }: { shapes?: OverlayShape[]; told?(chosen: OverlaySelectionSummary): void; menu?: { at: OverlayPoint; within(canvas: ReactElement): ReactElement } } = {}) {
  const props: ComponentProps<typeof OverlayCanvasEditorClient> = {
    externalRevision: 0, documentId: "doc", overlay: { overlaySnapshot: { version: 1, shapes, assets: FIGURE_ASSETS } }, canvasWidth: 794, canvasHeight: 1123, bleedValues: { x: 0, top: 0 },
    imageInsertAreaWidth: 600, imageInsertAreaHeight: 800, commandRequest: null, imageRequest: null, selectPointRequest: null, actionRequest: null,
    onCommandHandled: ignore, onImageHandled: ignore, onActionHandled: ignore, onSelectPointHandled: ignore, onRequestTextMode: ignore, onChange: ignore, onSelectionSummaryChange: told,
    // What gives its menu the rows of the desktop app. Nothing is read of the page before one of them is chosen.
    onMaterialSaveRequest: ignore, onSelectionPdfExport: ignore, placementMetrics: getPageMetrics(),
  };
  const asked = (actionRequest: OverlayActionRequest) => { const canvas = <OverlayCanvasEditorClient {...props} actionRequest={actionRequest}/>; return menu?.within(canvas) ?? canvas; };
  const host = render(asked({ id: 1, type: "selectShapes", ids }));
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
  if (menu) { host.show(asked({ id: 2, type: "openShapeMenu", point: menu.at })); await settle(); }
  return host;
}
/** Chosen in a note, on paper which is seen `scale` times as large. */
const inNote = ({ ids, crop, edge }: Choice, { scale = 1, shapes = FIGURES }: { scale?: number; shapes?: OverlayShape[] } = {}) => {
  const chosen = shapes.filter(s => ids.includes(s.id) || (s.parentId && ids.includes(s.parentId))), [one] = chosen;
  return render(crop && isGraph(one)
    ? <NotebookGraphCrop graph={one} canvas={document.body} scale={scale} drawn={() => chosen} crop={ignore} close={ignore}/>
    : <SelectionFrame canvas={document.body} chosen={chosen} assets={FIGURE_ASSETS} area={shapesArea(chosen)!} scale={scale} free={crop} locked={chosen.every(s => s.locked)} edge={edge} reshape={ignore}/>);
};

const { shapes: grouped } = groupOverlayShapes(FIGURES, ["one", "two"], () => "group");
describe("what is chosen in a note", () => {
  it.each(Object.entries(CHOICES))("has the frame of the editor of the material around %s", async (_, choice) => {
    const material = chrome(await inMaterial(choice)), note = chrome(inNote(choice));
    expect(material.length).toBeGreaterThan(0);
    expect(note).toEqual(material);
  });
  it("has it around a group", async () => {
    const group = { ids: ["group"] }, material = chrome(await inMaterial(group, { shapes: grouped }));
    expect(material.length).toBeGreaterThan(0);
    expect(chrome(inNote(group, { shapes: grouped }))).toEqual(material);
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

/** The handle of the editor of the material which is the grip of this name in a note. */
const handleOf = (host: HTMLElement, grip: string) => {
  const [kind, i] = grip.split("-"), among = (selector: string, at = 0) => host.querySelectorAll(selector)[at];
  return kind === "turn" ? among(".overlay-rotate-handle") : kind === "point" ? among(".overlay-point-handle", +i) : kind === "insert" ? among(".overlay-line-insert-handle", +i - 1)
    : among(`:is(.overlay-resize-handle, .overlay-crop-handle).${grip}`);
};
/** The figures as they lie, by their names, the numbers without the last of their digits. The text which they hang on is not here. */
const lying = (shapes: readonly OverlayShape[]) => JSON.parse(JSON.stringify(Object.fromEntries(shapes.map(s => [s.id, { ...s, anchor: undefined }])), (_, value) => typeof value === "number" ? Math.round(value * 1e6) / 1e6 + 0 : value)) as unknown;

describe("a pull at a handle", () => {
  const page = { width: 794, height: 1123, columns: [] };
  // Three pixels beside the lower right corner of the rectangle.
  const NEAR = { x: 243, y: 217 };
  const choices: [string, Choice, OverlayShape[]?][] = [...Object.entries(CHOICES).filter(([name]) => !["locked", "an edge of a solid", "a graph being cut"].includes(name)), ["group", { ids: ["group"] }, grouped],
    ...([["rectangle", { flipX: true, rotation: .5 }], ["callout", { flipX: true, rotation: .5 }], ["arc", { flipY: true }]] as const).map(([id, more]) =>
      [id + ", mirrored", CHOICES[id], FIGURES.map(s => s.id === id ? { ...s, ...more } as OverlayShape : s)] as [string, Choice, OverlayShape[]])];
  it.each(choices)("comes to the same as in the editor of the material: %s", async (_, choice, all = FIGURES) => {
    const taken = (s: OverlayShape) => choice.ids.includes(s.id) || (!!s.parentId && choice.ids.includes(s.parentId)), own = all.filter(taken), ids = new Set(own.map(s => s.id));
    const shapes = [...all.filter(s => !taken(s)).slice(0, 2), ...own], { grips } = laidGrips(own, shapesArea(own)!, 1, { free: choice.crop });
    let there: readonly OverlayShape[] = [];
    const open = () => inMaterial(choice, { shapes, told: ({ selectedShapes }) => { there = selectedShapes; } });
    let host = await open();
    expect(grips.length).toBeGreaterThan(0);
    // Every handle, by itself and near to a corner of another figure, on which it comes to lie. One of each kind with the keys as well.
    const KEYED = ["se", "e", "turn", "point-0", "point-1", "insert-1"], pulls = (id: string) => [[{}], ...(choice.crop ? [] : [[{}, NEAR]]), ...(KEYED.includes(id) ? [[{ shiftKey: true }], [{ ctrlKey: true }]] : [])] as [{ shiftKey?: true; ctrlKey?: true }, OverlayPoint?][];
    for (const grip of grips) for (const [keys, near] of pulls(grip.id)) {
      // The hand is a little beside the middle of the handle. A point comes under a mouse there. It keeps its distance from a finger, which is much wider.
      const beside = grip.kind === "point" || grip.kind === "insert" ? 0 : 2, from = { x: grip.at.x + beside, y: grip.at.y - beside }, what = [grip.id, ...Object.keys(keys), near ? "near" : ""].join(" ");
      // A picture is cut inwards.
      const to = near ?? { x: from.x + (choice.crop && grip.id.includes("e") ? -37 : 37), y: from.y + (choice.crop && grip.id.includes("s") ? -23 : 23) };
      const send = (type: string, at: OverlayPoint) => act(() => { handleOf(host, grip.id).dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, buttons: 1, clientX: at.x, clientY: at.y, ...keys })); });
      send("pointerdown", from); send("pointermove", to);
      const pulled = lying(there);
      if (!near) expect(pulled, what).not.toEqual(lying(own));
      send("pointercancel", to);
      // Called off, a line keeps the point it was given, and a picture is no more being cut.
      if (grip.kind === "insert" || choice.crop) { unmount.pop()!(); host = await open(); }
      expect(lying(there), what + ", called off").toEqual(lying(own));
      const change = grip.drag({ from, to, shift: keys.shiftKey, ctrl: keys.ctrlKey, snap: snapping(shapes, own, ids, { scale: 1, page }) });
      const here = "turn" in change ? actOnFigures(shapes, ids, { type: "turn", by: change.turn, middle: change.middle }).shapes : normalizeOverlayGroups(shapes.map(afterReshaping(own, change)));
      const after = here.filter(taken).map(s => choice.crop && s.type === "image" ? cropped(own[0] as typeof s, FIGURE_ASSETS.picture, s) : s);
      expect(lying(after), what).toEqual(pulled);
    }
  });
});

/** The toolbar of the editor, where it knows the letters of the box as they are: 12 px high, in the font of the note. */
const LETTERS = { lineHeight: "1.75", setLineHeight: ignore, fontUsed: ignore, written: { fontSize: 9, fontSizeMixed: false }, text: {
  enabled: true, canAlign: true, canBlockStyle: false, canBlockStructure: false, fontSize: 9, fontSizeMixed: false, bold: false, italic: false, underline: false,
  boxed: false, boxedVariant: "frame", boxedPaddingY: 0, boxedRoundness: 100, textColor: "#1f2937", textBackgroundColor: null, textAlign: "left", blockStyle: "",
  blockStructure: { listType: null, orderedMarkerStyle: null, inQuoteBlock: false, inCodeBlock: false, onDivider: false, codeLanguage: null },
  fontFamily: { value: DEFAULT_FONT_FAMILY_VALUE, label: "M PLUS 1p", mixed: false, isKnownOption: true, query: "", setQuery: ignore, recentOptions: [], customOptions: [],
    groups: [{ id: "basic", label: "", options: [{ value: DEFAULT_FONT_FAMILY_VALUE, label: "M PLUS 1p" }] }], browserFontAccess: null, requestSystemFonts: ignore, shortcut: ignore, select: ignore },
} } as unknown as TextFormat;
/** What the bar of a note has beside the tools of the editor of the material: that has them in its toolbar, on its keyboard, or after a double click. */
const OWN = ["SIGMA AI に質問", "編集", "コメントを追加", "書式", "複製", "削除", "その他"];
const nameOf = (el: HTMLElement) => (el.getAttribute("aria-label") ?? el.title) || el.textContent!;
/** The buttons and what is offered to choose from, in their order: the name and the picture. */
const offered = (host: Element) => Array.from(host.querySelectorAll<HTMLElement>("button, input, [role^=menuitem], [role=option]"), el => ({
  name: nameOf(el), kind: el.getAttribute("role") ?? el.tagName, opens: el.getAttribute("aria-haspopup"),
  off: el.matches(":disabled, [aria-disabled=true]"), picture: Array.from(el.querySelectorAll("svg"), svg => svg.outerHTML) }));
/** What the toolbar of the editor of the material knows of the choice. */
const known = (selection: OverlaySelectionSummary): SelectionToolbarShapeBinding => ({ enabled: true, selection, strokeColor: null, applyStyle: ignore, request: ignore,
  fillColor: selection.fill.kind === "solid" ? selection.fill.fillColor : null, fillOpacity: 1, fillColorPatch: fillColor => ({ fillColor }) });
const chosenOf = ({ ids }: Choice, all: OverlayShape[]) => all.filter(s => ids.includes(s.id) || (s.parentId && ids.includes(s.parentId)));
/** What is done with the choice in a note, on the paper of `canvas`. `menuAt`: with its menu open there. */
const actionsFor = (choice: Choice, all: OverlayShape[], canvas: HTMLElement, menuAt?: OverlayPoint) => {
  const { ids, edge } = choice, chosen = chosenOf(choice, all);
  const own = { chosen, chosenIds: new Set(chosen.map(s => s.id)), area: shapesArea(chosen), locked: chosen.every(s => s.locked), assets: FIGURE_ASSETS, edge: edge === undefined ? undefined : { shapeId: ids[0], index: edge }, act: ignore } as unknown as Selection;
  return render(<SelectionActions tablet board={false} inks={{ preferences: DEFAULT_INK_PREFERENCES, change: ignore }} selection={own} canvas={canvas} scale={1} toolbar={LETTERS} photos={{ crop: ignore, whole: ignore }} files={{} as ComponentProps<typeof SelectionActions>["files"]}
    ask={ignore} insert={ignore} copied={ignore} edit={ignore} comment={ignore} picture={ignore} keep={ignore} menuAt={menuAt} openMenu={ignore}/>);
};
/** The tools of the editor of the material for the choice, and the bar of a note on the same paper. Nothing else lies on it. */
async function bars(choice: Choice, all = FIGURES) {
  let last: OverlaySelectionSummary | undefined;
  const canvas = await inMaterial(choice, { shapes: chosenOf(choice, all), told: now => { last = now; } }), selection = last!;
  expect(selection.selectedCount).toBeGreaterThan(0);
  const there = render(<ShapeSelectionTools more={false} text={LETTERS.text} shape={known(selection)}/>), here = actionsFor(choice, all, canvas);
  await settle();
  return { there, here };
}
/** The menu of the editor of the material for the choice, and that of a note. One is open at a time. */
async function menus<Seen>(choice: Choice, all: OverlayShape[], look: (menu: HTMLElement) => Promise<Seen>): Promise<{ there: Seen; here: Seen }> {
  let last: OverlaySelectionSummary | undefined;
  const seen = async () => {
    await settle();
    const open = document.querySelectorAll<HTMLElement>("[role=menu]");
    expect(open).toHaveLength(1);
    return look(open[0]);
  };
  const at = { x: 300, y: 300 }, shapes = chosenOf(choice, all), toolbar = { text: LETTERS.text, get shape() { return known(last!); } };
  await inMaterial(choice, { shapes, told: now => { last = now; }, menu: { at, within: canvas => <SelectionToolbarProvider value={toolbar}>{canvas}</SelectionToolbarProvider> } });
  const there = await seen();
  unmount.pop()!();
  actionsFor(choice, all, await inMaterial(choice, { shapes }), at);
  return { there, here: await seen() };
}
/** What opens from each button of a bar, or of a row in a menu, which opens something: what is offered there. */
async function opened(bar: HTMLElement, own = OWN) {
  const all: Record<string, ReturnType<typeof offered>> = {};
  for (const button of bar.querySelectorAll<HTMLElement>("button[aria-haspopup]")) {
    const name = nameOf(button), press = async () => { act(() => button.click()); await settle(); };
    if (own.includes(name)) continue;
    await press();
    const open = Array.from(document.querySelectorAll("[data-toolbar-popover], [role=menu]")).filter(el => !el.contains(bar));
    expect(open, name).toHaveLength(1);
    all[name] = offered(open[0]);
    expect(all[name].length, name).toBeGreaterThan(0);
    await press();
  }
  return all;
}

const choices: [string, Choice, OverlayShape[]?][] = [...Object.entries(CHOICES).filter(([, { crop }]) => !crop), ["group", { ids: ["group"] }, grouped]];
describe("the bar of what is chosen in a note", () => {
  it.each(choices)("has the tools of the editor of the material, in its order: %s", async (_, choice, all) => {
    const bar = await bars(choice, all), there = offered(bar.there), here = offered(bar.here), names = here.map(({ name }) => name);
    expect(there.length).toBeGreaterThan(0);
    expect(here.filter(({ name }) => !OWN.includes(name))).toEqual(there);
    // They stand together.
    const first = names.findIndex(name => !OWN.includes(name));
    expect(names.slice(first, first + there.length)).toEqual(there.map(({ name }) => name));
  });
  it.each(["rectangle", "callout", "text", "image", "locked", "several"])("opens what they open there: %s", async name => {
    const { there, here } = await bars(CHOICES[name]);
    expect(await opened(here)).toEqual(await opened(there));
  });
});
describe("the menu of what is chosen in a note", () => {
  // What only a note has, and what is not on the iPad.
  const own = ["SIGMA AI に質問", "編集", "書式", "コピー", "小さくする", "大きくする", "画像にする", "コメントを追加"], left = new Set<string>();
  function Left() { const labels = useShapeMenuLabels(); for (const id of Object.keys(TABLET_MENU) as ShapeMenuItemId[]) if (!TABLET_MENU[id]) left.add(labels[id]); return null; }
  it.each(choices)("is that of the editor of the material, from its first row of pictures on: %s", async (_, choice, all = FIGURES) => {
    render(<Left/>);
    const { there, here } = await menus(choice, all, async menu => offered(menu));
    expect(there.length).toBeGreaterThan(5);
    expect(here.filter(({ name }) => !own.includes(name))).toEqual(there.filter(({ name }) => !left.has(name)));
  });
  it.each(["rectangle", "line", "text", "several"])("opens from its first row what opens there: %s", async name => {
    const { there, here } = await menus(CHOICES[name], FIGURES, menu => opened(menu.querySelector<HTMLElement>(".overlay-menu-format:first-child")!));
    expect(Object.keys(there).length).toBeGreaterThan(1);
    expect(here).toEqual(there);
  });
});
describe("the card beside the letters which are selected in a note", () => {
  // The iPad has no pocket and asks another AI, and all other formats are behind a button of its own.
  const own = ["文字揃え: 左揃え", "ほかの書式", "SIGMA AI に質問"], left = ["ポケットに追加"];
  beforeEach(() => { vi.spyOn(Range.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(60, 300, 80, 16)); });
  /** The card which the page of the editor of the material shows for them. */
  const there = () => {
    const extensionAction = createSelectionToolbarExtension().createAction({ kind: "textRange", targetId: "p", selectedText: "収束", mathTex: [] });
    return render(<SelectionToolbarProvider value={{ text: LETTERS.text, shape: {} as SelectionToolbarShapeBinding }}>
      <SelectionActionPopover popover={{ position: { left: 0, top: 0 }, commentAnchor: { type: "block", blockId: "p" }, extensionAction }} onCommentAnchorRequest={ignore}/>
    </SelectionToolbarProvider>);
  };
  /** The one of the text tool, with so many letters selected in the body. */
  const here = (letters: number) => {
    const view = document.body.appendChild(document.createElement("div"));
    view.className = "editor-canvas";
    view.innerHTML = '<div><p contenteditable="true" tabindex="0">収束する値</p></div>';
    const text = view.querySelector("p")!;
    text.focus();
    window.getSelection()!.setBaseAndExtent(text.firstChild!, 0, text.firstChild!, letters);
    return render(<TextIsland canvas={view.firstElementChild as HTMLElement} scale={1} toolbar={LETTERS} letters={{ ask: ignore, comment: ignore }} more={ignore}/>);
  };
  /** What is offered in each of its rows, which have a line between them. */
  const rows = (host: HTMLElement) => {
    const all = [document.createElement("div")];
    for (const el of host.querySelector(".selection-action-popover--card")!.children) if (el.matches(".selection-action-divider")) all.push(document.createElement("div")); else all.at(-1)!.append(el.cloneNode(true));
    return all.map(row => offered(row));
  };
  const without = (all: ReturnType<typeof rows>, names: string[]) => all.map(row => row.filter(({ name }) => !names.includes(name)));

  it("has the tools of the card of the editor of the material in the same rows, and the comment at the end of the last one", () => {
    const material = rows(there()), note = rows(here(2));
    expect(material.map(row => row.length > 0)).toEqual([true, true, true]);
    expect(without(note, own)).toEqual(without(material, left));
    expect(note[2].map(({ name }) => name)).toEqual(["SIGMA AI に質問", "コメントを追加"]);
  });
  it("opens what they open there", async () => {
    const card = there(), seen = await opened(card, left);
    expect(Object.keys(seen).length).toBeGreaterThan(3);
    unmount.pop()!();
    expect(await opened(here(2), own)).toEqual(seen);
  });
  it("is without the last row while there is only the caret: there is nothing to ask about", () => {
    expect(rows(here(0))).toEqual(rows(here(2)).slice(0, 2));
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
    const allowed = /^(position|left|top|transform-origin|z-index|pointer-events|touch-action|visibility)$/;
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
