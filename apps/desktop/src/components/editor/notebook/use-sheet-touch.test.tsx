// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { callOff, TOGETHER_MS } from "./second-finger";
import { leaveSheet, noteSheet } from "./sheet-preferences";
import { LIFT_MS, useSheetTouch } from "./use-sheet-touch";

/** A sheet of 400 by 200 at (100, 100) on a page which lies at the corner of the screen, and a hand in its middle. */
const LAID = { x: 100, y: 100, width: 400, height: 200 };
let root: Root, sheet: HTMLElement, began = 0;
const view = { pull: vi.fn(), lift: vi.fn(), tint: vi.fn() };
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  vi.advanceTimersByTime(began += 5000);
  document.body.innerHTML = '<div class="editor-canvas"><div class="page-canvas" style="width: 800px"><div data-sheet-touch></div></div></div>';
  const canvas = document.querySelector<HTMLElement>(".page-canvas")!;
  sheet = document.querySelector("[data-sheet-touch]")!;
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 1000);
  Object.defineProperties(canvas, { offsetWidth: { value: 800 }, offsetHeight: { value: 1000 } });
  leaveSheet("note", LAID);
  root = createRoot(document.createElement("div"));
  function Paper() { useSheetTouch({ canvas, note: "note", view: { current: view }, pressed() {} }); return null; }
  act(() => root.render(<Paper/>));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  for (const told of Object.values(view)) told.mockClear();
  document.body.replaceChildren();
  localStorage.clear();
});
function hand(type: "down" | "move" | "up" | "cancel", x = 0, pointerType = "touch") {
  const event = new PointerEvent("pointer" + type, { bubbles: true, cancelable: true, button: 0, pointerId: 2, pointerType, isPrimary: true, clientX: 300 + x, clientY: 200 });
  Object.defineProperty(event, "timeStamp", { value: performance.now() });
  sheet.dispatchEvent(event);
}
const wait = (ms: number) => vi.advanceTimersByTime(ms);
/** How far to the right it is drawn, and how far it lies there for good. */
const drawn = () => (view.pull.mock.lastCall?.[0].x ?? LAID.x) - LAID.x, lies = () => noteSheet("note").rect!.x - LAID.x;

it("goes with a finger once that has gone a little way, and stays where the finger leaves it", () => {
  hand("down"); wait(250);
  hand("move", 9);
  expect(view.pull).not.toHaveBeenCalled();
  hand("move", 60);
  expect([drawn(), lies()]).toEqual([60, 0]);
  hand("up", 70);
  expect([drawn(), lies()]).toEqual([70, 70]);
  expect(view.lift).not.toHaveBeenCalled();
});

it("goes with a mouse from where it has always done so", () => {
  hand("down", 0, "mouse"); hand("move", 5, "mouse");
  expect(view.pull).not.toHaveBeenCalled();
  hand("move", 7, "mouse");
  expect(drawn()).toBe(7);
  hand("up", 7, "mouse");
  expect(lies()).toBe(7);
});

it("is lifted under a finger which rests, and no more under one which has set off", () => {
  hand("down"); wait(LIFT_MS); hand("move", 40); hand("up", 40);
  expect(view.lift.mock.calls).toEqual([[true], [false]]);
  expect([drawn(), lies()]).toEqual([0, 0]);
  view.lift.mockClear();
  // It has not pulled yet, but it does not rest either.
  hand("down"); hand("move", 7); wait(LIFT_MS); hand("up", 7);
  expect(view.lift).not.toHaveBeenCalled();
});

it("lies as before when the finger was the first of two, and where it was pulled to when the other came a while later", () => {
  const off = (x: number) => callOff(sheet, 2, { x: 300 + x, y: 200 });
  hand("down"); hand("move", 60); wait(TOGETHER_MS - 1); off(60);
  expect([drawn(), lies()]).toEqual([0, 0]);
  // The finger is still there, and moves the paper from here on.
  hand("move", 90); hand("up", 90);
  expect([drawn(), lies()]).toEqual([0, 0]);
  // What iPadOS takes away goes back, however long it was.
  hand("down"); hand("move", 60); wait(TOGETHER_MS); hand("cancel", 60);
  expect([drawn(), lies()]).toEqual([0, 0]);

  hand("down"); hand("move", 60); wait(TOGETHER_MS); off(60);
  expect([drawn(), lies()]).toEqual([60, 60]);
});
