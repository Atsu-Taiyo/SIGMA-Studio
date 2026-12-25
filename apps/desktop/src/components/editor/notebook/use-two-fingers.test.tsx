// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { holdsHandle, isCalledOff, PULLED_MS, PULLED_PX, SecondFinger, TOGETHER_MS } from "./second-finger";
import { useTwoFingers } from "./use-two-fingers";

/** What the tools hear of two fingers, and which way the pages go. Real ones are tried in WebKit (`apps/ipad/tests/browser/pinch-with-selection.spec.ts`). */
let room: HTMLElement, canvas: HTMLElement, figure: HTMLElement, handle: HTMLElement, bar: HTMLElement, heard: string[], end: (() => void)[], began = 0;
const TYPES = ["pointerdown", "pointermove", "pointerup", "pointercancel", "mousedown", "click"] as const;

/** `pages`: with a scroller around them. A board is a part of its own surface. */
function open(pages = true) {
  document.body.innerHTML = `<div class="editor-canvas">${pages ? '<div class="page-canvas" data-paper></div>' : '<div class="page-canvas"><div data-paper></div></div>'}</div><div data-notebook-control><button></button></div>`;
  room = document.querySelector(".editor-canvas")!;
  canvas = document.querySelector("[data-paper]")!;
  canvas.innerHTML = '<div class="notebook-selection" data-touch="none"><div class="notebook-grips" data-notebook-control><i data-touch="none"></i></div></div>';
  figure = canvas.querySelector(".notebook-selection")!;
  handle = canvas.querySelector("i")!;
  bar = document.querySelector("button")!;
  const root = createRoot(document.createElement("div"));
  function Paper() { useTwoFingers(canvas); return null; }
  act(() => root.render(<Paper/>));
  heard = [];
  // A tool comes after it.
  const hear = (e: Event) => { const { pointerId } = e as PointerEvent; heard.push(e.type.replace("pointer", "") + (e instanceof PointerEvent && TYPES.indexOf(e.type as "click") < 4 ? ` ${pointerId}` : "") + (isCalledOff(e) ? " called off" : "")); };
  for (const type of TYPES) window.addEventListener(type, hear, true);
  end = [() => act(() => root.unmount()), ...TYPES.map(type => () => window.removeEventListener(type, hear, true))];
}
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ toFake: ["performance", "requestAnimationFrame", "cancelAnimationFrame"] });
  // The pencil of the test before has left the glass long ago.
  vi.advanceTimersByTime(began += 5000);
  vi.spyOn(window, "getComputedStyle").mockImplementation(el => ({ touchAction: (el as HTMLElement).dataset.touch ?? "auto", overflowY: "visible" }) as CSSStyleDeclaration);
  open();
});
afterEach(() => {
  end.forEach(stop => stop());
  holdsHandle(undefined);
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function finger(type: "down" | "move" | "up" | "cancel", id: number, on: Element, x = 0, y = 0, first = id === 1) {
  const event = new PointerEvent("pointer" + type, { bubbles: true, cancelable: true, composed: true, pointerId: id, pointerType: "touch", isPrimary: first, clientX: x, clientY: y });
  Object.defineProperty(event, "timeStamp", { value: performance.now() });
  on.dispatchEvent(event);
}
const wait = (ms: number) => vi.advanceTimersByTime(ms);
/** What the tools have heard since they were asked last. */
const news = () => heard.splice(0);

it("leaves one finger to the tools", () => {
  finger("down", 1, figure); finger("move", 1, figure, 30); finger("up", 1, figure, 30);
  finger("down", 1, canvas); finger("up", 1, canvas);
  expect(news()).toEqual(["down 1", "move 1", "up 1", "down 1", "up 1"]);
});

it("calls off what the first of two has begun, wherever the second lands, and the tools hear nothing more of them", () => {
  for (const [on, second] of [[figure, canvas], [figure, figure], [figure, bar], [handle, canvas], [handle, bar], [canvas, figure]]) {
    finger("down", 1, on, 100, 100); wait(60); finger("move", 1, on, 104, 103);
    // A bar hears of its own finger.
    const begun = ["down 1", "move 1", "cancel 1 called off", ...(second === bar ? ["down 2"] : [])];
    finger("down", 2, second, 200, 100);
    expect(news()).toEqual(begun);
    finger("move", 1, on, 60, 100); finger("up", 1, on, 60, 100);
    expect(news()).toEqual([]);
    finger("up", 2, second, 240, 100);
    expect(news()).toEqual(second === bar ? ["up 2"] : []);
    wait(500);
  }
});

it("tells it to what is left there when the first one took hold of something which was drawn anew", () => {
  const drawn = figure.appendChild(document.createElement("b"));
  finger("down", 1, drawn);
  drawn.remove();
  const told = vi.fn();
  figure.addEventListener("pointercancel", told);
  finger("down", 2, canvas);
  expect(told).toHaveBeenCalledOnce();
  expect(news()).toEqual(["down 1", "cancel 1 called off"]);
});

it("takes a finger which has landed on a bar just before for one of the two, and not a thumb which rests there", () => {
  finger("down", 1, bar); wait(TOGETHER_MS - 1);
  finger("down", 2, figure); finger("move", 2, figure, 40); finger("up", 2, figure, 40); finger("up", 1, bar);
  expect(news()).toEqual(["down 1", "up 1"]);
  finger("down", 1, bar); wait(TOGETHER_MS);
  finger("down", 2, figure); finger("move", 2, figure, 40);
  expect(news()).toEqual(["down 1", "down 2", "move 2"]);
  // Even so, once the app sees two fingers which zoom the page, it is one of them.
  window.dispatchEvent(new CustomEvent("sigma-pinch", { detail: { phase: "began", scale: 1, x: 0, y: 0 } }));
  finger("move", 2, figure, 60); finger("up", 2, figure, 60);
  expect(news()).toEqual(["cancel 2 called off"]);
});

it("leaves another finger alone which is the Shift key of the one which pulls a handle", () => {
  const pulls = new SecondFinger({ x: 0, y: 0 });
  finger("down", 1, handle);
  holdsHandle(pulls);
  pulls.pulls({ x: PULLED_PX + 1, y: 0 }); wait(PULLED_MS);
  finger("move", 1, handle, 20); finger("down", 2, canvas);
  window.dispatchEvent(new CustomEvent("sigma-pinch", { detail: { phase: "began", scale: 1, x: 0, y: 0 } }));
  finger("move", 1, handle, 40); finger("up", 2, canvas); finger("up", 1, handle, 40);
  expect(news()).toEqual(["down 1", "move 1", "down 2", "move 1", "up 2", "up 1"]);
});

it("counts no hand which rests beside the pencil", () => {
  window.dispatchEvent(new CustomEvent("sigma-writing", { detail: true }));
  finger("down", 1, canvas); finger("down", 2, figure); finger("move", 2, figure, 40);
  expect(news()).toEqual(["down 1", "down 2", "move 2"]);
  window.dispatchEvent(new CustomEvent("sigma-writing", { detail: false }));
});

it("takes one which lands while iPadOS scrolls with another for the second of two, though the page hears nothing more of that", () => {
  const touches = (...on: [Element, string?][]) => window.dispatchEvent(Object.assign(new Event("touchstart"), { touches: on.map(([target, touchType = "direct"]) => ({ target, touchType })) }));
  finger("down", 1, canvas); touches([canvas]); finger("move", 1, canvas, 0, 20); finger("cancel", 1, canvas, 0, 20);
  expect(news()).toEqual(["down 1", "move 1", "cancel 1"]);
  // Nobody knows whether iPadOS says of this one that it is the first.
  for (const first of [false, true]) {
    finger("down", 2, figure, 0, 0, first); touches([canvas], [figure]); finger("move", 2, figure, 40); finger("up", 2, figure, 40);
    expect(news()).toEqual(["down 2", "cancel 2 called off"]);
  }
  for (const other of [[bar], [canvas, "stylus"]] as [Element, string?][]) {
    finger("down", 2, figure); touches(other, [figure]); finger("up", 2, figure);
    expect(news()).toEqual(["down 2", "up 2"]);
  }
});

it("lets no click through to the paper after two fingers, until something lands again. A bar has its clicks", () => {
  const click = (on: Element) => { for (const type of ["mousedown", "click"]) on.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true })); };
  finger("down", 1, canvas); finger("down", 2, canvas); finger("up", 1, canvas); finger("up", 2, canvas);
  news();
  canvas.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(news()).toEqual([]);
  click(bar);
  expect(news()).toEqual(["mousedown", "click"]);
  click(canvas);
  expect(news()).toEqual([]);
  finger("down", 1, canvas); finger("up", 1, canvas); click(canvas);
  expect(news()).toEqual(["down 1", "up 1", "mousedown", "click"]);
});

it("moves the pages with two fingers when one of them is kept from iPadOS, until they zoom, and on as they were thrown", () => {
  Object.defineProperties(room, { scrollHeight: { value: 9000 }, clientHeight: { value: 800 }, scrollWidth: { value: 900 }, clientWidth: { value: 800 } });
  const at = () => [room.scrollLeft, room.scrollTop], from = [20, 1000];
  const two = (on: Element, second: Element) => { [room.scrollLeft, room.scrollTop] = from; finger("down", 1, on, 100, 500); finger("down", 2, second, 200, 700); };
  const both = (x: number, y: number, on: Element, second: Element) => { wait(16); finger("move", 1, on, 100 + x, 500 + y); finger("move", 2, second, 200 + x, 700 + y); };
  // iPadOS scrolls with two on the paper itself.
  two(canvas, canvas); both(0, -100, canvas, canvas);
  expect(at()).toEqual(from);
  for (const [on, second] of [[figure, canvas], [canvas, figure], [handle, bar]]) {
    two(on, second); both(10, -100, on, second);
    expect(at()).toEqual([10, 1100]);
    // The first which leaves ends it. Fingers which have rested throw nothing.
    wait(300); finger("up", 2, second, 210, 600); finger("move", 1, on, 100, 0); wait(200);
    expect(at()).toEqual([10, 1100]);
    finger("up", 1, on, 100, 0);
  }
  two(figure, canvas);
  for (let y = -20; y >= -100; y -= 20) both(0, y, figure, canvas);
  finger("up", 1, figure, 100, 400); finger("up", 2, canvas, 200, 600);
  const left = room.scrollTop;
  expect(left).toBe(1100);
  wait(200);
  expect(room.scrollTop).toBeGreaterThan(left + 50);

  two(figure, canvas); both(0, -40, figure, canvas);
  window.dispatchEvent(new CustomEvent("sigma-pinch", { detail: { phase: "began", scale: 1, x: 150, y: 560 } }));
  both(0, -200, figure, canvas);
  expect(at()).toEqual([20, 1040]);
});

it("leaves a board to itself, which has heard them before, and keeps them from the tools there as well", () => {
  end.forEach(stop => stop());
  open(false);
  finger("down", 1, figure, 100, 100); finger("move", 1, figure, 104, 100); finger("down", 2, canvas, 200, 100); finger("move", 1, figure, 60, 100);
  expect(news()).toEqual(["down 1", "move 1", "cancel 1 called off"]);
  expect(room.scrollTop).toBe(0);
});
