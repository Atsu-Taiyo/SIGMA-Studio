// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { createInkLine, withInkShapes } from "@/lib/notebook-ink";
import type { ResolvedOverlayView } from "../overlay-canvas/view-cache";
import { FoundPlace } from "./FoundPlace";
import type { ReadHandwriting } from "./handwriting";
import { usePublishPageView } from "./page-view";

const text = (value: string) => ({ type: "text", text: value });
const paragraph = (id: string, ...children: object[]) => ({ id, type: "paragraph", children });
const box = (id: string, words: string) => ({ id, type: "text", x: 0, y: 0, props: { w: 100, h: 20, color: "#111111", size: "m", blocks: [paragraph("in-" + id, text(words))] } });
const table = (id: string, words: string) => ({ id, type: "tableShape", x: 0, y: 0, props: { w: 100, h: 40, table: {
  version: 1,
  kind: "plain",
  columns: [{ id: "column", width: { mode: "auto", min: 48 } }],
  rows: [{ id: "row", height: { mode: "auto", min: 32 } }],
  cells: [{ id: "cell", rowId: "row", columnId: "column", content: [paragraph("in-cell", text(words))] }],
  grid: { borderColor: "#111827", borderWidth: 1 },
  defaultCellStyle: {},
} } });
const doc: SigmaDocument = withInkShapes({
  ...createBlankDocument("題名"),
  content: [
    paragraph("intro", text("二次"), text("関数の"), text("グラフ")),
    paragraph("wave", text("波は "), { type: "mathInline", id: "sine", tex: "\\sin x", display: "inline" }, text(" と書く")),
    { id: "list", type: "list", listType: "bullet", items: [{ id: "item", type: "listItem", children: [text("項目")], nested: [{ id: "inner", type: "list", listType: "bullet", items: [{ id: "nested", type: "listItem", children: [text("入れ子")] }] }] }] },
    { id: "problem", type: "problem", tags: ["微分"], prompt: [paragraph("prompt", text("接線を微分で求めよ"))] },
  ] as unknown as SigmaBlock[],
}, [box("label", "図の注記"), table("table", "合計")] as unknown as OverlayShape[]);
doc.pageLayout!.header = {
  ...doc.pageLayout!.header,
  enabled: true,
  showOnFirstPage: false,
  blocks: [paragraph("head", text("期末考査"))],
} as NonNullable<SigmaDocument["pageLayout"]>["header"];

const PAGE = 1000;
let root: Root, told: string[], surface: HTMLElement, canvas: HTMLElement;
const scrollBy = vi.fn();

/** An element at its place on the paper. Each letter is 10 wide, and each line 20 high. */
function place(at: { y: number; h?: number; class?: string; data?: Record<string, string>; html: string; in?: HTMLElement; tag?: string }) {
  const element = (at.in ?? canvas).appendChild(document.createElement(at.tag ?? "p"));
  if (at.class) element.className = at.class;
  Object.assign(element.dataset, at.data);
  element.innerHTML = at.html;
  element.getBoundingClientRect = () => new DOMRect(0, at.y - surface.scrollTop, 500, at.h ?? 20);
  return element;
}
const marks = () => Array.from(canvas.querySelectorAll<HTMLElement>(".notebook-found")).map(({ style: { left, top, width } }) => [left, top, width].map(parseFloat));
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const figures = (places: Record<string, number>) =>
  ({ boundsById: new Map(Object.entries(places).map(([id, y]) => [id, { x: 0, y, w: 100, h: 20 }])) }) as unknown as ResolvedOverlayView;

const NONE: ReadonlySet<string> = new Set();
function Note({ found, view = figures({}), hidden = NONE, hiddenBlocks = NONE, showAll = () => {}, ...more }: { found?: { query: string }; view?: ResolvedOverlayView } & Partial<Pick<Parameters<typeof FoundPlace>[0], "pan" | "handwriting" | "hidden" | "hiddenBlocks" | "showAll">>) {
  usePublishPageView({ current: canvas }, view);
  return found && <FoundPlace surface={surface} doc={doc} found={found} hidden={hidden} hiddenBlocks={hiddenBlocks} showAll={showAll} {...more}/>;
}
/** Opens the note at the place with these words. */
const open = (query: string, more: Partial<Parameters<typeof Note>[0]> = {}) => {
  const found = { query };
  act(() => root.render(<Note found={found} {...more}/>));
  return found;
};

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const at = ({ startContainer, startOffset, endContainer, endOffset }: Range) => {
    // The letters in front of a place in its line, whatever they are written in.
    const line = startContainer.parentElement!.closest("p, li, td, div")!, before = (node: Node, offset: number) => {
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      let count = 0;
      while (walker.nextNode() && walker.currentNode !== node) count += walker.currentNode.textContent!.length;
      return count + offset;
    };
    const from = before(startContainer, startOffset);
    return new DOMRect(from * 10, line.getBoundingClientRect().top, (before(endContainer, endOffset) - from) * 10, 20);
  };
  vi.spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(function (this: Range) { return at(this); });
  vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function (this: Range) { return [at(this)] as unknown as DOMRectList; });
  surface = document.body.appendChild(document.createElement("div"));
  surface.className = "editor-canvas";
  surface.getBoundingClientRect = () => new DOMRect(0, 0, 500, 400);
  surface.scrollBy = scrollBy.mockImplementation(({ top }: ScrollToOptions) => { surface.scrollTop += top!; }) as typeof surface.scrollBy;
  canvas = surface.appendChild(document.createElement("div"));
  canvas.className = "page-canvas";
  Object.assign(canvas.dataset, { pageStride: String(PAGE), pageCount: "3" });
  canvas.getBoundingClientRect = () => new DOMRect(0, -surface.scrollTop, 500, 3 * PAGE);
  told = [];
  window.addEventListener("sigma-status", listen);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
const listen = (event: Event) => { told.push((event as CustomEvent<string>).detail); };
afterEach(() => {
  act(() => root.unmount());
  window.removeEventListener("sigma-status", listen);
  vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllMocks();
  document.body.replaceChildren();
});

it("brings the words to the middle, over their formats, marks them for a moment, and does so once", async () => {
  place({ y: 800, data: { sigmaDocId: "intro" }, html: "二次<strong>関数の</strong>グラフ" });
  const found = open("関数のグ");
  await wait(200);
  expect(surface.scrollTop).toBe(610);
  expect(scrollBy.mock.lastCall![0]).toMatchObject({ behavior: "instant" });
  expect(marks()).toEqual([[20, 800, 40]]);
  await wait(5000);
  expect(marks()).toEqual([]);
  // The note comes back to the front where it was left.
  surface.scrollTop = 0;
  act(() => root.render(<Note/>));
  act(() => root.render(<Note found={found}/>));
  await wait(1000);
  expect([surface.scrollTop, marks(), told]).toEqual([0, [], []]);
});

it("follows the words until the paper has settled, unless the person moves it", async () => {
  const line = place({ y: 800, data: { sigmaDocId: "intro" }, html: "二次関数のグラフ" });
  let y = 800;
  line.getBoundingClientRect = () => new DOMRect(0, y - surface.scrollTop, 500, 20);
  open("関数");
  await wait(1000);
  expect(surface.scrollTop).toBe(610);
  // A page came in before it.
  y = 1800;
  await wait(100);
  expect([surface.scrollTop, marks()]).toEqual([1610, [[20, 1800, 20]]]);
  window.dispatchEvent(new Event("pointerdown"));
  surface.scrollTop = 1500;
  y = 2800;
  await wait(100);
  expect([surface.scrollTop, marks()]).toEqual([1500, [[20, 2800, 20]]]);
});

it.each([
  ["a formula", "sin", [[90, 100, 60]]],
  ["the item in another one", "入れ子", [[0, 160, 30]]],
  // Its tags are not printed.
  ["the whole problem for a tag", "微分", [[0, 200, 500]]],
])("marks %s", async (_what, query, where) => {
  place({ y: 100, data: { sigmaDocId: "wave" }, html: '波は <span class="inline-math-node" data-id="sine">sin x</span> と書く' })
    .querySelector("span")!.getBoundingClientRect = () => new DOMRect(90, 100 - surface.scrollTop, 60, 20);
  const item = place({ y: 140, h: 40, tag: "li", data: { sigmaDocId: "item" }, html: "項目" });
  place({ y: 160, tag: "li", data: { sigmaDocId: "nested" }, html: "入れ子", in: item });
  const problem = place({ y: 200, h: 60, tag: "section", data: { problemId: "problem" }, html: "" });
  place({ y: 200, data: { sigmaDocId: "prompt" }, html: "接線を微分で求めよ", in: problem });
  open(query);
  await wait(200);
  expect(marks()).toEqual(where);
});

it("goes to where a figure lies, and to its words once it is drawn", async () => {
  open("注記", { view: figures({ label: 1500 }) });
  await wait(100);
  // It is far from what is drawn, and its middle not yet in the middle.
  expect([surface.scrollTop > 1200, marks()]).toEqual([true, []]);
  place({ y: 1500, tag: "div", data: { overlayShapeId: "label" }, html: "図の注記" });
  await wait(100);
  expect([surface.scrollTop, marks()]).toEqual([1310, [[20, 1500, 20]]]);
});

it("marks the words in their cell of a table", async () => {
  const table = place({ y: 300, h: 40, tag: "div", data: { overlayShapeId: "table" }, html: "" });
  place({ y: 300, tag: "div", data: { tableCellId: "other" }, html: "合計", in: table });
  place({ y: 320, tag: "div", data: { tableCellId: "cell" }, html: "合計", in: table });
  open("合計");
  await wait(200);
  expect(marks()).toEqual([[0, 320, 20]]);
});

it("shows a header on the first page which has it", async () => {
  open("考査");
  await wait(100);
  expect(surface.scrollTop).toBeGreaterThan(PAGE - 200);
  place({ y: 1020, tag: "div", class: "page-running-region header", html: "期末考査" });
  place({ y: 2020, tag: "div", class: "page-running-region header", html: "期末考査" });
  await wait(100);
  expect(marks()).toEqual([[20, 1020, 20]]);
});

it("says that the words are hidden now, or gone, and waits for the rest of a long body", async () => {
  open("無い言葉");
  await wait(100);
  expect(told).toEqual(["見つかりません"]);
  canvas.toggleAttribute("data-body-loading", true);
  open("関数");
  await wait(6000);
  expect(told).toHaveLength(1);
  canvas.removeAttribute("data-body-loading");
  await wait(4000);
  expect(told).toEqual(["見つかりません", "見つかった所は、いま隠している部分にあります"]);
});

it("shows what is hidden when the words are in it: text, a figure, or handwriting", async () => {
  const showAll = vi.fn(() => { place({ y: 100, data: { sigmaDocId: "intro" }, html: "二次関数のグラフ" }); });
  open("二次", { hiddenBlocks: new Set(["other"]), showAll });
  await wait(100);
  expect(showAll).not.toHaveBeenCalled();
  open("関数", { hiddenBlocks: new Set(["intro"]), showAll });
  await wait(100);
  expect([showAll.mock.calls.length, marks()]).toEqual([1, [[20, 100, 20]]]);
  open("注記", { hidden: new Set(["label"]), showAll });
  open("手書", { hidden: new Set(["w3"]), showAll, view: written(1500), handwriting: (_, tell) => { tell([SHEET], false); return () => {}; } });
  expect(showAll).toHaveBeenCalledTimes(3);
});

it("moves a board, which does not scroll", async () => {
  const pan = vi.fn();
  place({ y: 800, tag: "div", data: { overlayShapeId: "label" }, html: "図の注記" });
  open("注記", { pan });
  await wait(500);
  // Not again and again while the board is not yet drawn at its new place.
  expect(pan.mock.calls).toEqual([[220, 690]]);
  expect([surface.scrollTop, marks()]).toEqual([0, [[20, 800, 20]]]);
});

/** 「波は手書き」 with a stroke for each letter. */
const SHEET = { text: "波は手書き", strokes: ["w0", "w1", "w2", "w3", "w4"], at: [0, 1, 2, 3, 4] };
/** The paper with 「手書」 at this height: 100 wide and 20 high, with the width of its pen. */
const written = (y: number) => ({ ...figures({}), shapeById: new Map([["w2", 1], ["w3", 51]].map(([id, x]) =>
  [id, createInkLine([{ x: Number(x), y: y + 1 }, { x: Number(x) + 48, y: y + 19 }], "pen", "#111111", 2)])) }) as unknown as ResolvedOverlayView;

it("goes to what is written by hand where the text has no such words, once that has been read", async () => {
  const tells: Parameters<ReadHandwriting>[1][] = [], stop = vi.fn(), read = vi.fn<ReadHandwriting>((_, tell) => { tells.push(tell); return stop; });
  place({ y: 100, data: { sigmaDocId: "wave" }, html: "波は" });
  // The words of the text come first, as in the library.
  open("波は", { handwriting: read });
  await wait(200);
  expect([read.mock.calls.length, marks()]).toEqual([0, [[0, 100, 20]]]);

  open("手書", { handwriting: read, view: written(1500) });
  await wait(5000);
  act(() => tells[0]([], true));
  await wait(5000);
  expect([told, marks()]).toEqual([[], []]);
  act(() => tells[0]([SHEET], true));
  await wait(100);
  expect([surface.scrollTop > 1200, scrollBy.mock.lastCall![0].behavior, marks()]).toEqual([true, "instant", [[-4, 1496, 108]]]);
  // What is read after that changes nothing.
  act(() => tells[0]([{ ...SHEET, strokes: [] }], false));
  await wait(3000);
  expect(marks()).toHaveLength(1);
  await wait(2000);
  expect([marks(), told]).toEqual([[], []]);
});

it("goes to handwriting in a part which was hidden, once that part is shown", async () => {
  const found = { query: "手書" }, note = (hidden: ReadonlySet<string>) => <Note found={found} view={written(1500)} hidden={hidden}
    showAll={() => root.render(note(NONE))} handwriting={(_, tell) => { tell([SHEET], false); return () => {}; }}/>;
  act(() => root.render(note(new Set(["w3"]))));
  await wait(1000);
  expect([told, marks()]).toEqual([[], [[-4, 1496, 108]]]);
});

it("says that what is written by hand is hidden now, or gone", async () => {
  const read: ReadHandwriting = (_, tell) => { tell([SHEET], false); return () => {}; };
  open("手書", { handwriting: read, view: written(1500), hidden: new Set(["w3"]) });
  await wait(4000);
  expect([told, marks()]).toEqual([["見つかった所は、いま隠している部分にあります"], []]);
  open("無い言葉", { handwriting: read });
  await wait(100);
  expect(told.at(-1)).toBe("見つかりません");
});

it("moves a board to what is written by hand on it", async () => {
  const pan = vi.fn(), board = canvas.appendChild(document.createElement("div"));
  board.className = "whiteboard-canvas";
  // Moved to the left and up, and half as large.
  board.style.width = "2000px";
  board.getBoundingClientRect = () => new DOMRect(-100, -300, 1000, 1000);
  open("手書", { pan, handwriting: (_, tell) => { tell([SHEET], false); return () => {}; }, view: written(800) });
  await wait(500);
  expect(marks()).toEqual([[-4, 796, 108]]);
  expect(pan.mock.calls.at(-1)).toEqual([325, 1395]);
});
