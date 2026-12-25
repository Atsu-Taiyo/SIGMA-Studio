// @vitest-environment happy-dom

import type { EditorView } from "@tiptap/pm/view";
import { afterEach, describe, expect, it, vi } from "vitest";

import { guardCaretAgainstForeignScroll, isPositionShown, scrollElementIntoCanvasView } from "./caret-scroll";

function mountCanvas(): { canvas: HTMLElement; surface: HTMLElement } {
  const canvas = document.createElement("div");
  canvas.className = "editor-canvas";
  const surface = document.createElement("div");
  canvas.append(surface);
  document.body.append(canvas);
  return { canvas, surface };
}

describe("guardCaretAgainstForeignScroll", () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it("キャレットを移した直後の、利用者の操作ではないスクロールで見せ直す", () => {
    const { canvas, surface } = mountCanvas();
    const ensure = vi.fn();
    guardCaretAgainstForeignScroll(surface, ensure);
    canvas.dispatchEvent(new Event("scroll"));
    expect(ensure).toHaveBeenCalledTimes(1);
  });

  it("ホイール・ポインタ・キー操作の後は利用者のスクロールとして邪魔しない", () => {
    for (const cancel of [
      () => window.dispatchEvent(new Event("wheel")),
      () => window.dispatchEvent(new Event("pointerdown")),
      () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown" })),
    ]) {
      const { canvas, surface } = mountCanvas();
      const ensure = vi.fn();
      guardCaretAgainstForeignScroll(surface, ensure);
      cancel();
      canvas.dispatchEvent(new Event("scroll"));
      expect(ensure).not.toHaveBeenCalled();
      document.body.replaceChildren();
    }
  });

  it("短い間だけ見張り、新しい見張りは前の見張りを外す", () => {
    vi.useFakeTimers();
    const { canvas, surface } = mountCanvas();
    const first = vi.fn();
    const second = vi.fn();
    guardCaretAgainstForeignScroll(surface, first);
    guardCaretAgainstForeignScroll(surface, second);
    canvas.dispatchEvent(new Event("scroll"));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    canvas.dispatchEvent(new Event("scroll"));
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe("scrollElementIntoCanvasView", () => {
  afterEach(() => document.body.replaceChildren());

  it("紙面の上に浮くものの分 (scroll-padding) は、見えている範囲に数えない", () => {
    /** 高さ 600 の紙面で、下端が `bottom` の行 (高さ 20) を見せたときに動く量。 */
    const moved = (bottom: number, padding?: Partial<Record<"scrollPaddingTop" | "scrollPaddingBottom", string>>) => {
      const { canvas, surface } = mountCanvas();
      Object.assign(canvas.style, padding);
      canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
      surface.getBoundingClientRect = () => new DOMRect(0, bottom - 20, 800, 20);
      surface.getClientRects = () => [surface.getBoundingClientRect()] as unknown as DOMRectList;
      scrollElementIntoCanvasView(surface);
      return canvas.scrollTop;
    };
    expect(moved(560)).toBe(0);
    expect(moved(610)).toBe(34);
    expect(moved(510, { scrollPaddingBottom: "80px" })).toBe(0);
    expect(moved(560, { scrollPaddingBottom: "80px" })).toBe(64);
    expect(moved(560, { scrollPaddingTop: "80px" })).toBe(0);
  });
});

describe("isPositionShown", () => {
  afterEach(() => document.body.replaceChildren());

  it("紙面の上に浮くものの陰にあるカーソルは、見えていない", () => {
    const { canvas, surface } = mountCanvas();
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    const view = { dom: surface, coordsAtPos: () => new DOMRect(0, 540, 0, 20) } as unknown as EditorView;
    expect(isPositionShown(view, 1)).toBe(true);
    canvas.style.scrollPaddingBottom = "80px";
    expect(isPositionShown(view, 1)).toBe(false);
  });
});
