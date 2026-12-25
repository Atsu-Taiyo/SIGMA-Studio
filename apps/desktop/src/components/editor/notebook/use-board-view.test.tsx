// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useBoardView, type Board, type BoardCamera } from "./use-board-view";

afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); localStorage.clear(); });

/**
 * A finger pulls the board by (120, -50), and leaves so long after its last way. The page hears of that `late` ms later. Where the
 * board is when it is told that moment: the new place, or what floats would be put beside the old one. Nothing is told while it goes on by itself.
 */
function told({ rest, late = 0 }: { rest: number; late?: number }) {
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
  const places: BoardCamera[] = [], from = 1000, clock = vi.spyOn(performance, "now").mockReturnValue(from);
  surface.addEventListener("scroll", () => places.push(camera));
  const finger = (type: string, x: number, y: number, at: number) => {
    const event = new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: "touch", isPrimary: true, clientX: x, clientY: y });
    Object.defineProperty(event, "timeStamp", { value: from + at });
    viewport.dispatchEvent(event);
  };
  // It is far enough to pull the board at (320, 300).
  finger("pointerdown", 300, 300, 0);
  finger("pointermove", 320, 300, 10);
  finger("pointermove", 440, 250, 50);
  expect(places).toEqual([]);
  clock.mockReturnValue(from + 50 + rest + late);
  act(() => { finger("pointerup", 440, 250, 50 + rest); });
  const then = [...places];
  act(() => root.unmount());
  return then;
}

it("says so when a finger has left the board somewhere else: what floats beside a figure or a text follows it", () => {
  expect(told({ rest: 1000 })).toEqual([{ zoom: 100, panX: 120, panY: -50 }]);
});
it("goes on when the finger left while it moved, though the page hears of it late, and not when it rested before", () => {
  expect(told({ rest: 5, late: 200 })).toEqual([]);
  expect(told({ rest: 65 })).toHaveLength(1);
});
