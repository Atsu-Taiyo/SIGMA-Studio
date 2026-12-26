// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { createEditorStore, EditorStoreProvider } from "@/features/editor-state";
import { createBlankDocument } from "@/lib/blank-document";
import { allInkStrokes } from "@/lib/notebook-ink";
import { OwnSurfacesContext } from "../editor-input-context";
import { FLUSH_OVERLAY_CHANGES_EVENT, type FlushOverlayChangesDetail } from "../page-overlay-types";
import { NotebookTools } from "./NotebookTools";
import { SETTLE_MS } from "./pending-ink";

/** Whether what is not of the page was out of sight when its picture was taken. */
const pictures: boolean[] = [];
vi.mock("../region-capture/region-capture-client", async original => ({ ...await original<object>(), waitForNextPaint: async () => {},
  captureRegionImage: async () => { pictures.push(document.documentElement.hasAttribute("data-region-capturing")); return null; } }));

/** What the tools take from the editor for a stroke. The rest is not reached here. */
type Tools = ComponentProps<typeof NotebookTools>;
const none = () => undefined;
let root: Root, note: SigmaDocument, canvas: HTMLElement;
const own = new EventTarget();

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const surface = document.createElement("div"), host = document.createElement("div");
  surface.className = "editor-canvas";
  surface.innerHTML = '<div class="page-canvas"><div class="whiteboard-canvas"></div></div>';
  canvas = surface.querySelector<HTMLElement>(".whiteboard-canvas")!;
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 400, 800);
  document.body.replaceChildren(host, surface);
  note = createBlankDocument("手書き");
  const props = {
    surface, doc: note, commit: (change: (doc: SigmaDocument) => SigmaDocument) => { note = change(note); return true; }, tablet: false, zoom: 100, currentPage: 1, pageCount: 1, selectedId: null, figureSelected: false,
    board: { camera: () => ({ zoom: 100, panX: 0, panY: 0 }), place: none, busy: () => false, release: none, write: none },
    search: { query: "", change: none, next: none, previous: none, matches: 0, hidden: new Set(), select: none },
    discussion: { view: "open", onViewChange: none }, nextStep: none, undoStep: () => 0, whole: async () => note,
    releaseFigures: none, go: none, magnify: none, undo: none, redo: none, close: none, print: none, ask: none,
  } as unknown as Tools;
  root = createRoot(host);
  act(() => root.render(<EditorStoreProvider store={createEditorStore({})}><OwnSurfacesContext.Provider value={own}>
    <NotebookTools {...props}/>
  </OwnSurfacesContext.Provider></EditorStoreProvider>));
});
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); });

const pen = (type: string, x: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, pointerType: "mouse", button: 0, buttons: 1, clientX: x, clientY: 50 }));
function write() {
  act(() => { pen("pointerdown", 20); pen("pointermove", 40); pen("pointermove", 60); pen("pointerup", 60); });
}

it.each([["the window", () => window], ["the owner of this note", () => own]])("takes in the stroke just written when %s asks for what is held back", (_, sender) => {
  write();
  expect(allInkStrokes(note)).toHaveLength(0);
  act(() => { sender().dispatchEvent(new Event(FLUSH_OVERLAY_CHANGES_EVENT)); });
  expect(allInkStrokes(note)).toHaveLength(1);
  act(() => { vi.advanceTimersByTime(SETTLE_MS * 2); });
  expect(allInkStrokes(note)).toHaveLength(1);
});

it("leaves the stroke just written in waiting where it is to go into another version of the material", () => {
  write();
  act(() => { window.dispatchEvent(new CustomEvent<FlushOverlayChangesDetail>(FLUSH_OVERLAY_CHANGES_EVENT, { detail: { strokesWait: true } })); });
  expect(allInkStrokes(note)).toHaveLength(0);
  act(() => { vi.advanceTimersByTime(SETTLE_MS * 2); });
  expect(allInkStrokes(note)).toHaveLength(1);
});

/** A button of the bar, of which each is there once. */
const press = (name: string) => act(() => { Array.from(document.querySelectorAll("button")).find(button => (button.getAttribute("aria-label") ?? button.textContent) === name)!.click(); });
const trails = () => canvas.querySelectorAll(".notebook-trails:not([data-gone])").length;

it("the red pointer changes nothing in the material, whatever stays of its light, and its trails go with one button", () => {
  const before = note;
  press("赤のポインタ");
  for (const [way, stays] of [["点", 0], ["消える軌跡", 1], ["残る軌跡", 2]] as const) {
    press(way);
    write();
    expect(trails(), way).toBe(stays);
  }
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(trails()).toBe(1);
  // It stays there while something is written, which is all that comes into the material.
  press("書く");
  write();
  act(() => { vi.advanceTimersByTime(SETTLE_MS * 2); });
  expect([trails(), allInkStrokes(note).length]).toEqual([1, 1]);
  expect(JSON.stringify(note)).not.toMatch(/pointer|trail/);
  const written = note;
  press("赤のポインタ");
  press("軌跡を消す");
  expect(trails()).toBe(0);
  expect(note).toBe(written);
  expect(allInkStrokes(before)).toHaveLength(0);
});

it("the picture for a question has the page only: what lies over it, as the light of the pointer, is away while it is taken", async () => {
  press("なげなわ");
  act(() => { for (const [type, x, y] of [["pointerdown", 20, 50], ["pointermove", 200, 50], ["pointermove", 200, 200], ["pointermove", 20, 200], ["pointerup", 20, 200]] as const)
    canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, pointerType: "mouse", button: 0, buttons: 1, clientX: x, clientY: y })); });
  press("AIに質問");
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(pictures).toEqual([true]);
  expect(document.documentElement.hasAttribute("data-region-capturing")).toBe(false);
});

it("nothing which lies over the page and is no part of it is in a picture of it, whoever takes that", () => {
  const styles = (name: string) => readFileSync(join(import.meta.dirname, "../../../app/styles", name + ".css"), "utf8").replace(/\/\*[^]*?\*\//g, "");
  /** What is hidden while a picture is taken: by the app, and by the desktop. */
  const hidden = (css: string, state: string) => Array.from(css.matchAll(/([^{}]+)\{\s*visibility: hidden !important;\s*\}/g), ([, selector]) => selector).filter(selector => selector.includes(state)).join();
  expect(hidden(styles("notebook"), "[data-notebook-picture]")).toContain(".notebook-pointer");
  expect(hidden(styles("region-capture"), "[data-region-capturing]")).toContain(".notebook-pointer");
});
