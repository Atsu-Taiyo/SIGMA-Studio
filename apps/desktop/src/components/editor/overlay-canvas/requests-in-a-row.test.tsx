// @vitest-environment happy-dom

import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { OverlayShape, PageOverlay } from "@/features/document";

import OverlayCanvasEditorClient from "../OverlayCanvasEditorClient";
import type { OverlayActionRequest, OverlaySelectPointRequest } from "../page-overlay-types";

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
  vi.restoreAllMocks();
  vi.clearAllMocks();
  document.body.replaceChildren();
});

const ignore = () => {};
function render(actionRequest: OverlayActionRequest | null, selectPointRequest: OverlaySelectPointRequest | null = null) {
  const props: ComponentProps<typeof OverlayCanvasEditorClient> = {
    externalRevision: 0, documentId: "doc", overlay,
    canvasWidth: 800, canvasHeight: 1000, bleedValues: { x: 0, top: 0 }, imageInsertAreaWidth: 600, imageInsertAreaHeight: 800,
    commandRequest: null, imageRequest: null, actionRequest, selectPointRequest,
    onCommandHandled: ignore, onImageHandled: ignore, onSelectPointHandled: ignore, onRequestTextMode: ignore,
    onActionHandled, onChange,
  };
  act(() => root.render(<OverlayCanvasEditorClient {...props} />));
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
