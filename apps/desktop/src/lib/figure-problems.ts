/**
 * How a figure tells that it is not printed as authored.
 *
 * Paper carries no editing notes, so a figure that prints wrong says so in an attribute only: a JSON
 * array of finished sentences on a hidden element inside the figure. `PagedRenderSurface` collects them
 * from the settled canvas, and whoever exports its pages shows them outside the paper.
 */
export const FIGURE_PROBLEMS_ATTRIBUTE = "data-figure-problems";

/** The figures that can have problems. Only 3D figures are drawn again for paper. */
const FIGURE_SELECTOR = ".overlay-shape-graph3dShape";

const AREAS = [
  ["topLeft", "top", "topRight"],
  ["left", "center", "right"],
  ["bottomLeft", "bottom", "bottomRight"],
] as const;

export interface FigureProblem {
  /** The first and the last page the figure is on, counted from 1. */
  page: number;
  lastPage: number;
  /** Which of the figures on its first page it is, in reading order. Null when there is no other. */
  place: FigurePlace | null;
  message: string;
}

export interface FigurePlace {
  /** Counted from 1. */
  number: number;
  area: (typeof AREAS)[number][number];
}

/** The problem as `PagedRenderSurface` publishes it for other windows: finished text, and where it belongs. */
export interface ReportedFigureProblem extends Pick<FigureProblem, "page" | "lastPage"> {
  text: string;
}

/** How the settled canvas is cut into pages, stacked `pageStridePx` apart. */
interface PageCuts {
  pageCount: number;
  pageHeightPx: number;
  pageStridePx: number;
}

/**
 * The problems of every figure on a settled canvas, page by page in reading order. Read from the canvas
 * and not from the pages cut out of it, which have no layout until they are shown.
 */
export function readFigureProblems(canvas: Element, cuts: PageCuts): FigureProblem[] {
  const figures = locateFigures(canvas, cuts);
  return Array.from({ length: cuts.pageCount }, (_, index) => {
    const onPage = inReadingOrder(figures.filter(({ page, lastPage }) => page <= index + 1 && index + 1 <= lastPage));
    return onPage.flatMap(({ element, page, lastPage, area }, order) => {
      if (page !== index + 1) return [];
      const messages = element.querySelector(`[${FIGURE_PROBLEMS_ATTRIBUTE}]`)?.getAttribute(FIGURE_PROBLEMS_ATTRIBUTE);
      const place = onPage.length > 1 ? { number: order + 1, area } : null;
      return (JSON.parse(messages ?? "[]") as string[]).map((message) => ({ page, lastPage, place, message }));
    });
  }).flat();
}

interface LocatedFigure {
  element: Element;
  box: DOMRect;
  page: number;
  lastPage: number;
  /** Where the part on the first page is. */
  area: FigurePlace["area"];
}

function locateFigures(canvas: Element, { pageCount, pageHeightPx, pageStridePx }: PageCuts): LocatedFigure[] {
  const sheet = canvas.getBoundingClientRect();
  const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value));
  const third = (start: number, end: number, length: number) => (
    clamp(Math.floor((clamp(start, length) + clamp(end, length)) / 2 / length * 3), 2)
  );
  return Array.from(canvas.querySelectorAll(FIGURE_SELECTOR), (element) => {
    const box = element.getBoundingClientRect();
    const top = box.top - sheet.top;
    const bottom = box.bottom - sheet.top;
    const first = clamp(Math.floor((top - pageHeightPx) / pageStridePx) + 1, pageCount - 1);
    const last = clamp(Math.floor(bottom / pageStridePx), pageCount - 1);
    const pageTop = first * pageStridePx;
    return {
      element,
      box,
      page: first + 1,
      lastPage: Math.max(first, last) + 1,
      area: AREAS[third(top - pageTop, bottom - pageTop, pageHeightPx)]![third(box.left - sheet.left, box.right - sheet.left, sheet.width)]!,
    };
  });
}

/** Row by row, each row from the left. Figures side by side rarely start at exactly the same height. */
function inReadingOrder(figures: LocatedFigure[]): LocatedFigure[] {
  const rows: LocatedFigure[][] = [];
  for (const figure of figures.toSorted((left, right) => left.box.top - right.box.top)) {
    const row = rows.at(-1);
    if (row && figure.box.top < row[0]!.box.top + row[0]!.box.height / 2) row.push(figure);
    else rows.push([figure]);
  }
  return rows.flatMap((row) => row.sort((left, right) => left.box.left - right.box.left));
}
