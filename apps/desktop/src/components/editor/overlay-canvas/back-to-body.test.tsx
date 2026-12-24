// @vitest-environment happy-dom

import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { OverlayShape } from "@/features/document";

import OverlayCanvasEditorClient from "../OverlayCanvasEditorClient";
import type { OverlayActionRequest } from "../page-overlay-types";

/**
 * 本文にキャレットが移ったあとに、図形と文字の箱を離す要求 (`backToBody`)。図形の選択が解け、紙面には
 * 「本文を書いている」ことだけを伝える。押した点は渡さない: キャレットはもう本文にあり、動かしてはいけない。
 */
const rect = (id: string, x: number) => ({
  id, type: "geo", x, y: 100, anchor: { type: "page" },
  props: { w: 200, h: 100, geo: "rectangle", fill: "solid", color: "#1133cc", labelColor: "#111111", dash: "solid", size: "m" },
} as OverlayShape);

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1200, 1000));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("lets go of what is chosen, and tells the page that its text is written in, with no point to go to", async () => {
  const ignore = () => {}, toText = vi.fn(), handled = vi.fn(), changed = vi.fn(), count = vi.fn();
  const show = async (actionRequest: OverlayActionRequest) => {
    const props: ComponentProps<typeof OverlayCanvasEditorClient> = {
      externalRevision: 0, documentId: "doc", overlay: { overlaySnapshot: { version: 1, shapes: [rect("a", 100), rect("b", 400)], assets: {} } },
      canvasWidth: 1200, canvasHeight: 1000, bleedValues: { x: 0, top: 0 }, imageInsertAreaWidth: 600, imageInsertAreaHeight: 800,
      commandRequest: null, selectPointRequest: null, imageRequest: null, actionRequest,
      onCommandHandled: ignore, onSelectPointHandled: ignore, onImageHandled: ignore,
      onActionHandled: handled, onRequestTextMode: toText, onChange: changed, onSelectedCountChange: count,
    };
    act(() => root.render(<OverlayCanvasEditorClient {...props}/>));
    await act(() => new Promise((resolve) => { setTimeout(resolve, 20); }));
  };

  await show({ id: 1, type: "selectShapes", ids: ["a", "b"] });
  expect(count).toHaveBeenLastCalledWith(2);
  expect(toText).not.toHaveBeenCalled();

  await show({ id: 2, type: "backToBody" });
  expect(count).toHaveBeenLastCalledWith(0);
  expect(host.querySelector(".overlay-selection-box")).toBeNull();
  expect(toText.mock.calls).toEqual([[]]);
  expect(handled).toHaveBeenLastCalledWith(2);
  // The figures themselves are as they were.
  expect(changed).not.toHaveBeenCalled();
});
