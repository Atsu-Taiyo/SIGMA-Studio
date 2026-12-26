// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useInkGestures, type StrokeRequest } from "./use-ink-gestures";

// ほかのアプリの変更を取り込むと、紙の要素は作り直される。そのとき書いていた線は、次の紙で最後まで書ける (MISS.md R41)。
let root: Root;
const write = vi.fn<(request: StrokeRequest) => void>();

function Tools({ canvas, note }: { canvas: HTMLElement; note: string }) {
  const preview = useRef<SVGPathElement>(null), leftovers = useRef<SVGGElement>(null);
  useInkGestures({
    canvas, note, preview, leftovers, tool: "pen", brush: "pen", eraser: "partial", rectangle: false, finger: false, width: 2, selection: [],
    strokes: () => [], begin: () => {}, write, erase: () => {}, lasso: () => {}, moveSelection: () => {}, tap: () => {}, fingerMoved: () => {},
  });
  return <svg><g ref={leftovers} /><path ref={preview} data-preview="" /></svg>;
}
function page() {
  const canvas = document.createElement("div");
  canvas.className = "page-canvas";
  canvas.style.width = "400px";
  canvas.getBoundingClientRect = () => canvas.isConnected ? new DOMRect(100, 0, 400, 800) : new DOMRect();
  document.body.append(canvas);
  return canvas;
}
const show = (canvas: HTMLElement, note = "note-a") => act(() => { root.render(<Tools canvas={canvas} note={note} />); });
/** 紙の左端は画面の 100 の所にある。 */
const pen = (type: string, on: HTMLElement, x: number) => on.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: "mouse", clientX: 100 + x, clientY: 50 }));
const written = () => write.mock.calls.map(([{ points }]) => points.map(({ x }) => x));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  write.mockClear();
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); });

it("goes on with the stroke on the new page of the same note, with what was drawn until the page was found", () => {
  const before = page();
  show(before);
  pen("pointerdown", before, 10);
  pen("pointermove", before, 20);
  before.remove();
  const after = page();
  pen("pointermove", after, 30);
  show(after);
  expect(document.querySelector("[data-preview]")!.getAttribute("d")).toBeTruthy();
  pen("pointermove", after, 40);
  pen("pointerup", after, 40);
  expect(written()).toEqual([[10, 20, 30, 40]]);
});

it("writes the stroke which was finished, and the next one which was begun, before the new page was found", () => {
  const before = page();
  show(before);
  pen("pointerdown", before, 10);
  pen("pointermove", before, 20);
  before.remove();
  const after = page();
  pen("pointerup", after, 20);
  pen("pointerdown", after, 60);
  show(after);
  pen("pointermove", after, 70);
  pen("pointerup", after, 70);
  expect(written()).toEqual([[10, 20], [60, 70]]);
});

it("does not take a stroke to another material", () => {
  const before = page();
  show(before);
  pen("pointerdown", before, 10);
  pen("pointermove", before, 20);
  before.remove();
  const after = page();
  show(after, "note-b");
  pen("pointermove", after, 40);
  pen("pointerup", after, 40);
  expect(written()).toEqual([]);
});
