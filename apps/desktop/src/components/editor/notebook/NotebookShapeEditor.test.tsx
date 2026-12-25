// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DocumentHistoryController, type OverlayShape, type SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { callOff } from "./second-finger";
import { isWritten, NotebookShapeEditor } from "./NotebookShapeEditor";

vi.mock("mathlive", () => ({}));

/** A line of a table which is written in, pulled with one finger. The screen shows the paper as large as it is. */
type Table = Extract<OverlayShape, { type: "tableShape" }>;
const ids = (name: string, count: number) => Array.from({ length: count }, (_, i) => name + i);
const table = {
  id: "table", type: "tableShape", x: 100, y: 100,
  props: {
    w: 200, h: 90,
    table: {
      version: 1, kind: "plain",
      columns: ids("c", 2).map(id => ({ id, width: { mode: "fixed", value: 100 } })), rows: ids("r", 2).map(id => ({ id, height: { mode: "fixed", value: 45 } })),
      cells: ids("r", 2).flatMap(rowId => ids("c", 2).map(columnId => ({ id: rowId + columnId, rowId, columnId, content: [{ type: "paragraph", id: `${rowId}${columnId}p`, children: [] }] }))),
      grid: { borderColor: "#000000", borderWidth: 1 }, defaultCellStyle: {},
    },
  },
} as unknown as Table;

let root: Root, canvas: HTMLElement, doc: SigmaDocument, history: DocumentHistoryController<SigmaDocument, null>, writes: number;
const now = () => inkShapes(doc)[0] as Table;
function commit(change: (doc: SigmaDocument) => SigmaDocument, options?: { coalesce?: boolean; historyGroup?: string }) {
  const next = change(doc);
  if (next === doc) return false;
  if (!options?.coalesce) history.record({ document: doc, selection: null }, options?.historyGroup ? { coalescingKey: options.historyGroup } : undefined);
  doc = next;
  writes++;
  draw();
  return true;
}
const draw = () => {
  const shape = now();
  root.render(isWritten(shape) && <NotebookShapeEditor shape={shape} canvas={canvas} scale={1} commit={commit} close={() => {}} chart={() => {}}/>);
};
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(HTMLTableElement.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(shown().x, 100, shown().w, 90));
  doc = withInkShapes(createBlankDocument(), [table]);
  history = new DocumentHistoryController(20);
  writes = 0;
  canvas = document.body.appendChild(document.createElement("div"));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(draw);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const shown = () => {
  const { style } = document.querySelector<HTMLElement>(".notebook-shape-editor")!;
  return { x: parseFloat(style.left), w: parseFloat(style.width), columns: Array.from(document.querySelectorAll<HTMLElement>(".notebook-shape-editor col"), col => parseFloat(col.style.width)) };
};
const lines = () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="overlay-table-column-boundary"]'));
/** What a hand does once it has been there for a while. */
const send = (on: EventTarget, type: string, x: number, pointerType = "touch") => act(() => {
  const event = new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 2, pointerType, clientX: x, clientY: 160 });
  if (type !== "pointerdown") Object.defineProperty(event, "timeStamp", { value: event.timeStamp + 1000 });
  on.dispatchEvent(event);
});
const LAID = { x: 100, w: 200, columns: [100, 100] };

it("follows a finger, and the note hears of it once that has left", () => {
  send(lines()[2], "pointerdown", 300);
  send(window, "pointermove", 308);
  expect(shown()).toEqual(LAID);
  for (const x of [320, 330, 340]) send(window, "pointermove", x);
  expect(shown()).toEqual({ x: 100, w: 240, columns: [100, 140] });
  expect(writes).toBe(0);
  send(window, "pointerup", 344);
  expect(shown()).toEqual({ x: 100, w: 244, columns: [100, 144] });
  expect([writes, now().props.w]).toEqual([1, 244]);
  expect(history.undo({ document: doc, selection: null })?.document.pageLayout?.overlay?.overlaySnapshot?.shapes[0].props).toMatchObject({ w: 200 });
});

it.each([
  ["the left edge", 0, 100, [80, 70, 60], { x: 60, w: 240, columns: [140, 100] }],
  ["the line between two columns", 1, 200, [180, 170, 160], { x: 100, w: 200, columns: [60, 140] }],
  ["the right edge", 2, 300, [320, 330, 340], { x: 100, w: 240, columns: [100, 140] }],
] as const)("lies as before when the finger on %s was the first of two, and nothing is left to undo", (_, line, from, to, pulled) => {
  const before = doc;
  send(lines()[line], "pointerdown", from);
  for (const x of to) send(window, "pointermove", x);
  expect(shown()).toEqual(pulled);
  act(() => callOff(canvas, 2, { x: to[2], y: 160 }));
  expect(shown()).toEqual(LAID);
  // The finger is still there, and moves the paper from here on.
  send(window, "pointermove", to[2] + 30);
  send(window, "pointerup", to[2] + 30);
  expect(shown()).toEqual(LAID);
  expect(doc).toBe(before);
  expect([writes, history.undoDepth]).toEqual([0, 0]);
});

it("is changed by a mouse and the pencil from the first pixel on", () => {
  for (const [i, hand] of ["mouse", "pen"].entries()) {
    send(lines()[2], "pointerdown", 300, hand);
    send(window, "pointermove", 302, hand);
    expect(now().props.w).toBe(202 + 2 * i);
    send(window, "pointerup", 302, hand);
    expect(writes).toBe(1 + i);
  }
});
