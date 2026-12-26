// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isCalledOff } from "./second-finger";
import { useHeldMenu, type MenuPress } from "./use-held-menu";

/** When the menu under a long press opens, and what becomes of the press. What it opens is decided in `NotebookTools`, and tried in WebKit (`apps/ipad/tests/browser/body-parts.spec.ts`). */
let root: Root, canvas: HTMLElement, text: HTMLElement, sign: HTMLElement;
const open = vi.fn<(press: MenuPress) => boolean>(), dismiss = vi.fn<() => boolean>(), cancelled = vi.fn(), clicked = vi.fn();
const look = vi.fn<(at: { x: number; y: number }) => HTMLElement | undefined>(({ x }) => x < 100 ? sign : undefined);
function Tools() {
  useHeldMenu(canvas, "pen", { signs: () => look, dismiss, open });
  return null;
}
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  // A finger is a hand beside the pencil for a moment after that.
  window.dispatchEvent(new CustomEvent("sigma-writing", { detail: false }));
  vi.advanceTimersByTime(1000);
  document.body.innerHTML = '<div class="editor-canvas"><div class="page-canvas"><span id="sign">問1 問題文</span><p>本文</p><div data-notebook-control=""></div></div></div><main></main>';
  canvas = document.querySelector(".page-canvas")!;
  [sign, text] = Array.from(canvas.children) as HTMLElement[];
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 1000);
  canvas.addEventListener("pointercancel", event => cancelled(isCalledOff(event)));
  canvas.addEventListener("click", clicked);
  open.mockReset().mockReturnValue(true);
  dismiss.mockReset().mockReturnValue(false);
  root = createRoot(document.querySelector("main")!);
  act(() => root.render(<Tools/>));
});
afterEach(() => {
  act(() => root.unmount());
  for (const told of [cancelled, clicked]) told.mockReset();
  look.mockClear();
  vi.useRealTimers();
  document.body.replaceChildren();
});

type Hand = "pen" | "touch" | "mouse";
const send = (type: string, on: Element, pointerType: Hand, x: number, more?: PointerEventInit) =>
  on.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType, isPrimary: true, button: 0, clientX: x, clientY: 200, ...more }));
/** A press which rests for so long, and what the browser makes of it: the click, and on the iPad before it the press of a mouse. */
function press(on: Element, by: Hand, ms: number, to?: number) {
  const x = on === sign ? 50 : 300;
  to ??= x;
  send("pointerdown", on, by, x);
  if (to !== x) send("pointermove", on, by, to);
  vi.advanceTimersByTime(ms);
  send("pointerup", on, by, to);
  const heard = (by === "mouse" ? ["click"] : ["mousedown", "click"]).map(type => on.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: to, clientY: 200 })));
  expect(new Set(heard).size, "the page hears of both or of none").toBe(1);
}
/** What it was asked to open, and whether what the press had begun was called off, and the click heard. */
const told = () => [open.mock.calls.map(([{ by, tapped, sign, at, element }]) => [by, tapped ? "tap" : "hold", (sign ?? element).id || element.tagName, at.x]), cancelled.mock.calls.length, clicked.mock.calls.length];

it.each<Hand>(["pen", "touch"])("opens after a long press, which does nothing else: %s", by => {
  press(text, by, 600);
  expect(told()).toEqual([[[by, "hold", "P", 300]], 1, 0]);
});
it.each<[Hand, number, number]>([["touch", 200, 300], ["touch", 600, 340], ["mouse", 600, 300]])("is not there for a tap on the text, for a finger which goes on, or for the first button of a mouse: %s, %i ms, to %i", (by, ms, to) => {
  press(text, by, ms, to);
  expect(told()).toEqual([[], 0, 1]);
});

it.each<Hand>(["pen", "touch", "mouse"])("opens at once for a tap on what opens its menu as a button does, and the tap does nothing else: %s", by => {
  press(sign, by, 80);
  expect(told()).toEqual([[[by, "tap", "sign", 50]], 1, 0]);
  // The page has not been moved by a finger which has only tapped: that is told apart from one with which iPadOS scrolls.
  expect(cancelled).toHaveBeenLastCalledWith(by === "touch");
});
it("opens there once, however long the press is", () => {
  press(sign, "touch", 600);
  expect(told()).toEqual([[["touch", "hold", "sign", 50]], 1, 0]);
});
it("looks for what it has landed on only for a tap and a long press, not for each stroke, and where the paper has that by then", () => {
  press(text, "pen", 80, 340);
  expect(look).not.toHaveBeenCalled();
  press(text, "pen", 80);
  press(text, "pen", 600);
  expect(look.mock.calls).toEqual([[{ x: 300, y: 200 }], [{ x: 300, y: 200 }]]);
  // The writing ends as the pencil lands. The keyboard goes, and the paper moves.
  send("pointerdown", sign, "pen", 50);
  canvas.getBoundingClientRect = () => new DOMRect(0, 60, 800, 1000);
  send("pointerup", sign, "pen", 50);
  expect(look).toHaveBeenLastCalledWith({ x: 50, y: 260 });
});
it("leaves the tap to the page where there is no menu", () => {
  open.mockReturnValue(false);
  press(sign, "touch", 80);
  expect(told()).toEqual([[["touch", "tap", "sign", 50]], 0, 1]);
});
it("is not opened by the hand beside the pencil, by a finger which goes on, or by one of two", () => {
  window.dispatchEvent(new CustomEvent("sigma-writing", { detail: true }));
  press(sign, "touch", 80);
  window.dispatchEvent(new CustomEvent("sigma-writing", { detail: false }));
  vi.advanceTimersByTime(1000);
  press(sign, "touch", 80, 90);
  send("pointerdown", text, "touch", 300, { pointerId: 2 });
  send("pointerdown", sign, "touch", 50, { pointerId: 3, isPrimary: false });
  send("pointerup", sign, "touch", 50, { pointerId: 3, isPrimary: false });
  send("pointerup", text, "touch", 300, { pointerId: 2 });
  expect(open).not.toHaveBeenCalled();
});

it.each<Hand>(["pen", "touch", "mouse"])("closes the menu which is open with a press beside it, and a tap does nothing else: %s", by => {
  dismiss.mockReturnValueOnce(true);
  press(text, by, 80);
  expect(open).toHaveBeenLastCalledWith(expect.objectContaining({ by, tapped: true, closed: true }));
  expect(told()).toEqual([[[by, "tap", "P", 300]], 1, 0]);
  // The next one is a tap like any other.
  press(text, by, 80);
  expect(told()).toEqual([[[by, "tap", "P", 300]], 1, 1]);
});
it("goes on with a press which has closed one, where the tap is left to the tool in hand or is none", () => {
  dismiss.mockReturnValue(true);
  open.mockReturnValue(false);
  press(text, "pen", 80);
  expect(told(), "the pencil draws").toEqual([[["pen", "tap", "P", 300]], 0, 1]);
  open.mockClear();
  press(text, "touch", 80, 340);
  expect(told(), "a finger moves the page").toEqual([[], 0, 2]);
  open.mockReturnValue(true);
  press(text, "touch", 600);
  expect(open.mock.calls.map(([{ tapped, closed }]) => [tapped, closed]), "a long press opens the next one").toEqual([[false, false]]);
});
it("closes it for the second button and for a second finger as well. What floats over the paper leaves that to the page", () => {
  send("pointerdown", text, "mouse", 300, { button: 2 });
  send("pointerup", text, "mouse", 300, { button: 2 });
  expect(dismiss).toHaveBeenCalledTimes(1);
  send("pointerdown", canvas.querySelector("[data-notebook-control]")!, "touch", 300, { pointerId: 2 });
  expect(dismiss).toHaveBeenCalledTimes(1);
  send("pointerdown", text, "touch", 400, { pointerId: 3, isPrimary: false });
  expect(dismiss).toHaveBeenCalledTimes(2);
  expect(open).not.toHaveBeenCalled();
});

it("opens under the second button of a trackpad at once, in the place of the one of the browser", () => {
  const second = (on: Element, x: number) => { const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: 200 }); on.dispatchEvent(event); return event.defaultPrevented; };
  expect([second(text, 300), second(sign, 50)]).toEqual([true, true]);
  expect(told()[0]).toEqual([["second", "hold", "P", 300], ["second", "hold", "sign", 50]]);
  open.mockReturnValue(false);
  expect(second(text, 300)).toBe(false);
  expect(second(canvas.querySelector("[data-notebook-control]")!, 300), "on what floats over the paper").toBe(false);
  expect(open).toHaveBeenCalledTimes(3);
});
