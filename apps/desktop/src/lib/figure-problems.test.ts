// @vitest-environment happy-dom

import { describe, expect, it } from "vitest";

import { FIGURE_PROBLEMS_ATTRIBUTE, readFigureProblems } from "./figure-problems";

/** Pages of 600 by 900 with 100 between them, on a canvas that is itself scrolled away. */
const CUTS = { pageCount: 3, pageHeightPx: 900, pageStridePx: 1000 };
const CANVAS = { left: -5000, top: 300 };

type Figure = [messages: string[] | null, left: number, top: number, width: number, height: number];

function canvasOf(...figures: Figure[]): HTMLElement {
  const place = (element: HTMLElement, left: number, top: number, width: number, height: number) => {
    element.getBoundingClientRect = () => new DOMRect(CANVAS.left + left, CANVAS.top + top, width, height);
    return element;
  };
  const canvas = place(document.createElement("div"), 0, 0, 600, 3000);
  for (const [messages, ...box] of figures) {
    const figure = place(document.createElement("div"), ...box);
    figure.className = "overlay-shape overlay-shape-graph3dShape";
    if (messages) {
      const marker = document.createElement("span");
      marker.setAttribute(FIGURE_PROBLEMS_ATTRIBUTE, JSON.stringify(messages));
      figure.append(marker);
    }
    canvas.append(figure);
  }
  return canvas;
}

const rough = ["粗い"];

describe("readFigureProblems", () => {
  it("lists every figure once, with the pages it is on", () => {
    expect(readFigureProblems(canvasOf(
      [rough, 300, 2400, 100, 100],
      [["粗い", "足りない"], 0, 1800, 200, 300],
    ), CUTS)).toEqual([
      { page: 2, lastPage: 3, place: null, message: "粗い" },
      { page: 2, lastPage: 3, place: null, message: "足りない" },
      { page: 3, lastPage: 3, place: { number: 2, area: "center" }, message: "粗い" },
    ]);
  });

  it("tells the figures of one page apart, in the order they are read in", () => {
    const problems = readFigureProblems(canvasOf(
      [rough, 400, 1700, 150, 150],
      // Side by side: which one starts a little higher does not decide.
      [rough, 400, 1048, 150, 150],
      [rough, 20, 1060, 150, 150],
      [null, 20, 1400, 150, 150],
    ), CUTS);
    expect(problems.map(({ page, place }) => ({ page, ...place }))).toEqual([
      { page: 2, number: 1, area: "topLeft" },
      { page: 2, number: 2, area: "topRight" },
      { page: 2, number: 4, area: "bottomRight" },
    ]);
  });

  it("places a figure that leaves its page by the part on it", () => {
    const [problem] = readFigureProblems(canvasOf([null, 0, 0, 100, 100], [rough, 0, 850, 100, 900]), CUTS);
    expect(problem).toMatchObject({ page: 1, lastPage: 2, place: { number: 2, area: "bottomLeft" } });
  });

  it("does not lose a figure that lies outside every page", () => {
    expect(readFigureProblems(canvasOf([rough, 0, 3500, 100, 100], [rough, -300, -300, 100, 100]), CUTS).map(({ page }) => page))
      .toEqual([1, 3]);
  });
});
