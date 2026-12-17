// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { inspectSurface, type SurfaceGraph } from "./inspect-surface";

function graphPage() {
  const page = document.createElement("div");
  page.innerHTML = `<div class="paged-surface-pages"><div class="paged-surface-page-slot"><div class="paged-surface-page">
    <section class="problem-area-flow-unit with-frame first-frame-area last-frame-area">
      <div class="print-layout-section-column"><p data-sigma-doc-id="caption"></p></div>
    </section>
    <div class="overlay-shape overlay-shape-graph2dShape" data-overlay-shape-id="graph" style="left:60px;top:100px">
      <svg><g class="graph2d-ticks"><text class="graph2d-tex-label">−1</text></g></svg>
    </div>
    <div class="overlay-shape overlay-shape-text" data-overlay-shape-id="axis"></div>
    <div class="overlay-shape overlay-shape-tableShape" data-overlay-shape-id="table"></div>
  </div></div></div>`;
  const box = (selector: string, x: number, y: number, w: number, h: number) => {
    page.querySelector(selector)!.getBoundingClientRect = () => new DOMRect(x, y, w, h);
  };
  box(".paged-surface-page", 0, 0, 400, 500);
  box(".problem-area-flow-unit", 50, 50, 300, 400);
  box(".print-layout-section-column", 60, 60, 140, 380);
  box("p", 60, 60, 140, 20);
  box(".overlay-shape-graph2dShape", 60, 100, 120, 100);
  box(".graph2d-tex-label", 33, 92, 19, 16);
  box(".overlay-shape-tableShape", 15, 90, 28, 32);
  const graph: SurfaceGraph = { id: "graph", blockId: "caption", labels: ["axis"] };
  const inspect = () => inspectSurface(page, ["caption"], [graph]);
  return { box, inspect, graph, page };
}

it("includes signed tick ink in frame, neighbor and sheet checks but keeps the plot CSS origin for fit", () => {
  const { box, inspect, page } = graphPage();
  const result = inspect();
  expect(result.shapes.find(s => s.id === "graph")).toMatchObject({ left: 33, top: 92, x: 60, y: 100, right: 180 });
  expect(result.issues).toContainEqual({ page: 1, code: "overflow", id: "graph", otherId: "caption" });
  expect(result.issues).toContainEqual({ page: 1, code: "overlap", id: "table", otherId: "graph" });
  box(".graph2d-tex-label", -4, 92, 19, 16);
  expect(inspect().issues).toContainEqual({ page: 1, code: "clip", id: "graph" });
  page.querySelector(".graph2d-ticks")!.remove();
  expect(inspect().issues).toEqual([]);
});

it("checks a graph's movable axis label against its own column, not just the outer frame", () => {
  const { box, inspect, graph } = graphPage();
  box(".graph2d-tex-label", 65, 100, 15, 14);
  box(".overlay-shape-text", 195, 120, 14, 15);
  expect(inspect().issues).toContainEqual({ page: 1, code: "overflow", id: "graph", otherId: "caption" });
  box(".overlay-shape-text", 180, 120, 14, 15);
  expect(inspect().issues.some(issue => issue.code === "overflow")).toBe(false);
  box(".overlay-shape-text", 180, 446, 14, 15);
  expect(inspect().issues).toContainEqual({ page: 1, code: "overflow", id: "graph", otherId: "caption" });
  delete graph.blockId;
  expect(inspect().issues.some(issue => issue.code === "overflow")).toBe(false);
});
