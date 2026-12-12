/**
 * How a figure tells that it is not printed as authored.
 *
 * Paper carries no editing notes, so a figure that prints wrong says so in an attribute only: a JSON
 * array of finished sentences on a hidden element inside the figure. `PagedRenderSurface` collects them
 * from the settled pages, and whoever exports those pages shows them outside the paper.
 */
export const FIGURE_PROBLEMS_ATTRIBUTE = "data-figure-problems";

export interface FigureProblem {
  /** Counted from 1. */
  page: number;
  message: string;
}

/** The problems of every figure on these pages. A figure that spans pages is listed on its first one. */
export function readFigureProblems(pages: Iterable<ParentNode>): FigureProblem[] {
  const seen = new Set<string>();
  return Array.from(pages).flatMap((page, index) => (
    Array.from(page.querySelectorAll(`[${FIGURE_PROBLEMS_ATTRIBUTE}]`)).flatMap((element) => {
      const figure = element.getAttribute("data-figure-id") ?? "";
      if (seen.has(figure)) return [];
      seen.add(figure);
      const messages = JSON.parse(element.getAttribute(FIGURE_PROBLEMS_ATTRIBUTE) ?? "[]") as string[];
      return messages.map((message) => ({ page: index + 1, message }));
    })
  ));
}
