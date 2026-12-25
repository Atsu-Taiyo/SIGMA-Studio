// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OverlayShape } from "@/features/document";
import type { Reshaping } from "./grips";
import { callOff } from "./second-finger";
import { SelectionFrame } from "./SelectionFrame";

vi.mock("mathlive", () => ({}));

/** A figure at (100, 100) on a paper which lies at the corner of the screen, 200 across and 100 down, with a hand on one of its grips. */
const figure = { id: "figure", type: "geo", x: 100, y: 100, props: { w: 200, h: 100, geo: "rectangle", color: "#222222", fill: "none", dash: "solid", size: "m" } } as unknown as OverlayShape;
const AREA = { left: 100, top: 100, width: 200, height: 100 };
let root: Root, canvas: HTMLElement;
const reshape = vi.fn<(change: Reshaping) => void>(), tap = vi.fn();
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div class="page-canvas" style="width: 800px"><div class="overlay-shape" data-overlay-shape-id="figure"></div><div></div></div>';
  canvas = document.querySelector(".page-canvas")!;
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 1000);
  root = createRoot(canvas.lastElementChild!);
  act(() => root.render(<SelectionFrame canvas={canvas} chosen={[figure]} assets={{}} area={AREA} scale={1} reshape={reshape} tap={tap}/>));
});
afterEach(() => {
  act(() => root.unmount());
  reshape.mockClear();
  tap.mockClear();
  Reflect.deleteProperty(document, "elementsFromPoint");
  document.body.replaceChildren();
});

/** Where the hand takes hold of a grip, and what it does there so many ms later. The grip lies under a room of its own for a finger. */
function hold(name: "se" | "e" | "turn", pointerType = "touch") {
  const seen = canvas.querySelector<HTMLElement>(`[data-grip="${name}"]`)!, grips = seen.parentElement!, from = { se: [300, 200], e: [300, 150], turn: [200, 76] }[name];
  seen.getBoundingClientRect = () => new DOMRect(from[0], from[1], 0, 0);
  Object.assign(document, { elementsFromPoint: () => [seen, grips, grips.parentElement] });
  const hand = (type: string, x: number, y: number, ms: number) => act(() => {
    const event = new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 2, pointerType, clientX: from[0] + x, clientY: from[1] + y });
    Object.defineProperty(event, "timeStamp", { value: 5000 + ms });
    seen.dispatchEvent(event);
  });
  hand("pointerdown", 0, 0, 0);
  return { hand, seen };
}
/** The figure as it is drawn while its grip is pulled. */
const pulled = () => canvas.querySelector<HTMLElement>("[data-changing]") && canvas.querySelector<HTMLElement>('[data-overlay-shape-id="figure"]')!.getAttribute("style");
const size = () => reshape.mock.calls.map(([change]) => "shapes" in change && change.shapes.map(({ x, y, props }) => [x, y, ...("w" in props ? [props.w, props.h] : [])].map(Math.round)));

it("leaves the figure as it is until a finger has pulled its grip a little way, and the note hears once how it has left it", () => {
  const { hand } = hold("se");
  hand("pointermove", 6, 5, 300);
  expect(pulled()).toBeNull();
  hand("pointermove", 40, 30, 400);
  expect(pulled()).toContain("visibility: hidden");
  hand("pointerup", 44, 33, 420);
  expect(size()).toEqual([[[100, 100, 244, 133]]]);
  expect(tap).not.toHaveBeenCalled();
  expect(pulled()).toBeNull();
});

it("takes a finger which has strayed a little on a grip for a tap on what lies there", () => {
  const { hand } = hold("e");
  hand("pointermove", 7, 5, 60);
  hand("pointerup", 7, 5, 80);
  expect(tap.mock.calls).toEqual([[{ x: 307, y: 155 }]]);
  expect(reshape).not.toHaveBeenCalled();
});

it("pulls a grip with the pencil and a mouse from the first point on", () => {
  for (const pointerType of ["pen", "mouse"]) {
    const { hand } = hold("se", pointerType);
    hand("pointermove", 3, 2, 5);
    expect(pulled()).toContain("visibility: hidden");
    hand("pointerup", 3, 2, 10);
    expect(size().at(-1)).toEqual([[100, 100, 203, 102]]);
  }
});

it.each(["se", "e", "turn"] as const)("puts the figure back when the finger on the grip %s was the first of two, and says nothing of that", name => {
  const { hand, seen } = hold(name);
  hand("pointermove", 50, 30, 400);
  expect(pulled()).toContain(name === "turn" ? "rotate" : "visibility: hidden");
  act(() => callOff(seen, 2, { x: 350, y: 230 }));
  expect(pulled()).toBeNull();
  expect(canvas.querySelector('[data-overlay-shape-id="figure"]')!.getAttribute("style") ?? "").toBe("");
  // The finger is still there, and moves the paper from here on.
  hand("pointermove", 90, 80, 420);
  hand("pointerup", 90, 80, 440);
  expect(pulled()).toBeNull();
  expect([reshape.mock.calls.length, tap.mock.calls.length]).toEqual([0, 0]);
});
