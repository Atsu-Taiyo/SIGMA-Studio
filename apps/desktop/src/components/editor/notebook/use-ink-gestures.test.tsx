// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createInkLine } from "@/lib/notebook-ink";
import { callOff } from "./second-finger";
import { useInkGestures, type StrokeRequest } from "./use-ink-gestures";

// ほかのアプリの変更を取り込むと、紙の要素は作り直される。そのとき書いていた線は、次の紙で最後まで書ける (MISS.md R41)。
let root: Root;
const write = vi.fn<(request: StrokeRequest) => string>(() => "stroke");

function Tools({ canvas, note, more }: { canvas: HTMLElement; note: string; more?: Partial<Parameters<typeof useInkGestures>[0]> }) {
  const loop = useRef(null), ring = useRef(null), rubbed = useRef(null);
  useInkGestures({
    canvas, note, loop, ring, rubbed, tool: "pen", brush: "pen", eraser: "partial", eraserSize: 8, erases: { pen: true, pencil: true, highlighter: true, tape: true, shape: true },
    rectangle: false, finger: false, scratchOut: false, shapeDelay: 1, selection: [], loose: false,
    strokes: () => [], figures: () => [], begin: () => {}, stroke: ({ points }) => createInkLine(points, "pen", "#222222", 2), write, straightened: () => {}, erase: () => true,
    sketch: () => {}, lasso: () => {}, moveSelection: () => {}, slide: () => undefined, tapChosen: () => {}, tap: () => {}, fingerMoved: () => {}, ...more,
  });
  return null;
}
function page() {
  const canvas = document.createElement("div");
  canvas.className = "page-canvas";
  canvas.style.width = "400px";
  canvas.getBoundingClientRect = () => canvas.isConnected ? new DOMRect(100, 0, 400, 800) : new DOMRect();
  document.body.append(canvas);
  return canvas;
}
const show = (canvas: HTMLElement, note = "note-a") => act(() => { root.render(<Tools canvas={canvas} note={note} />); });
/** 紙の左端は画面の 100 の所にある。 */
const pen = (type: string, on: HTMLElement, x: number) => on.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: "mouse", clientX: 100 + x, clientY: 50 }));
const written = () => write.mock.calls.map(([{ points }]) => points.map(({ x }) => x));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  write.mockClear();
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); });

it("goes on with the stroke on the new page of the same note, with what was drawn until the page was found", () => {
  const before = page();
  show(before);
  pen("pointerdown", before, 10);
  pen("pointermove", before, 20);
  before.remove();
  const after = page();
  pen("pointermove", after, 30);
  show(after);
  expect(after.querySelector(".notebook-live path")).toBeTruthy();
  pen("pointermove", after, 40);
  pen("pointerup", after, 40);
  expect(written()).toEqual([[10, 20, 30, 40]]);
});

it("writes the stroke which was finished, and the next one which was begun, before the new page was found", () => {
  const before = page();
  show(before);
  pen("pointerdown", before, 10);
  pen("pointermove", before, 20);
  before.remove();
  const after = page();
  pen("pointerup", after, 20);
  pen("pointerdown", after, 60);
  show(after);
  pen("pointermove", after, 70);
  pen("pointerup", after, 70);
  expect(written()).toEqual([[10, 20], [60, 70]]);
});

it("does not take a stroke to another material", () => {
  const before = page();
  show(before);
  pen("pointerdown", before, 10);
  pen("pointermove", before, 20);
  before.remove();
  const after = page();
  show(after, "note-b");
  pen("pointermove", after, 40);
  pen("pointerup", after, 40);
  expect(written()).toEqual([]);
});

/** What a hand does on a figure which is chosen, so many ms after it has landed there at (200, 100). */
function chosen(pointerType: string, more?: Partial<Parameters<typeof useInkGestures>[0]>) {
  const canvas = page(), moveSelection = vi.fn(), tapChosen = vi.fn(), fingerMoved = vi.fn();
  canvas.innerHTML = '<div data-overlay-shape-id="figure"></div><div class="notebook-selection"></div>';
  const [figure, frame] = Array.from(canvas.children) as HTMLElement[];
  act(() => root.render(<Tools canvas={canvas} note="note-a" more={{ selection: ["figure"], moveSelection, tapChosen, fingerMoved, ...more }}/>));
  const hand = (type: string, x: number, ms: number, on = frame) => {
    const event = new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 2, pointerType, isPrimary: true, clientX: 200 + x, clientY: 100 });
    Object.defineProperty(event, "timeStamp", { value: 5000 + ms });
    on.dispatchEvent(event);
  };
  return { canvas, frame, hand, moveSelection, tapChosen, fingerMoved, seen: () => [figure.style.translate, frame.style.translate, canvas.hasAttribute("data-notebook-moving")] };
}
const LIES = ["", "", false];

it("moves what is chosen with a finger once it has gone a little way, and brings it under the finger again", () => {
  const { hand, seen, moveSelection, tapChosen } = chosen("touch");
  hand("pointerdown", 0, 0);
  hand("pointermove", 8, 300);
  expect(seen()).toEqual(LIES);
  hand("pointermove", 15, 320);
  expect(parseFloat(seen()[0] as string)).toBeCloseTo(10);
  hand("pointermove", 40, 340);
  expect(seen()).toEqual(["40px 0px", "40px 0px", true]);
  hand("pointerup", 40, 350);
  expect(moveSelection.mock.calls).toEqual([[40, 0]]);
  expect(tapChosen).not.toHaveBeenCalled();
  expect(seen()).toEqual(LIES);
});

it("takes a finger which has strayed a little for a tap, and gives one which was quick the way it has gone", () => {
  const { hand, seen, moveSelection, tapChosen } = chosen("touch");
  hand("pointerdown", 0, 0); hand("pointermove", 9, 60); hand("pointerup", 9, 80);
  expect([tapChosen.mock.calls.length, moveSelection.mock.calls.length]).toEqual([1, 0]);
  // Until now it could still have been the first of two.
  hand("pointerdown", 0, 1000); hand("pointermove", 20, 1010);
  expect(seen()).toEqual(LIES);
  hand("pointerup", 20, 1020);
  expect([tapChosen.mock.calls.length, moveSelection.mock.calls]).toEqual([1, [[20, 0]]]);
});

it("moves it with the pencil and a mouse from the first point on", () => {
  for (const pointerType of ["pen", "mouse"]) {
    const { hand, seen, moveSelection } = chosen(pointerType);
    hand("pointerdown", 0, 0); hand("pointermove", 2, 5);
    expect(seen()).toEqual(["2px 0px", "2px 0px", true]);
    hand("pointermove", 9, 10); hand("pointerup", 9, 15);
    expect(moveSelection.mock.calls).toEqual([[9, 0]]);
  }
});

it("puts it back when the finger was the first of two, and says nothing of that: neither that it moved nor that the page did", () => {
  const { canvas, frame, hand, seen, moveSelection, tapChosen, fingerMoved } = chosen("touch");
  hand("pointerdown", 0, 0); hand("pointermove", 40, 300);
  expect(seen()[0]).toBe("40px 0px");
  callOff(frame, 2, { x: 240, y: 100 });
  expect(seen()).toEqual(LIES);
  hand("pointermove", 60, 320); hand("pointerup", 60, 340);
  expect(seen()).toEqual(LIES);
  // One which began nothing on the paper, and one with which iPadOS scrolls.
  hand("pointerdown", 0, 1000, canvas); callOff(canvas, 2, { x: 200, y: 100 });
  expect([moveSelection, tapChosen, fingerMoved].map(told => told.mock.calls.length)).toEqual([0, 0, 0]);
  hand("pointerdown", 0, 2000, canvas); hand("pointercancel", 0, 2010, canvas);
  expect(fingerMoved).toHaveBeenCalledOnce();
});

it("gives up no figure which nobody was drawing when the second finger lands beside one which was moved: that would let go of what is chosen", () => {
  const sketch = vi.fn(), { frame, hand, seen } = chosen("touch", { tool: "shape", sketch });
  hand("pointerdown", 0, 0); hand("pointermove", 40, 300);
  callOff(frame, 2, { x: 240, y: 100 });
  expect(seen()).toEqual(LIES);
  expect(sketch).not.toHaveBeenCalled();
});

/** What the red pointer is told: the places it has gone on to, with what the hand does. */
function pointing(more?: Partial<Parameters<typeof useInkGestures>[0]>) {
  const told: (string | number)[][] = [];
  const point: Parameters<typeof useInkGestures>[0]["point"] = (on, state) => { told.push([state, ...on.map(({ x }) => x)]); };
  const tools = { tool: "pointer", brush: undefined, stroke: () => undefined, point, ...more } as const;
  const show = (canvas: HTMLElement, note = "note-a") => act(() => root.render(<Tools canvas={canvas} note={note} more={tools}/>));
  return { told, show };
}

it("the red pointer hears of the first place at once, then only of what is new, and nothing is written", () => {
  const canvas = page(), { told, show } = pointing();
  show(canvas);
  pen("pointerdown", canvas, 10);
  expect(told).toEqual([["drawn", 10]]);
  pen("pointermove", canvas, 20);
  pen("pointermove", canvas, 30);
  // A trembling hand which rests goes nowhere.
  pen("pointermove", canvas, 30.2);
  pen("pointerup", canvas, 30);
  expect(told).toEqual([["drawn", 10], ["drawn", 20], ["drawn", 30], ["lifted"]]);
  expect(written()).toEqual([]);
  expect(canvas.querySelector(".notebook-live")).toBeNull();
});

it("a finger points where fingers write, and a second one beside it calls that off: both zoom the page", () => {
  const canvas = page(), { told, show } = pointing({ finger: true });
  show(canvas);
  const finger = (type: string, id: number, x: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: "touch", isPrimary: id === 2, clientX: 100 + x, clientY: 50 }));
  finger("pointerdown", 2, 10); finger("pointermove", 2, 30);
  finger("pointerdown", 3, 200);
  expect(told).toEqual([["drawn", 10], ["drawn", 30], ["off"]]);
  finger("pointermove", 2, 60); finger("pointermove", 3, 260); finger("pointerup", 2, 60); finger("pointerup", 3, 260);
  expect(told).toHaveLength(3);
  // The next one points again.
  finger("pointerdown", 2, 80); finger("pointerup", 2, 80);
  expect(told.slice(3)).toEqual([["drawn", 80], ["lifted"]]);
});

it("without that, a finger moves the page and points at nothing", () => {
  const canvas = page(), { told, show } = pointing();
  show(canvas);
  for (const [type, x] of [["pointerdown", 10], ["pointermove", 60], ["pointerup", 60]] as const)
    canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 2, pointerType: "touch", isPrimary: true, clientX: 100 + x, clientY: 50 }));
  expect(told).toEqual([]);
});

it("points on over the new page of the same note, and says nothing twice", () => {
  const before = page(), { told, show } = pointing();
  show(before);
  pen("pointerdown", before, 10);
  pen("pointermove", before, 20);
  before.remove();
  const after = page();
  pen("pointermove", after, 30);
  show(after);
  pen("pointermove", after, 40);
  pen("pointerup", after, 40);
  expect(told).toEqual([["drawn", 10], ["drawn", 20], ["drawn", 30], ["drawn", 40], ["lifted"]]);
});
