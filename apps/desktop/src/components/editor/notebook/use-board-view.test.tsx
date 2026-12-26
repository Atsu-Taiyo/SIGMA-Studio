// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { NotebookTool } from "./ink-preferences";
import { callOff, TOGETHER_MS } from "./second-finger";
import { useBoardView, type Board, type BoardCamera } from "./use-board-view";
import type { NotebookView } from "./views";

let root: Root;
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); vi.restoreAllMocks(); document.body.replaceChildren(); localStorage.clear(); });

/** A board, and each place it has been told of: the new one, or what floats would be put beside the old one. */
function open(tool: NotebookTool = "pen") {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div class="editor-canvas"><div class="page-canvas"><div></div><div class="whiteboard-glass"></div></div></div>';
  const surface = document.querySelector(".editor-canvas")!, viewport = document.querySelector(".page-canvas")!, canvas = viewport.firstElementChild as HTMLElement;
  let camera: BoardCamera = { zoom: 100, panX: 0, panY: 0 }, view: NotebookView | undefined;
  const board: Board = { camera: () => camera, place: to => { camera = to; }, busy: () => false, release() {}, write() {} };
  const told: BoardCamera[] = [], tell = (now?: NotebookView) => { view = now; };
  function View({ tell }: { tell(view?: NotebookView): void }) {
    tell(useBoardView({ board, canvas, docId: "board", shapes: () => [], tool, finger: false, chosen: { any: () => false, clear() {}, take() {} }, moved() {} }));
    return null;
  }
  root = createRoot(document.createElement("div"));
  act(() => root.render(<View tell={tell}/>));
  surface.addEventListener("scroll", () => told.push(camera));
  return { viewport, canvas, told, view: view!, place: (to: BoardCamera) => { camera = to; } };
}
const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

/**
 * A finger pulls the board by (120, -50), and leaves so long after its last way. The page hears of that `late` ms later.
 * Nothing is told while the board goes on by itself.
 */
function pulled({ rest, late = 0 }: { rest: number; late?: number }) {
  const { viewport, told } = open(), from = 1000, clock = vi.spyOn(performance, "now").mockReturnValue(from);
  const finger = (type: string, x: number, y: number, at: number) => {
    const event = new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: "touch", isPrimary: true, clientX: x, clientY: y });
    Object.defineProperty(event, "timeStamp", { value: from + at });
    viewport.dispatchEvent(event);
  };
  // It is far enough to pull the board at (320, 300).
  finger("pointerdown", 300, 300, 0);
  finger("pointermove", 320, 300, 10);
  finger("pointermove", 440, 250, 50);
  expect(told).toEqual([]);
  clock.mockReturnValue(from + 50 + rest + late);
  act(() => { finger("pointerup", 440, 250, 50 + rest); });
  const then = [...told];
  act(() => root.unmount());
  return then;
}

it("says so when a finger has left the board somewhere else: what floats beside a figure or a text follows it", () => {
  expect(pulled({ rest: 1000 })).toEqual([{ zoom: 100, panX: 120, panY: -50 }]);
});
it("goes on when the finger left while it moved, though the page hears of it late, and not when it rested before", () => {
  expect(pulled({ rest: 5, late: 200 })).toEqual([]);
  expect(pulled({ rest: 65 })).toHaveLength(1);
});

it("brings what was found into its middle, as large as the board is seen now", () => {
  vi.useFakeTimers();
  const { viewport, told, view, place } = open();
  viewport.getBoundingClientRect = () => new DOMRect(200, 100, 800, 600);
  place({ zoom: 150, panX: 40, panY: -30 });
  // Its middle is at (1500, 220), and that of the board at (600, 400).
  view.bring!(new DOMRect(1450, 210, 100, 20));
  pass(1000);
  expect(told).toEqual([{ zoom: 150, panX: 40 - 900, panY: -30 + 180 }]);
});

it("goes on from where it is drawn when it is sent, or taken by a finger, before it has arrived", () => {
  vi.useFakeTimers();
  const { viewport, canvas, told, view } = open();
  viewport.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
  const drawn = () => Number(/translate\(([-\d.]+)px/.exec(canvas.style.transform)![1]);
  view.bring!(new DOMRect(790, 290, 20, 20));
  pass(100);
  const first = drawn();
  expect(first).toBeLessThan(0);
  expect(first).toBeGreaterThan(-400);
  // The next one is found 100 to the right of the middle, as the board is drawn just now.
  view.bring!(new DOMRect(490, 290, 20, 20));
  pass(1000);
  expect(told).toEqual([{ zoom: 100, panX: first - 100, panY: 0 }]);

  view.bring!(new DOMRect(790, 290, 20, 20));
  pass(100);
  const second = drawn();
  act(() => { viewport.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, pointerType: "touch", isPrimary: true, clientX: 300, clientY: 300 })); });
  expect(told.at(-1)).toEqual({ zoom: 100, panX: second, panY: 0 });
  expect(canvas.style.transform).toBe("");
});

it("is a picture of its own only on its way, and the glass goes with it", () => {
  const { board, canvas, finger, drawn } = touched(), glass = canvas.nextElementSibling as HTMLElement;
  finger("down", 1, board, 300, 0);
  finger("down", 2, board, 400, 10);
  expect(canvas.hasAttribute("data-moving")).toBe(false);
  finger("move", 1, board, 250, 30);
  finger("move", 2, board, 450, 30);
  expect(drawn()?.[2]).toBe(2);
  expect(canvas.hasAttribute("data-moving")).toBe(true);
  expect(glass.style.transform).toBe(canvas.style.transform);
  // They rest for a moment before they leave.
  finger("up", 1, board, 250, 1000);
  finger("up", 2, board, 450, 1000);
  expect([canvas.hasAttribute("data-moving"), canvas.style.transform, glass.style.transform]).toEqual([false, "", ""]);
});

/** A board with what a hand finds there, and fingers on it. How it is drawn then: where, and how large. */
function touched(tool: NotebookTool = "pen") {
  const board = open(tool), { viewport, canvas } = board;
  canvas.innerHTML = '<div class="notebook-selection"></div><div class="notebook-graph-crop" data-notebook-control></div><div class="notebook-shape-editor" data-notebook-control><p contenteditable="true"></p></div>';
  document.body.insertAdjacentHTML("beforeend", "<nav data-notebook-control><button></button></nav>");
  const [figure, crop, words, bar] = [".notebook-selection", ".notebook-graph-crop", "p", "nav button"].map(name => document.querySelector(name)!);
  const finger = (type: string, id: number, on: Element, x: number, at: number) => act(() => {
    const event = new PointerEvent("pointer" + type, { bubbles: true, cancelable: true, pointerId: id, pointerType: "touch", isPrimary: id === 1, clientX: x, clientY: 300 });
    Object.defineProperty(event, "timeStamp", { value: 5000 + at });
    on.dispatchEvent(event);
  });
  const drawn = () => /translate\(([-\d.]+)px, ([-\d.]+)px\) scale\(([\d.]+)\)/.exec(canvas.style.transform)?.slice(1).map(Number);
  return { ...board, board: viewport, figure, crop, words, bar, finger, drawn };
}

it("zooms with two fingers wherever each of them has landed, though the first alone would move what lies there", () => {
  for (const tool of ["pen", "text"] as const) for (const [on, second] of [["figure", "board"], ["figure", "bar"], ["crop", "board"], ["crop", "bar"], ["words", "board"], ["board", "words"]] as const) {
    const paper = touched(tool), { finger, drawn } = paper;
    finger("down", 1, paper[on], 300, 0);
    if (on !== "board") finger("move", 1, paper[on], 290, 40);
    expect(drawn(), `${tool}, ${on}: one finger`).toBeUndefined();
    // The tools let go of it, but it is still there.
    const from = on === "board" ? 300 : 290;
    act(() => callOff(paper[on], 1, { x: from, y: 300 }));
    finger("down", 2, paper[second], from + 100, 60);
    finger("move", 1, paper[on], from - 50, 80);
    finger("move", 2, paper[second], from + 150, 80);
    expect(drawn(), `${tool}, ${on} and ${second}`).toEqual([-from - 50, -300, 2]);
    if (paper !== undefined) act(() => root.unmount());
  }
  open();
});

it("counts a finger which has landed on a bar just before the other one, and not a thumb which rests there", () => {
  for (const [after, zoom] of [[TOGETHER_MS - 1, 2], [TOGETHER_MS, 1]]) {
    const { board, bar, finger, drawn } = touched();
    finger("down", 1, bar, 300, 0);
    finger("move", 1, bar, 320, 20);
    expect(drawn()).toBeUndefined();
    finger("down", 2, board, 420, after);
    finger("move", 2, board, 520, after + 20);
    expect(drawn()?.[2]).toBe(zoom);
    act(() => root.unmount());
  }
  open();
});
