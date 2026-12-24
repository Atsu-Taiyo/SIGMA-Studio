// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useBoardView, type Board, type BoardCamera } from "./use-board-view";

afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); localStorage.clear(); });

it("says so when a finger has left the board somewhere else: what floats beside a figure or a text follows it", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div class="editor-canvas"><div class="page-canvas"><div></div></div></div>';
  const surface = document.querySelector(".editor-canvas")!, viewport = document.querySelector(".page-canvas")!, canvas = viewport.firstElementChild as HTMLElement;
  let camera: BoardCamera = { zoom: 100, panX: 0, panY: 0 };
  const board: Board = { camera: () => camera, place: to => { camera = to; }, busy: () => false, release() {}, write() {} };
  const root = createRoot(document.createElement("div"));
  function View() {
    useBoardView({ board, canvas, docId: "board", shapes: () => [], tool: "pen", finger: false, chosen: { any: () => false, clear() {}, take() {} }, moved() {} });
    return null;
  }
  act(() => root.render(<View/>));
  /** Where the board is when it is told: the new place, or what floats would be put beside the old one. */
  const told: BoardCamera[] = [];
  surface.addEventListener("scroll", () => told.push(camera));
  const finger = (type: string, x: number, y: number) => viewport.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: "touch", isPrimary: true, clientX: x, clientY: y }));
  // It is far enough to pull the board at (320, 300), and rests at the end.
  finger("pointerdown", 300, 300);
  finger("pointermove", 320, 300);
  finger("pointermove", 440, 250);
  expect(told).toEqual([]);
  const now = performance.now();
  vi.spyOn(performance, "now").mockReturnValue(now + 1000);
  act(() => { finger("pointerup", 440, 250); });
  expect(told).toEqual([{ zoom: 100, panX: 120, panY: -50 }]);
  act(() => root.unmount());
});
