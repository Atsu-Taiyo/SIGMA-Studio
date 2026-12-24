// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OverlayShape } from "@/features/document";
import { createResolvedOverlayView, type ResolvedOverlayView } from "../overlay-canvas/view-cache";
import { PageList } from "./PageList";
import { usePublishPageView } from "./page-view";

let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // Every picture is in sight.
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private readonly tell: (entries: { isIntersecting: boolean }[]) => void) {}
    observe() { this.tell([{ isIntersecting: true }]); }
    disconnect() {}
  });
  document.body.innerHTML = '<div id="room"></div>';
  root = createRoot(document.querySelector("#room")!);
});
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals(); });

function Paper({ view }: { view: ResolvedOverlayView }) {
  const canvas = useRef<HTMLDivElement>(null);
  usePublishPageView(canvas, view);
  return <div className="page-canvas" ref={canvas} data-page-stride="1100" data-page-height="1000" style={{ width: 600 }}>
    <div className="page-flow"><div className="ProseMirror text-flow-editor"><p data-sigma-doc-id="p">文</p></div></div>
  </div>;
}
const rectangle = (id: string, more: Partial<OverlayShape>) => ({ id, type: "geo", x: 10, y: 20, ...more,
  props: { w: 40, h: 30, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" } }) as OverlayShape;

it("shows a figure where the paper has it, and not where the document has stored it: with its text on a later page, behind the text or before it", () => {
  const onText = { type: "block" as const, blockId: "p", dx: 0, dy: 5 };
  const view = createResolvedOverlayView({ overlaySnapshot: { version: 1, assets: {}, shapes: [rectangle("fixed", {}), rectangle("before", { anchor: onText }),
    rectangle("behind", { anchor: onText, stackLayer: "background" }), rectangle("hidden", { hidden: true })] } },
  new Map([["p", { id: "p", left: 60, top: 1300, width: 480, height: 30 }]]), { canvasHeight: 2200, canvasWidth: 600, pageGapPx: 100, pageHeightPx: 1000, revision: 1 });
  act(() => root.render(<Paper view={view}/>));
  const canvas = document.querySelector<HTMLElement>(".page-canvas")!;
  canvas.querySelector("p")!.getBoundingClientRect = () => new DOMRect(60, 1300, 480, 30);
  act(() => root.render(<><Paper view={view}/><PageList canvas={canvas} pageCount={2} currentPage={1} backgrounds={[]} go={() => {}} act={() => {}} disabled={{}}/></>));

  const pages = [...document.querySelectorAll(".notebook-thumb-page")];
  const figures = (page: Element) => [...page.querySelectorAll<HTMLElement>("[data-overlay-shape-id]")].map(({ dataset }) => dataset.overlayShapeId);
  expect(pages.map(figures)).toEqual([["fixed"], ["behind", "before"]]);
  expect([...pages[1].querySelectorAll("p, [data-overlay-shape-id]")].map(el => el.matches("p") ? "text" : "figure")).toEqual(["figure", "text", "figure"]);
  const before = pages[1].querySelector<HTMLElement>('[data-overlay-shape-id="before"]')!, layer = before.closest<HTMLElement>(".notebook-page-marks[data-front]")!;
  expect([before.style.left, before.style.top, layer.style.top]).toEqual(["60px", "1305px", "-1100px"]);
});
