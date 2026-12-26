// @vitest-environment happy-dom
import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TextFormat } from "./text-format";
import type { TextPage } from "./TextFormatRows";
import { WrittenFormat, type LetterActions } from "./TextIsland";

/** Which of the two is there, and with how many rows. Their places and their tools are tried in WebKit (`apps/ipad/tests/browser/text-island.spec.ts`). */
vi.mock("./TextFormatPanel", () => ({ TextFormatPanel: ({ page }: { page: string }) => <p>{"panel " + page}</p> }));
vi.mock("../editor-shell/selection-toolbar/TextSelectionTools", () => ({ TextSelectionTools: ({ more }: { more: ReactNode }) => more }));

const toolbar = { text: { fontFamily: {} } } as unknown as TextFormat;
let canvas: HTMLElement, root: Root;
/** With the row of the menu of the body which opens all settings. */
function Tools({ writing, letters }: { writing?: string; letters?: LetterActions }) {
  const [page, setPage] = useState<TextPage>();
  return <>
    <button data-row="format" onClick={() => setPage("all")}/>
    <WrittenFormat writing={writing} canvas={canvas} scale={1} toolbar={toolbar} letters={letters} page={page} open={setPage} paragraph={undefined}/>
  </>;
}
const write = (writing?: string, letters?: LetterActions) => act(() => root.render(<Tools writing={writing} letters={letters}/>));
const press = (within: string) => act(() => document.querySelector<HTMLElement>(within)!.click());
const seen = () => [document.querySelector(".notebook-actions[data-text]") && "island", document.querySelector("p")?.textContent].filter(Boolean);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = "<div></div><main></main>";
  canvas = document.querySelector("div")!;
  root = createRoot(document.querySelector("main")!);
});
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); vi.restoreAllMocks(); document.body.replaceChildren(); });

it("shows all settings in the place of the island, and they go with the writing: the next text has the island again", () => {
  write();
  expect(seen()).toEqual([]);
  write("box");
  expect(seen()).toEqual(["island"]);
  press(".notebook-actions button");
  expect(seen()).toEqual(["panel all"]);
  // From the box to the body it is still the same writing.
  write("body");
  expect(seen()).toEqual(["panel all"]);
  write();
  expect(seen()).toEqual([]);
  write("box");
  expect(seen()).toEqual(["island"]);
});

it("shows all settings at once where they were asked for before the caret is there, as from the menu of the body", () => {
  write();
  press("[data-row=format]");
  expect(seen()).toEqual([]);
  write("body");
  expect(seen()).toEqual(["panel all"]);
});

it("asks and comments about the letters which are selected, and has neither while there is only the caret", () => {
  canvas.innerHTML = '<p contenteditable="true" tabindex="0">収束する値</p>';
  vi.spyOn(Range.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(60, 300, 80, 16));
  const text = canvas.querySelector("p")!, ask = vi.fn(), comment = vi.fn();
  const select = (letters: number) => act(() => { window.getSelection()!.setBaseAndExtent(text.firstChild!, 0, text.firstChild!, letters); document.dispatchEvent(new Event("selectionchange")); });
  /** The last row of the card: what is below the line. */
  const about = () => {
    const all = Array.from(document.querySelector("[data-text]")!.children) as HTMLElement[], line = all.findIndex(el => el.matches(".selection-action-divider"));
    return line < 0 ? [] : all.slice(line + 1);
  };
  text.focus();
  select(0);
  write("body", { ask, comment });
  expect(about()).toEqual([]);
  select(2);
  expect(about().map(button => button.title)).toEqual(["SIGMA AI に質問", "コメントを追加"]);
  for (const button of about()) act(() => button.click());
  expect([ask, comment].map(told => told.mock.calls.length)).toEqual([1, 1]);
  // Nobody can comment twice at a time.
  write("body", { ask });
  expect(about().map(button => button.title)).toEqual(["SIGMA AI に質問"]);
  select(0);
  expect(about()).toEqual([]);
});

/** The text on the paper between the bar and the keyboard, with so many letters selected and its line where `line` puts it. */
function onPaper(letters = 0) {
  vi.useFakeTimers();
  const view = document.createElement("div");
  view.className = "editor-canvas";
  canvas.replaceWith(view);
  view.append(canvas);
  canvas.innerHTML = '<p contenteditable="true" tabindex="0">収束する値</p>';
  const text = canvas.querySelector("p")!, paper = vi.spyOn(view, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 92, 1194, 322));
  const lines = [vi.spyOn(text, "getBoundingClientRect"), vi.spyOn(Range.prototype, "getBoundingClientRect")];
  text.focus();
  window.getSelection()!.setBaseAndExtent(text.firstChild!, 0, text.firstChild!, letters);
  return { paper, line: (top: number, height = 40) => {
    for (const line of lines) line.mockReturnValue(new DOMRect(150, top, 110, height));
    act(() => { window.dispatchEvent(new Event("resize")); vi.advanceTimersByTime(1000); });
  } };
}

it("has its three rows over the keyboard in landscape as well, and two only at a line where three have no room above or below", () => {
  const { paper, line } = onPaper(2), low = (el: HTMLElement) => el.hasAttribute("data-low");
  // What the styles of the iPad make of it.
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) { return low(this) ? 419 : 344; });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return low(this) ? 101 : 148; });
  write("body", { ask: vi.fn() });
  const rows = (top: number, height?: number) => { line(top, height); return low(document.querySelector("[data-text]")!) ? 2 : 3; };
  expect([300, 230, 160].map(top => rows(top))).toEqual([3, 2, 3]);
  // Two rows are no help where the letters fill the screen, and have no room in a very narrow window.
  expect(rows(92, 322)).toBe(3);
  paper.mockReturnValue(new DOMRect(0, 92, 290, 322));
  expect(rows(230)).toBe(3);
});

it("is not seen before its line is, as when the caret comes back from a dialog to a line far from there", () => {
  const { line } = onPaper(), seen = () => document.querySelector<HTMLElement>("[data-text]")!.style.visibility !== "hidden";
  line(-900);
  write("body");
  expect(seen()).toBe(false);
  line(200);
  expect(seen()).toBe(true);
});
