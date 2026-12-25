// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OverlayGraphShape, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { createGraphShapeFromPlotBounds } from "../overlay-canvas/shapes/graph";
import { NotebookGraphSettings } from "./NotebookGraphSettings";
import { callOff } from "./second-finger";

vi.mock("mathlive", () => ({}));

/** A graph on a paper which lies at the corner of the screen, asked for a region to fill. */
const graph = createGraphShapeFromPlotBounds("graph", { x: 100, y: 200, w: 320, h: 240 }, "sine");
let root: Root, canvas: HTMLElement, doc: SigmaDocument;
const now = () => inkShapes(doc)[0] as OverlayGraphShape;
const draw = () => root.render(<NotebookGraphSettings doc={doc} shapeId="graph" drawn={now} canvas={canvas} close={() => {}}
  commit={change => { doc = change(doc); draw(); return true; }}/>);
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div class="page-canvas" style="width: 800px"></div><div></div>';
  canvas = document.querySelector(".page-canvas")!;
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 1000);
  doc = withInkShapes(createBlankDocument(), [graph]);
  root = createRoot(document.body.lastElementChild!);
  act(draw);
});
afterEach(() => { act(() => root.unmount()); document.body.replaceChildren(); });

it("fills the region which was pressed, once the finger lets go. The first of two fingers fills nothing", () => {
  act(() => document.querySelector<HTMLElement>("[data-testid=overlay-graph-fill-button]")!.click());
  const layer = canvas.querySelector<HTMLElement>("[data-picking=fill]")!, fills = () => now().props.spec.fills?.length ?? 0;
  // Between the curve and the axis, a quarter of a turn from the origin.
  const finger = (type: string, x = 300) => act(() => { layer.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 2, pointerType: "touch", clientX: x, clientY: 307 })); });
  finger("pointerdown");
  act(() => callOff(layer, 2, { x: 300, y: 307 }));
  finger("pointerup");
  expect(fills()).toBe(0);
  finger("pointerdown");
  expect(fills()).toBe(0);
  finger("pointerup", 700);
  expect(fills()).toBe(1);
});
