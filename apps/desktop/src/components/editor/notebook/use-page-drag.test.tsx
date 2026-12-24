// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePageDrag } from "./use-page-drag";

/**
 * A finger scrolls the list and has to rest on a page to lift it. A mouse has its wheel, and its second button for the
 * menu: it pulls a page at once. What a finger and the pencil do besides is in `apps/ipad/tests/browser/pages.spec.ts`.
 */
const WIDTH = 100, HEIGHT = 150, SHEETS = ["a", "b", "c"];
const menu = vi.fn(), drop = vi.fn(), pressed = vi.fn();
function List() {
  const list = useRef<HTMLDivElement>(null);
  usePageDrag(list, { enabled: true, menu, carried: id => new Set([id]), drop });
  return <div ref={list} style={{ gridTemplateColumns: `${WIDTH}px ${WIDTH}px` }}>
    {SHEETS.map(id => <button key={id} data-sheet={id} onClick={() => pressed(id)}><span className="notebook-thumb"/></button>)}
  </div>;
}

let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const at = SHEETS.indexOf(this.closest<HTMLElement>("[data-sheet]")?.dataset.sheet ?? "");
    return at < 0 ? new DOMRect(0, 0, 2 * WIDTH, 2 * HEIGHT) : new DOMRect(at % 2 * WIDTH, Math.floor(at / 2) * HEIGHT, WIDTH, HEIGHT);
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(<List/>));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const told of [menu, drop, pressed]) told.mockClear();
});

/** Down in the middle of the first page, `rest` ms later over to `x`, and up there. `before`: what happens before that. */
function press(pointerType: "mouse" | "touch", { rest = 0, x, before }: { rest?: number; x?: number; before?(): void }) {
  const page = document.querySelector<HTMLElement>('[data-sheet="a"]')!, start = { x: WIDTH / 2, y: HEIGHT / 2 };
  const send = (type: string, at: number) => page.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, pointerType, clientX: at, clientY: start.y }));
  send("pointerdown", start.x);
  vi.advanceTimersByTime(rest);
  if (x !== undefined) for (const at of [start.x + 20, x]) send("pointermove", at);
  before?.();
  send("pointerup", x ?? start.x);
  page.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
}
/** The right half of the second page. */
const BEHIND = 2 * WIDTH - 10;

it("pulls a page at once with a mouse", () => {
  press("mouse", { x: BEHIND });
  expect(drop.mock.calls).toEqual([[new Set(["a"]), "c"]]);
  expect(menu).not.toHaveBeenCalled();
  // Letting go of it is not a press on a page.
  expect(pressed).not.toHaveBeenCalled();
  expect(document.querySelector(".notebook-lift, [data-lifted], [data-destination]")).toBeNull();
});

it("gives a pulled page back with Escape, which does nothing else then", () => {
  const others = vi.fn(), key = () => new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.addEventListener("keydown", others, true);
  press("mouse", { x: BEHIND, before: () => {
    expect(document.querySelector(".notebook-lift")).not.toBeNull();
    document.body.dispatchEvent(key());
    expect(document.querySelector(".notebook-lift, [data-lifted], [data-destination]")).toBeNull();
  } });
  expect([drop, pressed, menu, others].flatMap(told => told.mock.calls)).toEqual([]);
  // With nothing in hand, it is for the others: it ends the choice of pages, or closes the list.
  document.body.dispatchEvent(key());
  expect(others).toHaveBeenCalledTimes(1);
  document.removeEventListener("keydown", others, true);
});

it("takes the button of a mouse held down for a press, and opens no menu", () => {
  press("mouse", { rest: 2000 });
  expect(pressed.mock.calls).toEqual([["a"]]);
  expect([menu, drop].flatMap(told => told.mock.calls)).toEqual([]);
});

it("leaves a finger which moves on at once to the list, and gives one which rests the menu or the page", () => {
  press("touch", { x: BEHIND });
  expect([menu, drop].flatMap(told => told.mock.calls)).toEqual([]);
  press("touch", { rest: 500, x: BEHIND });
  expect(drop.mock.calls).toEqual([[new Set(["a"]), "c"]]);
  press("touch", { rest: 2000 });
  expect(menu.mock.calls).toEqual([["a", WIDTH / 2, HEIGHT / 2]]);
});
