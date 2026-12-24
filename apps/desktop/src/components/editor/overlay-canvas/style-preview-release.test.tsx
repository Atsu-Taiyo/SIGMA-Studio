// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { OverlayShape } from "@/features/document";

import OverlayCanvasEditorClient from "../OverlayCanvasEditorClient";
import { dispatchOverlayStylePreview, type OverlayActionRequest } from "../page-overlay-types";

/**
 * 濃さのつまみを離すと、仮の見た目を外すのと同じ操作で、変更が頼まれる。変更は次の合間に図形へ入るので、
 * 仮の見た目をすぐ外すと、その間だけ図形が元の濃さに戻って見える。
 */
const figure: OverlayShape = {
  id: "figure", type: "geo", x: 100, y: 100, anchor: { type: "page" },
  props: { w: 200, h: 100, geo: "rectangle", fill: "solid", fillColor: "#3366cc", fillOpacity: 1, color: "#111111", labelColor: "#111111", dash: "solid", size: "m" },
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 1000));
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const later = () => act(() => new Promise((resolve) => { setTimeout(resolve, 50); }));

async function openWithFigureSelected() {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onActionHandled = vi.fn();
  const ignore = () => {};
  const render = (actionRequest: OverlayActionRequest | null) => root.render(
    <OverlayCanvasEditorClient
      externalRevision={0} documentId="doc" overlay={{ overlaySnapshot: { version: 1, shapes: [figure], assets: {} } }}
      canvasWidth={800} canvasHeight={1000} bleedValues={{ x: 0, top: 0 }} imageInsertAreaWidth={600} imageInsertAreaHeight={800}
      commandRequest={null} imageRequest={null} actionRequest={actionRequest}
      selectPointRequest={{ id: 1, point: { x: 150, y: 150 }, targetShapeId: "figure" }}
      onCommandHandled={ignore} onImageHandled={ignore} onActionHandled={onActionHandled} onRequestTextMode={ignore} onChange={ignore}
      onSelectPointHandled={ignore} onSelectedCountChange={ignore}
    />,
  );
  act(() => render(null));
  await later();
  const painted = () => host.querySelector('[data-overlay-shape-id="figure"] .overlay-vector-svg > *:not(defs)')?.getAttribute("fill-opacity");
  return { onActionHandled, painted, render, unmount: () => act(() => root.unmount()) };
}

const change = (id: number, fillOpacity: number): OverlayActionRequest => ({ id, type: "style", style: { fillOpacity } });

it("keeps the opacity the slider was released at until the change reaches the figure", async () => {
  const { onActionHandled, painted, render, unmount } = await openWithFigureSelected();
  act(() => dispatchOverlayStylePreview({ fillOpacity: 0.2 }));
  expect(painted()).toBe("0.2");

  act(() => {
    dispatchOverlayStylePreview(null);
    render(change(1, 0.2));
  });
  expect(onActionHandled).not.toHaveBeenCalled();
  expect(painted()).toBe("0.2");

  await later();
  expect(onActionHandled).toHaveBeenCalledWith(1);
  act(() => render(null));
  expect(painted()).toBe("0.2");
  unmount();
});

it("goes back at once when the drag ends without a change, and does not bring that opacity up again later", async () => {
  const { painted, render, unmount } = await openWithFigureSelected();
  act(() => dispatchOverlayStylePreview({ fillOpacity: 0.2 }));
  act(() => dispatchOverlayStylePreview(null));
  expect(painted()).not.toBe("0.2");

  act(() => render(change(1, 0.5)));
  expect(painted()).not.toBe("0.2");
  await later();
  expect(painted()).toBe("0.5");
  unmount();
});
