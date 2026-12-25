// @vitest-environment happy-dom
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
