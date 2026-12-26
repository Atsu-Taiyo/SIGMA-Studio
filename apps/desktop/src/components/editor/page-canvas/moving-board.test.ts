// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stepBoard } from "./moving-board";

const view = () => document.querySelector<HTMLElement>("#view")!, moving = () => view().firstElementChild!.hasAttribute("data-moving");
beforeEach(() => { vi.useFakeTimers(); document.body.innerHTML = '<div id="view"><div class="whiteboard-canvas"></div></div>'; });
afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

it("makes a board a picture of its own from the first step until it rests", () => {
  stepBoard(view());
  expect(moving()).toBe(true);
  for (let step = 0; step < 20; step++) { vi.advanceTimersByTime(100); stepBoard(view()); }
  expect(moving()).toBe(true);
  vi.advanceTimersByTime(400);
  expect(moving()).toBe(false);
});

it("does nothing where no board is shown", () => {
  expect(() => stepBoard(null)).not.toThrow();
  stepBoard(document.body);
  expect(vi.getTimerCount()).toBe(0);
});
