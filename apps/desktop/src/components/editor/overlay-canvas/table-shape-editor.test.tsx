// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { OverlayShape } from "@/features/document";

import { OverlayTableShapeEditor } from "./table-shape-editor";

vi.mock("mathlive", () => ({}));

const [width, height] = [200, 90];
const cell = (row: string, text: string) => ({
  id: `cell_${row}`, rowId: row, columnId: "column",
  content: [{ type: "paragraph" as const, id: `text_${row}`, children: [{ type: "text" as const, text }] }],
});
const table = {
  id: "table", type: "tableShape", x: 0, y: 0, rotation: 0,
  props: {
    w: width, h: height,
    table: {
      version: 1, kind: "plain",
      columns: [{ id: "column", width: { mode: "auto" } }],
      rows: ["a", "b", "sum"].map((id) => ({ id, height: { mode: "auto" } })),
      cells: [cell("a", "10"), cell("b", "20"), cell("sum", "=SUM(A1:A2)")],
      grid: { borderColor: "#000000", borderWidth: 1 }, defaultCellStyle: {},
    },
  },
} as unknown as Extract<OverlayShape, { type: "tableShape" }>;

let root: Root;
let frames: FrameRequestCallback[];
beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  frames = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => frames.push(callback));
  vi.spyOn(HTMLTableElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, width, height));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(
    <OverlayTableShapeEditor shape={table} editing onFocus={() => undefined} onChange={() => undefined} onResize={() => undefined} />,
  ));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const sumCell = () => document.querySelector<HTMLElement>('[data-table-cell-id="cell_sum"]')!;
const pointer = (target: EventTarget, type: string, clientY: number, pointerType?: string) => {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX: width / 2, clientY, pointerType }));
};
const nextFrame = () => frames.splice(0).forEach((frame) => frame(0));

it("shows a formula's source once it is pressed", async () => {
  expect(sumCell().textContent).toBe("30");
  await act(async () => pointer(sumCell(), "pointerdown", height - 5));
  await act(async () => nextFrame());
  await act(async () => pointer(window, "pointerup", height - 5));

  expect(sumCell().textContent).toBe("=SUM(A1:A2)");
  expect(document.activeElement).toBe(sumCell().querySelector(".ProseMirror"));
});

it("keeps showing the value when a quick drag makes the press a range before the cell has got the focus", async () => {
  await act(async () => pointer(sumCell(), "pointerdown", height - 5));
  // The browser hands over the move and then the frame, in which the cell gets the focus, before React draws again.
  await act(async () => {
    pointer(window, "pointermove", 5);
    nextFrame();
  });
  await act(async () => pointer(window, "pointerup", 5));

  expect(sumCell().textContent).toBe("30");
});

it("takes a finger which rolls a little for a tap, and puts a range back when the finger was the first of two", async () => {
  const chosen = () => Array.from(document.querySelectorAll<HTMLElement>("[data-table-cell-id]")).filter((cell) => cell.className.includes("selected")).length;
  const touch = (target: EventTarget, type: string, clientY: number) => act(async () => pointer(target, type, clientY, "touch"));
  await touch(sumCell(), "pointerdown", height - 5);
  const pressed = chosen();
  // Into the cell above.
  await touch(window, "pointermove", height - 13);
  expect(chosen()).toBe(pressed);
  await touch(window, "pointermove", 5);
  expect(chosen()).toBe(3);
  await touch(window, "pointercancel", 5);
  expect(chosen()).toBe(pressed);
  // The finger is still there, and moves the paper from here on.
  await touch(window, "pointermove", 40);
  expect(chosen()).toBe(pressed);
});
