// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { addInkStrokes, createInkStroke } from "@/lib/notebook-ink";
import { notebookSections } from "@/lib/notebook";
import { moveSheets } from "@/lib/notebook-pages";
import { PageSidebar, type PageEdit } from "./PageSidebar";

// Nothing is laid out here: each sheet is one page.
vi.mock("./ink-geometry", async actual => ({ ...await actual<typeof import("./ink-geometry")>(),
  sheetPlaces: (_: HTMLElement, doc: SigmaDocument, count: number) =>
    ({ count, stride: 100, drawn: () => undefined, pages: new Map(notebookSections(doc).map(({ id }, i) => [id, i])) }) }));

// The pages which go out, with or without their tape.
const wentOut = vi.fn();
vi.mock("./PageOutput", () => ({ PageOutput: ({ output, omitTape }: { output: { format: string; pages: number[] }; omitTape: boolean }) => {
  wentOut(output.format, output.pages, omitTape);
  return null;
} }));

/**
 * On the PC a page goes one place on from its menu as well, which the keyboard opens: the browser sends the event of the
 * second button to the page with the focus (Control+Return on a Mac, the menu key or Shift+F10 elsewhere). The iPad has no such items.
 */
const ignore = () => {}, told = vi.fn(), PANEL = { form: "beside", open: true } as const;
const NOTE = { type: "doc", version: "2.1", metadata: { title: "ノート" },
  content: ["a", "b", "c"].flatMap(id => [{ type: "pageSection", id }, { type: "paragraph", id: "p_" + id, children: [] }]) } as unknown as SigmaDocument;
let root: Root, canvas: HTMLElement;
function Note({ pc, note = NOTE }: { pc: boolean; note?: SigmaDocument }) {
  const [doc, change] = useState(note);
  function edit(edit: PageEdit) {
    told(edit);
    if (edit.kind === "move") change(moveSheets(doc, edit.ids, edit.before));
    return true;
  }
  return <PageSidebar panel={PANEL} canvas={canvas} doc={doc} paged={doc} count={3} current={1} bookmarks={new Map()} mark={ignore} pc={pc ? {} : undefined}
    go={ignore} went={ignore} add={ignore} spent={ignore} undo={ignore} edit={edit}/>;
}
const show = (pc: boolean) => act(() => root.render(<Note pc={pc}/>));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const shell = document.body.appendChild(document.createElement("div"));
  shell.className = "app-shell";
  canvas = shell.appendChild(document.createElement("div"));
  Object.assign(canvas.style, { width: "700px" });
  canvas.dataset.pageHeight = "990";
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  told.mockClear();
});

const pages = () => Array.from(document.querySelectorAll<HTMLElement>("[data-sheet]"));
const order = () => pages().map(page => page.dataset.sheet).join("");
const items = () => Array.from(document.querySelectorAll<HTMLElement>("[role=menuitem]"));
/** An event, and the moments in which the menu moves the focus after it. */
const send = (target: Element, event: Event) => act(async () => {
  target.dispatchEvent(event);
  for (let i = 0; i < 2; i++) await new Promise(resolve => setTimeout(resolve));
});
const press = (key: string) => send(document.activeElement!, new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
/** Goes down in the menu of the page with the focus as far as this item, and presses it. Without a way there the menu is closed. */
async function choose(name: string) {
  await send(document.activeElement!, new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  const chosen = () => document.activeElement?.textContent === name;
  for (let i = 0; i < items().length && !chosen(); i++) await press("ArrowDown");
  const found = chosen();
  await press(found ? "Enter" : "Escape");
  await act(() => vi.waitFor(() => expect(document.activeElement?.matches("[data-sheet]"), "the focus is on a page again").toBe(true)));
  return found;
}
/** The order of the pages, and the one with the focus. */
const shown = () => [order(), document.activeElement?.getAttribute("data-sheet")];

it("puts a page one place on by the keyboard alone, as far as there is one, and the focus stays on it", async () => {
  show(true);
  pages()[0].focus();
  expect(await choose("前へ"), "nothing is in front of the first page").toBe(false);
  expect(await choose("後ろへ")).toBe(true);
  expect(told.mock.calls).toEqual([[{ kind: "move", ids: new Set(["a"]), before: "c" }]]);
  expect([...shown(), items()]).toEqual(["bac", "a", []]);
  expect(await choose("後ろへ")).toBe(true);
  expect(shown()).toEqual(["bca", "a"]);
  expect(await choose("後ろへ"), "nothing is behind the last page").toBe(false);
  expect(await choose("前へ")).toBe(true);
  expect(shown()).toEqual(["bac", "a"]);
});

it("is without them on the iPad, where a finger pulls the page", async () => {
  show(false);
  pages()[1].focus();
  await send(pages()[1], new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  const names = items().map(item => item.textContent);
  expect(names).toContain("複製");
  expect(names.filter(name => ["前へ", "後ろへ", "前と結合", "分ける"].includes(name!))).toEqual([]);
});

it("leaves the tape out of the pages which go out from the iPad, where it is asked to", async () => {
  Object.assign(window, { webkit: { messageHandlers: { notebook: { postMessage: ignore } } } });
  try {
    const TAPED = addInkStrokes(NOTE, [createInkStroke([{ x: 1, y: 1 }, { x: 9, y: 1 }], "tape", "#ccc", 9)]);
    const tape = () => document.querySelector<HTMLElement>("[role=switch][aria-label=テープを外す]");
    const menuOf = (page: number) => send(pages()[page], new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const pick = (name: string) => act(async () => items().find(item => item.textContent === name)!.click());
    show(false);
    await menuOf(1);
    expect(tape(), "a note without tape has nothing to leave out").toBeNull();
    await press("Escape");

    act(() => root.render(<Note key="taped" pc={false} note={TAPED}/>));
    await menuOf(1);
    await pick("PDF");
    expect(wentOut).toHaveBeenLastCalledWith("pdf", [1], false);
    const bar = document.querySelector("[role=progressbar]")!;
    expect(["aria-label", "aria-valuenow"].map(name => bar.getAttribute(name)), "how far they have come is not known").toEqual(["出力しています", null]);
    act(() => root.render(<Note key="again" pc={false} note={TAPED}/>));
    await menuOf(2);
    act(() => tape()!.click());
    expect(items(), "the menu stays for the row which is pressed next").not.toEqual([]);
    await pick("選ぶ");
    expect(tape()!.getAttribute("aria-checked"), "it is the same above the buttons of chosen pages").toBe("true");
    const button = Array.from(document.querySelectorAll<HTMLElement>("footer button")).find(({ textContent }) => textContent === "PDF")!;
    await act(async () => button.click());
    expect(wentOut).toHaveBeenLastCalledWith("pdf", [2], true);
  } finally {
    Reflect.deleteProperty(window, "webkit");
  }
});
