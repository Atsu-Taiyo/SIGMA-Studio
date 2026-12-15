// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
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

it("measures hidden lines of Japanese labels, but does not resize merged cells or flag a wide control", () => {
  const surface = document.createElement("div");
  surface.innerHTML = `<div class="paged-surface-pages"><div class="paged-surface-page-slot"><div class="paged-surface-page">
    <div class="overlay-shape overlay-shape-tableShape" data-overlay-shape-id="table">
      <table><tbody><tr><td></td></tr><tr><td><p>読書しない</p></td></tr></tbody></table>
    </div></div></div></div>`;
  let width = 48;
  for (const node of surface.querySelectorAll("*")) {
    node.getBoundingClientRect = () => node.matches("td") ? new DOMRect(20, 40, width, 34)
      : node.matches("p") ? new DOMRect(28, 40, width - 17, 34) : new DOMRect(0, 0, 300, 180);
  }
  const rects = vi.spyOn(Range.prototype, "getClientRects").mockImplementation(() => {
    const lines = width < 118
      ? [0, 1, 2, 3, 4].map(line => new DOMRect(34, 7 + line * 20, 20, 20))
      : [new DOMRect(29, 47, 100, 20)];
    return Object.assign(lines, { item: (i: number) => lines[i] ?? null });
  });
  try {
    const narrow = inspectSurface(surface, []);
    expect(narrow.issues).toEqual([{ code: "clip", page: 1, id: "table", row: 1, col: 0, directions: ["top", "bottom"] }]);
    expect(narrow.shapes[0].tableText).toMatchObject({ widths: [118], heights: [2, 22] });
    surface.querySelector("td")!.rowSpan = 2;
    const merged = inspectSurface(surface, []);
    expect(merged.issues[0]).toMatchObject({ row: 1, col: 1 });
    expect(merged.shapes[0].tableText).toBeUndefined();
    width = 118;
    expect(inspectSurface(surface, []).issues).toEqual([]);
  } finally { rects.mockRestore(); }
});
