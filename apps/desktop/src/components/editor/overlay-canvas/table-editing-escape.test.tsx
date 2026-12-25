// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { OverlayShape, PageOverlay } from "@/features/document";

import OverlayCanvasEditorClient from "../OverlayCanvasEditorClient";

vi.mock("mathlive", () => ({}));

const table = {
  id: "table", type: "tableShape", x: 100, y: 100, rotation: 0, anchor: { type: "page" },
  props: {
    w: 200, h: 60,
    table: {
      version: 1, kind: "plain",
      columns: [{ id: "column", width: { mode: "auto" } }],
      rows: ["a", "b"].map((id) => ({ id, height: { mode: "auto" } })),
      cells: ["a", "b"].map((row) => ({
        id: `cell_${row}`, rowId: row, columnId: "column",
        content: [{ type: "paragraph", id: `text_${row}`, children: [{ type: "text", text: row }] }],
      })),
      grid: { borderColor: "#000000", borderWidth: 1 }, defaultCellStyle: {},
    },
  },
} as unknown as OverlayShape;
const overlay = { overlaySnapshot: { version: 1, shapes: [table], assets: {} } } as PageOverlay;
const ignore = () => {};
const settle = (ms = 50) => act(() => new Promise((resolve) => { setTimeout(resolve, ms); }));

let root: Root;
beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 1000));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(
    <OverlayCanvasEditorClient
      externalRevision={0} documentId="doc" overlay={overlay}
      canvasWidth={800} canvasHeight={1000} bleedValues={{ x: 0, top: 0 }} imageInsertAreaWidth={600} imageInsertAreaHeight={800}
      commandRequest={null} imageRequest={null} actionRequest={null}
      selectPointRequest={{ id: 1, point: { x: 150, y: 120 }, targetShapeId: "table" }}
      onCommandHandled={ignore} onImageHandled={ignore} onSelectPointHandled={ignore} onRequestTextMode={ignore}
      onActionHandled={ignore} onChange={ignore}
    />,
  ));
  await settle();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const tableIsEdited = () => document.querySelector(".overlay-table-shape")!.classList.contains("editing");
const menu = () => document.querySelector(".overlay-table-context-menu");
const caretCell = () => document.querySelector<HTMLElement>('[data-overlay-shape-id="table"] [contenteditable="true"]')!;
const escape = () => act(async () => {
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
});

async function putCaretInCell() {
  await act(async () => {
    document.querySelector("td")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 150, clientY: 120 }));
  });
  await act(async () => caretCell().focus());
  expect(tableIsEdited()).toBe(true);
}

it("leaves the cell and keeps the table selected on Escape, as a text box does", async () => {
  await putCaretInCell();

  await escape();

  expect(tableIsEdited()).toBe(false);
  expect(document.activeElement).toBe(document.body);
  expect(document.querySelector('[data-overlay-shape-id="table"]')!.classList.contains("selected")).toBe(true);
});

it("closes only the cell's menu on Escape while that is open", async () => {
  await putCaretInCell();
  const cell = document.activeElement;
  await act(async () => { document.querySelector("td")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
  expect(menu()).not.toBeNull();

  await escape();
  // The menu gives the focus back on a timer after it has closed.
  await settle();
  expect(menu()).toBeNull();
  expect(tableIsEdited()).toBe(true);
  expect(document.activeElement).toBe(cell);

  await escape();
  expect(tableIsEdited()).toBe(false);
});
