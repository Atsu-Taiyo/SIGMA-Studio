// @vitest-environment happy-dom

import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { OverlayShape } from "@/features/document";

import OverlayCanvasEditorClient from "../OverlayCanvasEditorClient";

/** 回すつまみを引いている間だけ、ポインターの横に角度を出す。実際の編集面でつまみを引いて確かめる。 */
const rect = (id: string, x: number, degrees = 0): OverlayShape => ({
  id, type: "geo", x, y: 100, rotation: degrees * Math.PI / 180, anchor: { type: "page" },
  props: { w: 200, h: 100, geo: "rectangle", fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "m" },
} as OverlayShape);
const ignore = () => {};
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // 紙の座標と画面の座標が同じになる大きさ。
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1200, 1000));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

async function select(shapes: OverlayShape[]) {
  const props: ComponentProps<typeof OverlayCanvasEditorClient> = {
    externalRevision: 0,
    documentId: "doc",
    overlay: { overlaySnapshot: { version: 1, shapes, assets: {} } },
    canvasWidth: 1200,
    canvasHeight: 1000,
    bleedValues: { x: 0, top: 0 },
    imageInsertAreaWidth: 600,
    imageInsertAreaHeight: 800,
    commandRequest: null,
    selectPointRequest: null,
    imageRequest: null,
    actionRequest: { id: 1, type: "selectShapesForBlocks", blockIds: [], allShapes: true },
    arrangeShortcutLabels: {},
    onCommandHandled: ignore,
    onSelectPointHandled: ignore,
    onImageHandled: ignore,
    onActionHandled: ignore,
    onRequestTextMode: ignore,
    onChange: ignore,
  };
  act(() => root.render(<OverlayCanvasEditorClient {...props} />));
  await act(() => new Promise((resolve) => { setTimeout(resolve, 20); }));
}

/** 選んだものの真ん中 (cx, 150) から見て、真上から右回りに `degrees` の所にポインターを置く。 */
function pointer(type: string, cx: number, degrees: number, more: PointerEventInit = {}) {
  const angle = (degrees - 90) * Math.PI / 180;
  const target = host.querySelector(type === "pointerdown" ? ".overlay-rotate-handle" : ".overlay-canvas-bleed-surface")!;
  act(() => {
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, buttons: type === "pointerup" ? 0 : 1,
      clientX: cx + Math.cos(angle) * 80, clientY: 150 + Math.sin(angle) * 80, ...more,
    }));
  });
}
const shown = () => host.querySelector(".overlay-drag-readout")?.textContent ?? null;

it("shows how the shape lies beside the pointer, only while it is being turned", async () => {
  await select([rect("a", 100, 10)]);
  expect(shown()).toBeNull();
  pointer("pointerdown", 200, 10);
  expect(shown()).toBe("10°");
  pointer("pointermove", 200, 47);
  expect(shown()).toBe("47°");
  const readout = host.querySelector<HTMLElement>(".overlay-drag-readout")!;
  const angle = (47 - 90) * Math.PI / 180;
  expect(parseFloat(readout.style.left)).toBeCloseTo(200 + Math.cos(angle) * 80 + 16, 3);
  expect(parseFloat(readout.style.top)).toBeCloseTo(150 + Math.sin(angle) * 80 + 16, 3);
  // Shift で止まっている角度を出す。ポインターのある角度ではない。
  pointer("pointermove", 200, 47, { shiftKey: true });
  expect(shown()).toBe("45°");
  pointer("pointermove", 200, -30);
  expect(shown()).toBe("-30°");
  pointer("pointerup", 200, -30);
  expect(shown()).toBeNull();
});

it("shows how far several shapes have been turned", async () => {
  await select([rect("a", 100, 30), rect("b", 500, 30)]);
  pointer("pointerdown", 400, 0);
  expect(shown()).toBe("0°");
  pointer("pointermove", 400, 25);
  expect(shown()).toBe("25°");
  pointer("pointerup", 400, 25);
  expect(shown()).toBeNull();
});
