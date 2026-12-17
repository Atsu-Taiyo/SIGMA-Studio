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
  expect(shapes).toEqual([{
    page: 2, id: "photo", x: 85, y: 10, left: 85, right: 115, top: 10,
    bottom: 30, width: 30, height: 20,
    column: null, columnWidth: null, availableHeight: null, remainingHeight: null,
  }]);
  expect(blocks.find(b => b.id === "formula")).toMatchObject({
    page: 2, left: 0, top: 10, bottom: 25, height: 15, width: 70, textBottom: 25,
    column: null, columnWidth: null, availableHeight: null, remainingHeight: null,
  });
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

it("reports column overflow with actual column measurements", () => {
  const surface = document.createElement("div");
  surface.innerHTML = `<div class="paged-surface-pages"><div class="paged-surface-page-slot"><div class="paged-surface-page">
    <div class="print-layout-section">
      <div class="print-layout-section-column"><div data-sigma-doc-id="one"></div></div>
      <div class="print-layout-section-column"><div data-sigma-doc-id="wide"></div></div>
    </div>
  </div></div></div>`;
  for (const node of surface.querySelectorAll("*")) {
    node.getBoundingClientRect = () => {
      if (node.matches(".paged-surface-page")) return new DOMRect(0, 0, 300, 400);
      if (node.matches(".print-layout-section-column")) {
        return Array.from(node.parentElement!.children).indexOf(node) === 0
          ? new DOMRect(0, 0, 120, 300)
          : new DOMRect(140, 0, 120, 300);
      }
      if (node.getAttribute("data-sigma-doc-id") === "wide") return new DOMRect(150, 20, 130, 20);
      if (node.getAttribute("data-sigma-doc-id") === "one") return new DOMRect(0, 10, 100, 20);
      return new DOMRect(0, 0, 0, 0);
    };
  }
  const inspection = inspectSurface(surface, []);
  expect(inspection.issues).toContainEqual({ page: 1, code: "overflow", id: "wide", column: 2 });
  expect(inspection.blocks.find(block => block.id === "wide")).toMatchObject({
    page: 1, left: 150, top: 20, bottom: 40, height: 20, width: 130,
    column: 2, columnWidth: 120, availableHeight: 300, remainingHeight: 260,
  });
});

it("flags actual blank pages without treating paginator spacing as content", () => {
  const surface = document.createElement("div");
  surface.innerHTML = `<div class="paged-surface-pages">
    <div class="paged-surface-page-slot"><div class="paged-surface-page">
      <div data-paged-flow-spacer="true"></div>
      <div class="page-flow-page-break-marker"></div>
    </div></div>
    <div class="paged-surface-page-slot"><div class="paged-surface-page">
      <div data-sigma-doc-id="visible"><svg></svg></div>
    </div></div>
  </div>`;
  for (const node of surface.querySelectorAll("*")) {
    node.getBoundingClientRect = () => node.matches(".paged-surface-page") ? new DOMRect(0, 0, 300, 400)
      : node.matches("[data-paged-flow-spacer]") ? new DOMRect(0, 0, 300, 300)
      : node.matches(".page-flow-page-break-marker") ? new DOMRect(10, 20, 100, 10)
      : new DOMRect(0, 10, 100, 20);
  }
  expect(inspectSurface(surface, []).issues.filter(issue => issue.code === "blank-page"))
    .toEqual([{ page: 1, code: "blank-page", id: null }]);
});

it("flags orphan headings at a column end but not a heading at the document end", () => {
  const surface = document.createElement("div");
  surface.innerHTML = `<div class="paged-surface-pages">
    <div class="paged-surface-page-slot"><div class="paged-surface-page">
      <div class="print-layout-section">
        <div class="print-layout-section-column"><h2 data-sigma-doc-id="heading"><svg></svg></h2></div>
        <div class="print-layout-section-column"><div data-sigma-doc-id="body"><svg></svg></div></div>
      </div>
    </div></div>
    <div class="paged-surface-page-slot"><div class="paged-surface-page">
      <div class="print-layout-section-column"><h2 data-sigma-doc-id="last-heading"><svg></svg></h2></div>
    </div></div>
  </div>`;
  for (const node of surface.querySelectorAll("*")) {
    node.getBoundingClientRect = () => {
      if (node.matches(".paged-surface-page")) return new DOMRect(0, 0, 300, 400);
      if (node.matches(".print-layout-section-column")) {
        return Array.from(node.parentElement!.children).indexOf(node) === 0
          ? new DOMRect(0, 0, 120, 400)
          : new DOMRect(140, 0, 120, 400);
      }
      if (node.matches('[data-sigma-doc-id="heading"], [data-sigma-doc-id="last-heading"]')) return new DOMRect(0, 370, 120, 20);
      if (node.matches('[data-sigma-doc-id="body"]')) return new DOMRect(140, 10, 120, 20);
      if (node.matches("svg")) return new DOMRect(0, 0, 10, 10);
      return new DOMRect(0, 0, 0, 0);
    };
  }
  expect(inspectSurface(surface, []).issues.filter(issue => issue.code === "orphan-heading"))
    .toEqual([{ page: 1, code: "orphan-heading", id: "heading", column: 1 }]);
});
