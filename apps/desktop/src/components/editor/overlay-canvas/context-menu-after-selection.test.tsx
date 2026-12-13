// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { OverlayShape } from "@/features/document";

import OverlayCanvasEditorClient from "../OverlayCanvasEditorClient";

/**
 * A click on a figure in the page hands the page to the drawing canvas, which then carries the selection
 * out in a task of its own. A right click can come in between, above all while a 3D figure is being drawn.
 */
const figures: OverlayShape[] = [100, 400].map((x, index) => ({
  id: `figure_${index}`, type: "geo", x, y: 100, anchor: { type: "page" },
  props: { w: 200, h: 100, geo: "rectangle", fill: "solid", color: "#1133cc", labelColor: "#111111", dash: "solid", size: "m" },
}));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 1000));
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it.each([
  ["the figure just clicked", 0],
  ["another figure", 1],
])("keeps the menu of %s open when it was opened before the selection was carried out", async (_, index) => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onSelectPointHandled = vi.fn();
  const onSelectedCountChange = vi.fn();
  const ignore = () => {};
  act(() => root.render(
    <OverlayCanvasEditorClient
      externalRevision={0} documentId="doc" overlay={{ overlaySnapshot: { version: 1, shapes: figures, assets: {} } }}
      canvasWidth={800} canvasHeight={1000} bleedValues={{ x: 0, top: 0 }} imageInsertAreaWidth={600} imageInsertAreaHeight={800}
      commandRequest={null} imageRequest={null} actionRequest={null}
      selectPointRequest={{ id: 1, point: { x: 150, y: 150 }, targetShapeId: "figure_0" }}
      onCommandHandled={ignore} onImageHandled={ignore} onActionHandled={ignore} onRequestTextMode={ignore} onChange={ignore}
      onSelectPointHandled={onSelectPointHandled} onSelectedCountChange={onSelectedCountChange}
    />,
  ));
  expect(onSelectPointHandled).not.toHaveBeenCalled();

  act(() => {
    host.querySelector(".overlay-canvas-bleed-surface")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 150 + index * 300, clientY: 150 }),
    );
  });
  expect(document.querySelector('[role="menu"]')).not.toBeNull();

  await act(() => new Promise((resolve) => { setTimeout(resolve, 50); }));
  expect(document.querySelector('[role="menu"]')).not.toBeNull();
  expect(onSelectPointHandled.mock.calls).toEqual([[1, true]]);
  act(() => root.unmount());
});
