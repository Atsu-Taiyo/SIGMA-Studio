// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OverlayGraphShape } from "../overlay-canvas/types";
import { createGraphShapeFromPlotBounds } from "../overlay-canvas/shapes/graph";
import { NotebookGraphCrop } from "./NotebookGraphCrop";

const graph = createGraphShapeFromPlotBounds("graph", { x: 100, y: 200, w: 320, h: 240 }, "sine");
const ranged = (xMax: string): OverlayGraphShape => ({ ...graph, props: { ...graph.props, spec: { ...graph.props.spec, viewBox: { ...graph.props.spec.viewBox, xMax } } } });
const canvas = document.createElement("div"), paper = document.createElement("div");
const crop = vi.fn(), close = vi.fn();
let root: Root;
const show = (graph: OverlayGraphShape) => act(async () => root.render(
  <NotebookGraphCrop graph={graph} canvas={canvas} scale={1} drawn={() => [graph]} crop={crop} close={close}/>,
));

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  paper.dataset.overlayShapeId = "graph";
  const host = document.createElement("div");
  canvas.replaceChildren(paper, host);
  document.body.replaceChildren(canvas);
  root = createRoot(host);
  await show(graph);
});
afterEach(async () => { await act(async () => root.unmount()); vi.clearAllMocks(); });

const frame = () => canvas.querySelector<HTMLElement>(".notebook-graph-crop")!;

it("takes the place of the graph on the paper while the frame is open", async () => {
  expect(paper.dataset.notebookEditing).toBe("graph2dShape");
  expect(frame().querySelectorAll("circle[fill=transparent]")).toHaveLength(8);
  await act(async () => root.render(null));
  expect(paper.dataset.notebookEditing).toBeUndefined();
  expect(crop).not.toHaveBeenCalled();
});

it("ends with a press beside the frame, and with the button", () => {
  frame().dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(close).toHaveBeenCalledTimes(1);
  canvas.querySelector<HTMLElement>("[aria-label=閉じる]")!.click();
  expect(close).toHaveBeenCalledTimes(2);
});

it("ends when the graph was changed elsewhere, and not when the same graph was read again", async () => {
  await show(structuredClone(graph));
  expect(close).not.toHaveBeenCalled();
  await show(ranged("7"));
  expect(close).toHaveBeenCalled();
});
