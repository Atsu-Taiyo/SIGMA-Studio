// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { canvasSpace, locateSheets } from "./ink-geometry";

/** Three pages of 100 × 200 with 20 between them, shown at twice their size from (10, 30) on the screen. */
const WHERE = {
  "one column": { width: 100, pages: [[0, 0], [0, 220], [0, 440]] },
  "two pages side by side": { width: 220, pages: [[0, 0], [120, 0], [0, 220]] },
} as const;

function paper(arrangement: keyof typeof WHERE) {
  const { width, pages } = WHERE[arrangement];
  const canvas = document.createElement("div");
  canvas.className = "page-canvas";
  canvas.style.width = `${width}px`;
  Object.assign(canvas.dataset, { pageStride: "220", pageWidth: "100", pageHeight: "200" });
  if (arrangement !== "one column") canvas.dataset.pageArrangement = "spread";
  canvas.getBoundingClientRect = () => new DOMRect(10, 30, width * 2, 1280);
  const onScreen = (page: number, x: number, y: number) => ({ x: 10 + (pages[page - 1][0] + x) * 2, y: 30 + (pages[page - 1][1] + y) * 2 });
  for (const [index, id] of ["first", "second", "third"].entries()) {
    const head = document.createElement("div");
    head.dataset.pageSectionId = id;
    const { x, y } = onScreen(index + 1, 20, 0);
    head.getBoundingClientRect = () => new DOMRect(x, y, 40, 0);
    canvas.append(head);
  }
  // Only a paper in the document has a computed width.
  document.body.replaceChildren(canvas);
  return { canvas, onScreen };
}

describe.each(Object.keys(WHERE) as (keyof typeof WHERE)[])("the places of a note shown in %s", (arrangement) => {
  it("are those of one column", () => {
    const { canvas, onScreen } = paper(arrangement);
    const space = canvasSpace(canvas);
    for (const page of [1, 2, 3]) {
      const seen = onScreen(page, 30, 40), place = { x: 30, y: (page - 1) * 220 + 40 };
      expect(space.point(seen.x, seen.y)).toEqual(place);
      expect(space.screen(place)).toEqual(seen);
      expect(space.box(new DOMRect(seen.x, seen.y, 24, 16))).toEqual({ ...place, w: 12, h: 8 });
    }
  });

  it("tell on which page each section starts", () => {
    const sections = ["first", "second", "third", "not drawn"].map((id) => ({ id }));
    expect(locateSheets(paper(arrangement).canvas, sections).map(({ id, page }) => [id, page]))
      .toEqual([["first", 0], ["second", 1], ["third", 2], ["not drawn", undefined]]);
  });
});
