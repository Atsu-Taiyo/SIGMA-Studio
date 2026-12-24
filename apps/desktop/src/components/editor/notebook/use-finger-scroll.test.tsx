// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useFingerScroll } from "./use-finger-scroll";

/** Which finger the page follows. A real one is tried in WebKit (`apps/ipad/tests/browser/one-finger.spec.ts`). */
let scroller: HTMLElement, canvas: HTMLElement, unmount: () => void;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  scroller = document.body.appendChild(document.createElement("div"));
  scroller.className = "editor-canvas";
  canvas = scroller.appendChild(document.createElement("div"));
  // As in a browser: what has left the page has no style.
  vi.spyOn(window, "getComputedStyle").mockImplementation(el => ({ touchAction: el.isConnected ? (el as HTMLElement).dataset.touch ?? "auto" : "", overflowY: "visible" }) as CSSStyleDeclaration);
  const root = createRoot(document.createElement("div"));
  function Paper() { useFingerScroll(canvas, true, false); return null; }
  act(() => root.render(<Paper/>));
  unmount = () => act(() => root.unmount());
});
afterEach(() => { unmount(); vi.restoreAllMocks(); document.body.replaceChildren(); });

const finger = (type: string, target: Element, y: number, time: number) => {
  const event = new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: "touch", isPrimary: true, clientX: 100, clientY: y });
  Object.defineProperty(event, "timeStamp", { value: time });
  target.dispatchEvent(event);
};
/** Lands there, and goes up by 100. How far the page has gone after that: it follows from where the finger has gone far enough. */
function pulled(on: Element, landed?: () => void) {
  scroller.scrollTop = 0;
  finger("pointerdown", on, 500, 0);
  landed?.();
  finger("pointermove", canvas, 480, 20);
  finger("pointermove", canvas, 400, 100);
  finger("pointercancel", canvas, 400, 120);
  return scroller.scrollTop;
}
const above = (touch?: string) => { const layer = canvas.appendChild(document.createElement("div")); if (touch) layer.dataset.touch = touch; return layer; };

it("follows a finger from wherever it landed on the paper", () => {
  expect(pulled(canvas)).toBe(80);
  expect(pulled(above())).toBe(80);
});
it("follows it as well when what it landed on has gone by then, as the layer of the boxes does once the body is written in", () => {
  const layer = above();
  expect(pulled(layer, () => layer.remove())).toBe(80);
});
it("leaves a finger to what it moves by itself, also when that has gone by then", () => {
  const handle = above("none");
  expect(pulled(handle)).toBe(0);
  expect(pulled(handle, () => handle.remove())).toBe(0);
});
