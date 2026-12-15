// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { inspectSurface } from "./inspect-surface";

it("checks a formula against its table cell even when the table fits the page", () => {
  const surface = document.createElement("div");
  surface.innerHTML = `<div class="paged-surface-pages"><div class="paged-surface-page-slot"><div class="paged-surface-page">
    <div class="overlay-shape overlay-shape-tableShape" data-overlay-shape-id="table">
      <table><tbody><tr><td><span class="ML__latex"></span></td></tr></tbody></table>
    </div></div></div></div>`;
  for (const node of surface.querySelectorAll("*")) {
    node.getBoundingClientRect = () => new DOMRect(0, 0, node.matches("td") ? 40 : 100, 60);
  }
  expect(inspectSurface(surface, []).issues).toEqual([{ page: 1, code: "clip", id: "table" }]);
});

it("locates overflow, clipped and overlapping drawings, math errors and unreserved blanks on their actual page", () => {
  const surface = document.createElement("div");
  surface.innerHTML = `<div class="paged-surface-pages">
    <div class="paged-surface-page-slot"><div class="paged-surface-page"></div></div>
    <div class="paged-surface-page-slot"><div class="paged-surface-page">
      <p data-sigma-doc-id="blank"></p>
      <p data-sigma-doc-id="slot"></p>
      <p data-sigma-doc-id="formula"><span class="ML__latex ML__error"></span></p>
      <div class="overlay-shape overlay-shape-image" data-overlay-shape-id="photo" style="left:85px;top:10px"></div>
    </div></div></div>`;
  for (const node of surface.querySelectorAll("*")) {
    node.getBoundingClientRect = () => node.matches(".paged-surface-page") ? new DOMRect(0, 0, 100, 100)
      : node.matches(".overlay-shape") ? new DOMRect(85, 10, 30, 20)
      : node.matches(".ML__latex") ? new DOMRect(50, 10, 45, 15)
      : new DOMRect(0, 10, 70, 15);
  }
  const { issues, shapes, blocks } = inspectSurface(surface, ["slot"]);
  expect(issues).toEqual(expect.arrayContaining([
    { page: 2, code: "blank", id: "blank" },
    { page: 2, code: "clip", id: "photo" },
    { page: 2, code: "math", id: "formula" },
    { page: 2, code: "overflow", id: "formula" },
    { page: 2, code: "overlap", id: "formula", otherId: "photo" },
  ]));
  expect(issues.some(issue => issue.id === "slot")).toBe(false);
  expect(shapes).toEqual([{ page: 2, id: "photo", x: 85, y: 10, left: 85, right: 115, top: 10 }]);
  expect(blocks.find(b => b.id === "formula")).toMatchObject({ page: 2, left: 0, width: 70, textBottom: 25 });
});

it("estimates the extra space below a drawing for the following line", () => {
  const surface = document.createElement("div");
  surface.innerHTML = `<div class="paged-surface-pages"><div class="paged-surface-page-slot"><div class="paged-surface-page">
    <p data-sigma-doc-id="next"><span class="katex"></span></p>
    <div class="overlay-shape overlay-shape-image" data-overlay-shape-id="figure"></div>
  </div></div></div>`;
  for (const node of surface.querySelectorAll("*")) {
    node.getBoundingClientRect = () => node.matches(".paged-surface-page") ? new DOMRect(0, 0, 300, 400)
      : node.matches(".overlay-shape") ? new DOMRect(15, 20, 100, 100.25) : new DOMRect(0, 95, 250, 20);
  }
  expect(inspectSurface(surface, []).issues).toContainEqual({
    page: 1, code: "overlap", id: "figure", otherId: "next", additionalSpacePx: 26,
  });
});

it("measures a graph with its tick numbers, and reports the problem frame edge they cross", () => {
  const surface = document.createElement("div");
  surface.innerHTML = `<div class="paged-surface-pages"><div class="paged-surface-page-slot"><div class="paged-surface-page">
    <section class="print-problem-area with-frame" data-sigma-doc-id="problem" data-problem-source-id="problem"></section>
    <section class="print-problem-area with-frame" data-problem-source-id="problem"></section>
    <div class="overlay-shape overlay-shape-graph2dShape" data-overlay-shape-id="graph" style="left:52px;top:120px">
      <svg class="graph2d-svg"><foreignObject class="graph2d-tex-label" id="tick"></foreignObject></svg>
    </div></div></div></div>`;
  let tick = new DOMRect(36, 150, 20, 16);
  const frames = [new DOMRect(50, 20, 300, 100), new DOMRect(50, 120, 300, 200)];
  for (const node of surface.querySelectorAll("*")) {
    node.getBoundingClientRect = () => node.matches(".paged-surface-page") ? new DOMRect(0, 0, 400, 600)
      : node.matches("section") ? frames[[...surface.querySelectorAll("section")].indexOf(node as HTMLElement)]
      : node.matches(".overlay-shape") ? new DOMRect(60, 130, 200, 120)
      : node.matches("#tick") ? tick : new DOMRect(0, 0, 0, 0);
  }
  const { issues, shapes } = inspectSurface(surface, []);
  // The two areas of one frame are one rectangle, so the shared edge between them is not crossed.
  expect(issues).toEqual([{ page: 1, code: "overflow", id: "graph", otherId: "problem", directions: ["left"] }]);
  expect(shapes).toEqual([{ page: 1, id: "graph", x: 52, y: 120, left: 36, right: 260, top: 130 }]);

  // Labels with room inside the frame pass.
  tick = new DOMRect(62, 150, 20, 16);
  expect(inspectSurface(surface, []).issues).toEqual([]);

  // A graph whose plot is centred outside the frame was put there on purpose.
  tick = new DOMRect(36, 150, 20, 16);
  frames[0] = new DOMRect(200, 20, 150, 100);
  frames[1] = new DOMRect(200, 120, 150, 200);
  expect(inspectSurface(surface, []).issues).toEqual([]);
});
