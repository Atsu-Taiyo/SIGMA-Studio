// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useBoardView, type BoardCamera } from "./use-board-view";
import { useNotebookView } from "./use-notebook-view";

/** The tools of a note go when another tab comes to the front, and put the paper back where it was left when they come again. */
describe("the place where a note was left", () => {
  let scroller: HTMLElement, canvas: HTMLElement;
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '<div class="editor-canvas"><div class="page-stack"><div class="page-canvas"><div></div></div></div></div>';
    scroller = document.querySelector<HTMLElement>(".editor-canvas")!;
    canvas = scroller.querySelector<HTMLElement>(".page-canvas")!;
    return () => vi.useRealTimers();
  });
  /** The tab with these tools is in front until the end. */
  function front(Tools: () => null) {
    const root = createRoot(document.createElement("div"));
    act(() => root.render(<Tools/>));
    return { draw: () => act(() => root.render(<Tools/>)), end: () => act(() => root.unmount()) };
  }

  it("is kept on pages which were still moving a moment before", async () => {
    const Tools = () => { useNotebookView({ canvas, docId: "doc", zoom: 100, magnify() {}, enabled: true, inset: () => 0 }); return null; };
    const first = front(Tools);
    scroller.scrollTop = 700;
    scroller.dispatchEvent(new Event("scroll"));
    first.end();
    // Another note was in front meanwhile.
    scroller.scrollTop = 50;
    const again = front(Tools);
    await expect.poll(() => scroller.scrollTop).toBe(700);
    again.end();
  });

  it("is kept on a board which was still moving a moment before", () => {
    let camera: BoardCamera = { zoom: 100, panX: 0, panY: 0 };
    const board = { camera: () => camera, place: vi.fn((to: BoardCamera) => { camera = to; }), busy: () => false, release() {}, write() {} };
    const chosen = { current: undefined } as never;
    const Tools = () => {
      useBoardView({ board, canvas: canvas.firstElementChild as HTMLElement, docId: "board", shapes: () => [], tool: "pen", finger: false, chosen, moved() {} });
      return null;
    };
    const first = front(Tools);
    // A trackpad moves it through the editor, which tells the tools of it.
    camera = { zoom: 150, panX: 40, panY: -240 };
    first.draw();
    first.end();
    camera = { zoom: 100, panX: 0, panY: 0 };
    front(Tools).end();
    expect(board.place).toHaveBeenLastCalledWith({ zoom: 150, panX: 40, panY: -240 });
  });
});
