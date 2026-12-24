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

it("distinguishes translated page columns without treating full-width content or the last heading as a column break", () => {
  const surface = document.createElement("div");
  surface.innerHTML = `<div class="paged-surface-pages"><div class="paged-surface-page-slot"><div class="paged-surface-page">
    <div class="page-flow page-columns" style="--page-width: 300px; --page-height: 400px; --page-column-count: 2;
      --page-margin-left: 20px; --page-margin-top: 20px; --page-margin-bottom: 30px; --page-column-width: 120px; --page-column-gap: 20px">
      <div data-flow-unit-id="full" data-flow-span="full"><div data-sigma-doc-id="full"><svg></svg></div></div>
      <div data-flow-unit-id="run">
        <h2 data-sigma-doc-id="left"><svg></svg></h2>
        <div data-sigma-doc-id="right" data-flow-dx="140"><svg></svg></div>
        <h2 data-sigma-doc-id="end" data-flow-dx="140"><svg></svg></h2>
      </div>
    </div>
    <div class="overlay-shape overlay-shape-tableShape" data-overlay-shape-id="table"><table></table></div>
  </div></div></div>`;
  document.body.append(surface);
  try {
    for (const node of surface.querySelectorAll<HTMLElement>("*")) {
      node.getBoundingClientRect = () => {
        // A translated sheet at half zoom; the body starts at (60, 110).
        if (node.dataset.flowUnitId === "run") return new DOMRect(60, 110, 60, 175);
        if (node.dataset.sigmaDocId === "left") return new DOMRect(61, 265, 58, 12);
        if (node.dataset.sigmaDocId === "right") return new DOMRect(131, 130, 58, 12);
        if (node.dataset.sigmaDocId === "end") return new DOMRect(131, 170, 58, 12);
        if (node.dataset.sigmaDocId === "full") return new DOMRect(60, 110, 130, 12);
        if (node.dataset.overlayShapeId) return new DOMRect(131, 144, 50, 20);
        return new DOMRect(50, 100, 150, 200);
      };
    }
    const result = inspectSurface(surface, []);
    expect(result.issues).toEqual([{ page: 1, code: "orphan-heading", id: "left", column: 1 }]);
    expect(result.blocks.map(block => block.column)).toEqual([null, 1, 2, 2]);
    expect(result.blocks[1]).toMatchObject({ columnWidth: 60, availableHeight: 175, remainingHeight: 8 });
    expect(result.shapes[0]).toMatchObject({ column: 2, columnWidth: 60, remainingHeight: 121 });

    // A real overshoot must still fail even when the paragraph was translated.
    surface.querySelector('[data-sigma-doc-id="right"]')!.getBoundingClientRect = () => new DOMRect(131, 130, 66, 12);
    expect(inspectSurface(surface, []).issues).toContainEqual({ page: 1, code: "overflow", id: "right" });
  } finally {
    surface.remove();
  }
});

it("follows what an automatic break moved to the next column out of its run or section column", () => {
  const surface = document.createElement("div");
  surface.innerHTML = `<div class="paged-surface-pages"><div class="paged-surface-page-slot"><div class="paged-surface-page">
    <div class="page-flow page-columns" style="--page-width: 300px; --page-height: 400px; --page-column-count: 2;
      --page-margin-left: 20px; --page-margin-top: 20px; --page-margin-bottom: 30px; --page-column-width: 120px; --page-column-gap: 20px">
      <div data-flow-unit-id="run"><blockquote data-sigma-doc-id="quote" data-flow-dx="140"><p data-sigma-doc-id="quoted"><svg></svg></p></blockquote></div>
      <section data-flow-unit-id="section">
        <div data-layout-column-index="0"><p data-sigma-doc-id="first"><svg></svg></p><p data-sigma-doc-id="next" data-flow-dx="140"><svg></svg></p></div>
        <div data-layout-column-index="1"><p data-sigma-doc-id="beside"><svg></svg></p></div>
      </section>
    </div>
    <div class="overlay-shape overlay-shape-graph2dShape" data-overlay-shape-id="graph"></div>
  </div></div></div>`;
  document.body.append(surface);
  try {
    const place = (selector: string, rect: DOMRect) => { surface.querySelector(selector)!.getBoundingClientRect = () => rect; };
    for (const node of surface.querySelectorAll("*")) node.getBoundingClientRect = () => new DOMRect(0, 0, 300, 400);
    place("[data-flow-unit-id='run']", new DOMRect(20, 20, 120, 200));
    place("[data-sigma-doc-id='quote']", new DOMRect(160, 20, 120, 40));
    place("[data-sigma-doc-id='quoted']", new DOMRect(170, 20, 105, 20));
    place("[data-flow-unit-id='section']", new DOMRect(20, 220, 120, 150));
    place("[data-layout-column-index='0']", new DOMRect(20, 220, 55, 150));
    place("[data-layout-column-index='1']", new DOMRect(85, 220, 55, 150));
    place("[data-sigma-doc-id='first']", new DOMRect(20, 340, 55, 20));
    place("[data-sigma-doc-id='next']", new DOMRect(160, 80, 55, 20));
    place("[data-sigma-doc-id='beside']", new DOMRect(85, 220, 55, 20));
    place(".overlay-shape", new DOMRect(165, 100, 45, 40));
    const inspect = () => inspectSurface(surface, [], [{ id: "graph", blockId: "next", labels: [] }]).issues;
    expect(inspect()).toEqual([]);

    // Too wide for the run or for the section's column, wherever it was moved.
    place("[data-sigma-doc-id='quoted']", new DOMRect(170, 20, 113, 20));
    expect(inspect()).toEqual([{ page: 1, code: "overflow", id: "quoted" }]);
    place("[data-sigma-doc-id='quoted']", new DOMRect(170, 20, 105, 20));
    place("[data-sigma-doc-id='next']", new DOMRect(160, 80, 60, 20));
    expect(inspect()).toEqual([{ page: 1, code: "overflow", id: "next", column: 1 }]);
    place("[data-sigma-doc-id='next']", new DOMRect(160, 80, 55, 20));
    place(".overlay-shape", new DOMRect(165, 100, 60, 40));
    expect(inspect()).toEqual([{ page: 1, code: "overflow", id: "graph", otherId: "next" }]);
    place(".overlay-shape", new DOMRect(165, 100, 45, 40));
    // Beside its column without having been moved.
    place("[data-sigma-doc-id='first']", new DOMRect(90, 340, 55, 20));
    expect(inspect()).toEqual([{ page: 1, code: "overflow", id: "first", column: 1 }]);
  } finally {
    surface.remove();
  }
});

it("inspects a block that goes on in the next column only where its clip shows it", () => {
  const surface = document.createElement("div");
  surface.innerHTML = `<div class="paged-surface-pages"><div class="paged-surface-page-slot"><div class="paged-surface-page">
    <p class="text-flow-box-fragment-source" data-sigma-doc-id="long" style="--text-flow-box-fragment-visible-height: 40px">本文<span class="katex"></span></p>
    <div class="editor-box-fragment-viewport" data-box-source-id="long"><p data-sigma-doc-id="long">本文<span class="katex"></span></p></div>
    <div class="overlay-shape overlay-shape-image" data-overlay-shape-id="margin"></div>
  </div></div></div>`;
  const sheet = new DOMRect(0, 0, 300, 400);
  // Eight lines of 20px: two at the foot of the first column, six at the head of the second one.
  // Both copies hold all eight, so the others lie over the margins and past the sheet's edges.
  const [source, copy] = Array.from(surface.querySelectorAll<HTMLElement>("p"), (node, index) => ({
    node, left: index ? 160 : 20, top: index ? 20 - 40 : 380 - 40,
  }));
  const place = (node: Element, rect: DOMRect) => { node.getBoundingClientRect = () => rect; };
  for (const node of surface.querySelectorAll("*")) place(node, sheet);
  for (const { node, left, top } of [source!, copy!]) {
    Object.defineProperty(node, "offsetHeight", { value: 160 });
    place(node, new DOMRect(left, top, 120, 160));
  }
  place(surface.querySelector(".editor-box-fragment-viewport")!, new DOMRect(160, 20, 120, 120));
  const margin = (rect: DOMRect) => place(surface.querySelector(".overlay-shape")!, rect);
  // A formula on line `line`, as wide as `width`.
  const formula = (line: number, width: number) => {
    for (const { node, left, top } of [source!, copy!]) place(node.querySelector(".katex")!, new DOMRect(left, top + line * 20, width, 20));
  };
  const rects = vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function (this: Range) {
    const { left, top } = copy!.node.contains(this.startContainer) ? copy! : source!;
    // A line's ink is a little taller than the line itself.
    const lines = Array.from({ length: 8 }, (_, line) => new DOMRect(left, top + line * 20 - 2, 118, 24));
    return Object.assign(lines, { item: (i: number) => lines[i] ?? null });
  });
  try {
    formula(4, 60);
    margin(new DOMRect(20, 384, 100, 12));
    const result = inspectSurface(surface, []);
    expect(result.issues).toEqual([]);
    // The text ends with its last shown line in either column.
    expect(result.blocks.map(block => block.textBottom)).toEqual([382, 142]);

    // What the clip does show is inspected as before: here in the first column, then in the second one.
    margin(new DOMRect(20, 365, 100, 12));
    expect(inspectSurface(surface, []).issues).toEqual([{ page: 1, code: "overlap", id: "long", otherId: "margin" }]);
    margin(new DOMRect(160, 24, 100, 12));
    expect(inspectSurface(surface, []).issues).toEqual([{ page: 1, code: "overlap", id: "long", otherId: "margin" }]);
    margin(new DOMRect(20, 384, 100, 12));
    formula(1, 130);
    expect(inspectSurface(surface, []).issues).toEqual([{ page: 1, code: "overflow", id: "long" }]);
    formula(4, 150);
    expect(inspectSurface(surface, []).issues).toEqual([
      { page: 1, code: "overflow", id: "long" }, { page: 1, code: "clip", id: "long" },
    ]);
    // A block with no continuation still runs off the sheet.
    formula(4, 60);
    source!.node.classList.remove("text-flow-box-fragment-source");
    expect(inspectSurface(surface, []).issues).toContainEqual({ page: 1, code: "clip", id: "long" });
  } finally { rects.mockRestore(); }
});

it.each(["heading", "body"])("accepts a full-width %s flowing into or out of page columns", full => {
  const surface = document.createElement("div");
  surface.innerHTML = `<div class="paged-surface-pages"><div class="paged-surface-page-slot"><div class="paged-surface-page">
    <div class="page-flow page-columns" style="--page-width: 300px; --page-height: 400px; --page-column-count: 2;
      --page-margin-left: 20px; --page-margin-top: 20px; --page-margin-bottom: 30px; --page-column-width: 120px; --page-column-gap: 20px">
      <h2 data-sigma-doc-id="heading"><svg></svg></h2>
      <div data-sigma-doc-id="body"><svg></svg></div>
    </div>
  </div></div></div>`;
  document.body.append(surface);
  try {
    surface.querySelector(`[data-sigma-doc-id="${full}"]`)!.setAttribute("data-flow-span", "full");
    for (const node of surface.querySelectorAll<HTMLElement>("*")) {
      const id = node.dataset.sigmaDocId;
      node.getBoundingClientRect = () => id
        ? new DOMRect(20, id === "heading" ? 30 : 55, id === full ? 260 : 120, 20)
        : new DOMRect(0, 0, 300, 400);
    }
    const result = inspectSurface(surface, []);
    expect(result.blocks.map(block => block.column)).toEqual(full === "heading" ? [null, 1] : [1, null]);
    expect(result.issues).toEqual([]);
  } finally {
    surface.remove();
  }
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
