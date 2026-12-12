// @vitest-environment happy-dom

import { describe, expect, it } from "vitest";

import { FIGURE_PROBLEMS_ATTRIBUTE, readFigureProblems } from "./figure-problems";

function page(...figures: Array<[id: string, messages: string[]]>): HTMLElement {
  const element = document.createElement("div");
  for (const [id, messages] of figures) {
    const marker = document.createElement("span");
    marker.dataset.figureId = id;
    marker.setAttribute(FIGURE_PROBLEMS_ATTRIBUTE, JSON.stringify(messages));
    element.append(marker);
  }
  return element;
}

describe("readFigureProblems", () => {
  it("lists every figure once, on the first page it is on", () => {
    expect(readFigureProblems([
      page(),
      page(["a", ["粗い", "足りない"]]),
      page(["a", ["粗い", "足りない"]], ["b", ["粗い"]]),
    ])).toEqual([
      { page: 2, message: "粗い" },
      { page: 2, message: "足りない" },
      { page: 3, message: "粗い" },
    ]);
  });
});
