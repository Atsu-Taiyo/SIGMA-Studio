// @vitest-environment happy-dom
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getPageMetrics, type OverlayGeoShape } from "@/features/document";
import { normalizePageLayout } from "@/lib/page-layout";
import type { OverlaySelectPointRequest } from "../page-overlay-types";
import { RunningRegionControls, type RunningFigureSurface } from "./running-region-view";

vi.mock("@/components/editor/TextFlowEditor", () => ({ TextFlowEditor: () => null }));
vi.mock("./overlay-editor-surface", () => ({
  OverlayCanvasEditor: ({ selectPointRequest }: { selectPointRequest: OverlaySelectPointRequest | null }) => (
    <output data-figure-editor={selectPointRequest?.targetShapeId} data-menu={selectPointRequest?.openContextMenu || undefined} />
  ),
}));

const NOOP = () => {};
const BAND = { left: 100, top: 40, height: 45 };
const figure = (id: string, x: number, y: number): OverlayGeoShape => ({
  id, type: "geo", x, y,
  props: { w: 90, h: 24, geo: "rectangle", fill: "solid", fillColor: "#2864dc", color: "#2864dc", labelColor: "black", dash: "solid", size: "m" },
});
const layout = normalizePageLayout({});
const metrics = getPageMetrics(layout);
const width = metrics.content.widthPx;
layout.header = {
  ...layout.header!, enabled: true, heightMm: 12,
  overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [figure("sticks_out", width - 40, 10), figure("below", 80, 60)] } },
};
/** 用紙の上の点。ヘッダーの帯の左上を原点にした図の座標で書く。 */
const at = (x: number, y: number) => ({ clientX: BAND.left + x, clientY: BAND.top + y });

describe("figures that reach outside the header band", () => {
  let cleanup = async () => {};
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this.matches(".page-running-editor-band.header") ? new DOMRect(BAND.left, BAND.top, width, BAND.height) : new DOMRect();
    });
  });
  afterEach(async () => { await cleanup(); vi.restoreAllMocks(); });

  /** 用紙側と同じつなぎ方。`taken` は、押下を帯が受け取ったか。 */
  async function mount(editingHeader = true) {
    const taken = vi.fn();
    function Paper() {
      const figures = useRef<RunningFigureSurface>(null);
      const [figureEditing, setFigureEditing] = useState(false);
      return (
        <div
          onPointerDownCapture={event => taken(figures.current?.press(event) ?? false)}
          onContextMenuCapture={event => taken(figures.current?.openMenu(event) ?? false)}
          onPointerMove={event => figures.current?.hover(event)}
        >
          <p>本文</p>
          <RunningRegionControls
            marginEditing={false} layout={layout} metrics={metrics} pageTopPx={0} pageNumber={1} totalPages={1} title="確認"
            editingKind={editingHeader ? "header" : null} editingPageNumber={1} figureSurfaceRef={figures}
            resizing={null} focusRequest={0} historyRevision={0} onEdit={NOOP} onShownOnPageChange={NOOP} onPageRangeChange={NOOP}
            onPageContentChange={NOOP} onClearPageContents={NOOP} onBlocksChange={NOOP} onContentHeightChange={NOOP}
            onEdgePointerDown={NOOP} onMarginPointerDown={NOOP} overlayCommandRequest={null} overlayImageRequest={null} overlayActionRequest={null}
            runningRegionOverlayEditing={figureEditing} onRunningRegionOverlayEditingChange={setFigureEditing} onRunningRegionOverlayChange={NOOP}
            onOverlayCommandHandled={NOOP} onOverlayImageHandled={NOOP} onOverlayActionHandled={NOOP}
          />
        </div>
      );
    }
    const host = document.createElement("div"); document.body.append(host);
    const root = createRoot(host);
    cleanup = async () => { await act(async () => root.unmount()); host.remove(); };
    await act(async () => root.render(<Paper />));
    const body = host.querySelector("p")!;
    const send = async (type: string, point: { clientX: number; clientY: number }, init: PointerEventInit = {}) => act(async () => {
      body.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", ...point, ...init }));
    });
    return { host, body, send, taken, editor: () => host.querySelector("[data-figure-editor]") };
  }

  it.each([
    ["the part past the edge of the band", "sticks_out", at(width + 20, 20)],
    ["a figure wholly below the band", "below", at(120, 72)],
  ])("picks %s", async (_name, id, point) => {
    const paper = await mount();
    await paper.send("pointermove", point);
    expect(paper.host.querySelector("[data-shape-hover]")?.getAttribute("data-overlay-shape-id")).toBe(id);
    await paper.send("pointerdown", point);
    expect(paper.taken).toHaveBeenLastCalledWith(true);
    expect(paper.editor()?.getAttribute("data-figure-editor")).toBe(id);
    expect(paper.body.hasAttribute("data-shape-cursor")).toBe(false);
  });

  it("opens the figure's own menu there", async () => {
    const paper = await mount();
    await paper.send("contextmenu", at(120, 72), { button: 2 });
    expect(paper.taken).toHaveBeenLastCalledWith(true);
    expect(paper.editor()?.getAttribute("data-figure-editor")).toBe("below");
    expect(paper.editor()?.getAttribute("data-menu")).toBe("true");
  });

  it("leaves a press that hits no figure, or a header that is not being edited, to the body", async () => {
    const paper = await mount();
    await paper.send("pointerdown", at(300, 200));
    expect(paper.taken).toHaveBeenLastCalledWith(false);
    expect(paper.editor()).toBeNull();
    await cleanup();

    const reading = await mount(false);
    await reading.send("pointerdown", at(120, 72));
    expect(reading.taken).toHaveBeenLastCalledWith(false);
    expect(reading.editor()).toBeNull();
  });
});
