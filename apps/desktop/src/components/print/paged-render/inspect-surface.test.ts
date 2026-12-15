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
  expect(inspectSurface(surface, []).issues).toEqual([{ page: 1, code: "clip", id: "table", cell: { row: 0, column: 0 }, directions: ["right"] }]);
});

it("reports the cell and edge where a wrapped row heading is cut off, and passes a cell wide enough for it", () => {
  const surface = document.createElement("div");
  surface.innerHTML = `<div class="paged-surface-pages"><div class="paged-surface-page-slot"><div class="paged-surface-page">
    <div class="overlay-shape overlay-shape-tableShape" data-overlay-shape-id="table">
      <table><tbody>
        <tr><td>人数</td><td>運動する</td></tr>
        <tr><td id="narrow">読書しない</td><td>12</td></tr>
      </tbody></table>
    </div></div></div></div>`;
  for (const node of surface.querySelectorAll("*")) {
    node.getBoundingClientRect = () => node.matches(".paged-surface-page") ? new DOMRect(0, 0, 400, 400)
      : node.matches("td") ? new DOMRect(0, 100, 48, 32) : new DOMRect(0, 100, 200, 64);
  }
  const createRange = document.createRange.bind(document);
  const rects = new Map([["人数", [new DOMRect(4, 104, 40, 20)]], ["読書しない", [new DOMRect(4, 104, 40, 20), new DOMRect(4, 124, 40, 20)]]]);
  document.createRange = () => {
    const range = createRange();
    range.getClientRects = () => {
      const text = range.startContainer.textContent ?? "";
      return (rects.get(text) ?? [new DOMRect(4, 104, 20, 20)]) as unknown as DOMRectList;
    };
    return range;
  };
  try {
    expect(inspectSurface(surface, []).issues).toEqual([
      { page: 1, code: "clip", id: "table", cell: { row: 1, column: 0 }, directions: ["bottom"] },
    ]);
    rects.set("読書しない", [new DOMRect(4, 104, 40, 20)]);
    expect(inspectSurface(surface, []).issues).toEqual([]);
  } finally {
    document.createRange = createRange;
  }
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
