// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useBoardView, type Board, type BoardCamera } from "./use-board-view";
import type { NotebookView } from "./views";

let root: Root;
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); vi.restoreAllMocks(); document.body.replaceChildren(); localStorage.clear(); });

/** A board, and each place it has been told of: the new one, or what floats would be put beside the old one. */
function open() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div class="editor-canvas"><div class="page-canvas"><div></div></div></div>';
  const surface = document.querySelector(".editor-canvas")!, viewport = document.querySelector(".page-canvas")!, canvas = viewport.firstElementChild as HTMLElement;
  let camera: BoardCamera = { zoom: 100, panX: 0, panY: 0 }, view: NotebookView | undefined;
  const board: Board = { camera: () => camera, place: to => { camera = to; }, busy: () => false, release() {}, write() {} };
  const told: BoardCamera[] = [], tell = (now?: NotebookView) => { view = now; };
  function View({ tell }: { tell(view?: NotebookView): void }) {
    tell(useBoardView({ board, canvas, docId: "board", shapes: () => [], tool: "pen", finger: false, chosen: { any: () => false, clear() {}, take() {} }, moved() {} }));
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
