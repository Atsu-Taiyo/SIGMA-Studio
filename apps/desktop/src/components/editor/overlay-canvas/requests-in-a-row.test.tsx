// @vitest-environment happy-dom

import type { Editor } from "@tiptap/core";
import { Selection } from "@tiptap/pm/state";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { OverlayShape, PageOverlay } from "@/features/document";

import OverlayCanvasEditorClient from "../OverlayCanvasEditorClient";
import { FLUSH_OVERLAY_CHANGES_EVENT, type OverlayActionRequest, type OverlaySelectPointRequest } from "../page-overlay-types";

/**
 * The selection card asks the drawing canvas for one thing at a time, and the canvas carries it out in a task
 * of its own. While the computer is busy, the next choice can be made before that task has run.
 */
const figure: OverlayShape = {
  id: "figure", type: "geo", x: 100, y: 100, anchor: { type: "page" },
  props: { w: 200, h: 100, geo: "rectangle", fill: "solid", color: "#1133cc", labelColor: "#111111", dash: "solid", size: "m" },
};
const overlay = { overlaySnapshot: { version: 1, shapes: [figure], assets: {} } } as PageOverlay;
const thick: OverlayActionRequest = { id: 1, type: "style", style: { size: "xl" } };
const dashed: OverlayActionRequest = { id: 2, type: "style", style: { dash: "dashed" } };

let root: Root;
const onActionHandled = vi.fn<(requestId: number) => void>();
const onChange = vi.fn<(overlay: PageOverlay) => void>();
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 1000));
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  document.body.replaceChildren();
});

const ignore = () => {};
type Props = ComponentProps<typeof OverlayCanvasEditorClient>;
function show(actionRequest: OverlayActionRequest | null, selectPointRequest: OverlaySelectPointRequest | null, more: Partial<Props>) {
  const props: Props = {
    externalRevision: 0, documentId: "doc", overlay,
    canvasWidth: 800, canvasHeight: 1000, bleedValues: { x: 0, top: 0 }, imageInsertAreaWidth: 600, imageInsertAreaHeight: 800,
    commandRequest: null, imageRequest: null, actionRequest, selectPointRequest,
    onCommandHandled: ignore, onImageHandled: ignore, onSelectPointHandled: ignore, onRequestTextMode: ignore,
    onActionHandled, onChange, ...more,
  };
  root.render(<OverlayCanvasEditorClient {...props} />);
}
function render(actionRequest: OverlayActionRequest | null, selectPointRequest: OverlaySelectPointRequest | null = null, more: Partial<Props> = {}) {
  act(() => show(actionRequest, selectPointRequest, more));
}
const settle = (ms = 50) => act(() => new Promise((resolve) => { setTimeout(resolve, ms); }));
const savedFigure = () => onChange.mock.lastCall?.[0].overlaySnapshot?.shapes.find(({ id }) => id === "figure")?.props;

it("carries out a request that the next one overtook, and in the order they were made", async () => {
  render(null, { id: 1, point: { x: 150, y: 150 }, targetShapeId: "figure" });
  await settle();

  render(thick);
  render(dashed);
  await settle(400);

  expect(onActionHandled.mock.calls).toEqual([[1], [2]]);
  expect(savedFigure()).toMatchObject({ size: "xl", dash: "dashed" });
});

it("carries out a request once, also when the next one comes before the page has put it away", async () => {
  render(null, { id: 1, point: { x: 150, y: 150 }, targetShapeId: "figure" });
  await settle();

  render(thick);
  render(thick);
  await settle();
  render(thick);
  render(dashed);
  await settle(400);

  expect(onActionHandled.mock.calls).toEqual([[1], [2]]);
  expect(savedFigure()).toMatchObject({ size: "xl", dash: "dashed" });
});

it("keeps the later of two requests when the save of the first comes back just as the later one is carried out", () => {
  // The clock moves only where this test moves it. The order is then the same on a busy computer.
  vi.useFakeTimers();
  const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
  render(null, { id: 1, point: { x: 150, y: 150 }, targetShapeId: "figure" });
  pass(50);
  render(thick);
  pass(50);
  expect(onChange).not.toHaveBeenCalled();

  render(dashed);
  act(() => {
    // The first change is saved. The later one still waits for its own task, which runs next.
    window.dispatchEvent(new Event(FLUSH_OVERLAY_CHANGES_EVENT));
    const back = structuredClone(onChange.mock.lastCall![0]);
    vi.advanceTimersByTime(5);
    // One drawing gets both: the later change, and the document that knows only the first.
    show(dashed, null, { overlay: back });
  });
  pass(400);

  expect(onActionHandled.mock.calls).toEqual([[1], [2]]);
  expect(savedFigure()).toMatchObject({ size: "xl", dash: "dashed" });
});

it("saves a request that is carried out just as the text moves the figure along", async () => {
  const hung = { ...figure, anchor: { type: "block", blockId: "body", dx: 100, dy: 0 } } as OverlayShape;
  const blockAnchorScopeElement = document.body.appendChild(document.createElement("div"));
  /** The figure hangs from this block of the text. */
  const textAt = (top: number): Partial<Props> => {
    const block = { id: "body", top, left: 0, width: 600, height: 30 };
    return {
      overlay: { overlaySnapshot: { version: 1, shapes: [hung], assets: {} } } as PageOverlay,
      blockAnchorScopeElement, bodyBlockRects: new Map([["body", block]]), bodyAnchorableBlocks: [block], bodyLinesAreSettled: () => true,
    };
  };
  const [before, after] = [textAt(100), textAt(140)];
  after.overlay = before.overlay;
  render(null, { id: 1, point: { x: 150, y: 150 }, targetShapeId: "figure" }, before);
  await settle();
  expect(onChange).not.toHaveBeenCalled();

  render(thick, null, before);
  await act(async () => {
    // The request is carried out in a task of its own. The text has moved by the time that is drawn.
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    show(thick, null, after);
  });
  await settle(400);

  expect(onActionHandled.mock.calls).toEqual([[1]]);
  expect(savedFigure()).toMatchObject({ size: "xl" });
});

it("gives the caret back to a box which is to be written in again before it has closed", async () => {
  const box = {
    id: "box", type: "text", x: 100, y: 100, anchor: { type: "page" },
    props: { w: 200, h: 30, size: "m", color: "#111111", blocks: [{ id: "line", type: "paragraph", children: [{ type: "text", text: "箱1" }] }] },
  } as OverlayShape;
  const page: Partial<Props> = { overlay: { overlaySnapshot: { version: 1, shapes: [box], assets: {} } } as PageOverlay };
  const write = (id: number): OverlayActionRequest => ({ id, type: "writeTextAtPoint", point: { x: 150, y: 110 } });
  const editor = () => document.querySelector<HTMLElement & { editor: Editor }>("[data-overlay-shape-id=box] .ProseMirror")!;
  /** The box opens in one drawing, and its editor comes with the next. */
  const opened = async () => { for (let i = 0; i < 4; i += 1) await settle(); };
  render(write(1), null, page);
  await opened();
  expect(document.activeElement).toBe(editor());

  // The body of the page takes the caret, and the box is pressed again before the page has let go of it.
  act(() => { editor().editor.commands.setTextSelection(1); document.body.appendChild(document.createElement("input")).focus(); });
  expect(document.activeElement).not.toBe(editor());
  render({ id: 2, type: "backToBody" }, null, page);
  render(write(3), null, page);
  await opened();

  expect(onActionHandled.mock.calls).toEqual([[1], [2], [3]]);
  expect(document.activeElement).toBe(editor());
  const { selection, doc } = editor().editor.state;
  expect(selection.eq(Selection.atEnd(doc))).toBe(true);
});
