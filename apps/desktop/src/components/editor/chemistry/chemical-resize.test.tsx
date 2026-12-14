// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { searchChemicalTemplates } from "@/features/chemistry/catalog";
import OverlayCanvasEditorClient from "../OverlayCanvasEditorClient";
import { FLUSH_OVERLAY_CHANGES_EVENT } from "../page-overlay-types";
import { chemicalPayload } from "./insertion";

it.each(["se", "ne"])("resizes inserted phenol from %s and saves the scaled viewport", async corner => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const { spec } = searchChemicalTemplates("フェノール")[0];
  const { shapes } = chemicalPayload(spec);
  const onChange = vi.fn();
  const ignore = () => {};
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 1000));
  try {
    act(() => root.render(
      <OverlayCanvasEditorClient
        externalRevision={0} documentId="doc" overlay={{ overlaySnapshot: { version: 1, shapes, assets: {} } }}
        canvasWidth={800} canvasHeight={1000} bleedValues={{ x: 0, top: 0 }} imageInsertAreaWidth={600} imageInsertAreaHeight={800}
        commandRequest={null} imageRequest={null} actionRequest={null}
        selectPointRequest={{ id: 1, point: { x: 140, y: 160 }, targetShapeId: shapes[0].id }}
        onCommandHandled={ignore} onImageHandled={ignore} onActionHandled={ignore} onRequestTextMode={ignore} onChange={onChange}
        onSelectPointHandled={ignore} onSelectedCountChange={ignore}
      />,
    ));
    // Selection is applied in the next task.
    await act(() => new Promise<void>(resolve => { setTimeout(resolve, 0); }));
    const surface = host.querySelector<HTMLElement>(".overlay-canvas-bleed-surface")!;
    surface.setPointerCapture = vi.fn();
    surface.hasPointerCapture = vi.fn(() => true);
    surface.releasePointerCapture = vi.fn();
    const pointer = (target: Element, type: string, clientX: number, clientY: number) => act(() => {
      target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, pointerId: 1, buttons: type === "pointerup" ? 0 : 1, clientX, clientY,
      }));
    });
    const svg = () => host.querySelector(".chemical-structure-svg")!;
    const before = svg().innerHTML;
    const viewBox = svg().getAttribute("viewBox");
    const x = shapes[0].x + spec.width;
    const y = shapes[0].y + (corner === "se" ? spec.height : 0);
    const dy = corner === "se" ? 62 : -62;
    pointer(host.querySelector(`.overlay-resize-handle.${corner}`)!, "pointerdown", x, y);
    pointer(surface, "pointermove", x + 48, y + dy);
    pointer(surface, "pointerup", x + 48, y + dy);
    expect(svg().getAttribute("width")).toBe(String(spec.width + 48));
    expect(svg().getAttribute("height")).toBe(String(spec.height + 62));
    expect(svg().getAttribute("viewBox")).toBe(viewBox);
    expect(svg().innerHTML).toBe(before);
    act(() => { window.dispatchEvent(new Event(FLUSH_OVERLAY_CHANGES_EVENT)); });
    expect(onChange.mock.lastCall?.[0].overlaySnapshot.shapes[0].props).toMatchObject({
      w: spec.width + 48, h: spec.height + 62, spec,
    });
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  }
});
