import { hasRunningRegionPageContent, isRunningRegionShownOnPage, type SigmaDocument } from "@/features/document";
import type { SearchPlace } from "@/lib/search-place";
import { PROBLEM_DISPLAY_HIDDEN_SHAPE_CLASS } from "../editor-shell/use-problem-display-editing";
import { findOverlayShapeElement } from "../page-canvas/comment-geometry";
import { shownClientRects } from "../page-canvas/layout-snapshot";
import { isUndrawnElement } from "../page-canvas/undrawn-blocks";
import { blockPieceRects, sourceElements } from "../page-canvas/visible-block-pieces";
import type { Area } from "./figures";
import { piecesOf } from "./found-marks";
import { areaOnScreen, writtenLines, type Letters } from "./handwriting";
import { canvasSpace, findFormula } from "./ink-geometry";
import { pageFigureBounds } from "./page-view";

/** A place as it is drawn now. */
export interface DrawnPlace {
  /** What it is drawn as. Handwriting is not looked up there, for its place is known without that. */
  element?: HTMLElement;
  /** The words or the formula in it, where they would lie if their block were not cut into pages (`scrollToShownElement`). */
  part?: DOMRect;
  /** Where it lies on the paper, instead of `element`. */
  area?: Area;
  /** What is seen of it on the screen. */
  pieces: DOMRect[];
}

const FORMULA = "[data-sigma-doc-math-inline], .inline-math-node";
/** Each of these stands on a line of its own. */
const LINES = "br, p, h1, h2, h3, h4, h5, h6, pre, div, li, td, section, [data-sigma-doc-list-item-text]";

/**
 * Where `words` stand in `root` for the first time, one letter after the other. A formula and another line come between letters.
 * `own`: a block in this one is looked at by itself.
 */
function lettersOf(root: HTMLElement, words: string, own: boolean, range: Range): Range | undefined {
  const runs: { node: Text; from: number }[] = [];
  let text = "";
  const read = (parent: Node) => parent.childNodes.forEach(node => {
    if (node instanceof Text) {
      runs.push({ node, from: text.length });
      text += node.data;
    } else if (node instanceof Element) {
      const between = node.matches(FORMULA) || (own && node.hasAttribute("data-sigma-doc-id")), apart = between || node.matches(LINES);
      if (apart) text += "\n";
      if (!between) read(node);
      if (apart) text += "\n";
    }
  });
  read(root);
  const from = text.indexOf(words), to = from + words.length;
  const first = runs.findLast(run => run.from <= from), last = runs.findLast(run => run.from < to);
  if (from < 0 || !first || !last) return;
  range.setStart(first.node, from - first.from);
  range.setEnd(last.node, to - last.from);
  return range;
}

/** The first page with this text in its header or footer, counted from 1. */
function pageOf({ pageLayout }: SigmaDocument, { shape, region }: SearchPlace, pages: number): number | undefined {
  if (!region || region.page) return region?.page;
  const running = pageLayout?.[region.kind];
  return Array.from({ length: pages }, (_, i) => i + 1)
    .find(page => isRunningRegionShownOnPage(running, page) && (shape || !hasRunningRegionPageContent(running, page)));
}

/** Where some letters which were written by hand lie now. Nothing: the paper does not have them yet, or they are hidden now. */
export function lettersOnPaper(canvas: HTMLElement, letters: Letters, hidden: ReadonlySet<string>): DrawnPlace | undefined {
  const lines = letters.some(strokes => strokes.some(id => hidden.has(id))) ? [] : writtenLines(canvas, letters), space = canvasSpace(canvas);
  return lines.length ? { area: lines[0], pieces: lines.map(area => areaOnScreen(space, area)) } : undefined;
}

/**
 * Where the paper shows a place now. The figures and the headers far away are not drawn: `far` is where they come into sight.
 * Nothing: it is not drawn yet, or hidden now.
 */
export function placeOnPaper(canvas: HTMLElement, doc: SigmaDocument, place: SearchPlace, range: Range): DrawnPlace | { far: Area } | undefined {
  const { id, text, formula, shape, region } = place, space = canvasSpace(canvas), inBody = !shape && !region;
  let element: HTMLElement | null | undefined, far: Area | undefined;
  if (region) {
    const page = pageOf(doc, place, Number(canvas.dataset.pageCount) || 1);
    if (!page) return;
    far = { left: 0, top: (page - 1) * space.stride, width: 1, height: 1 };
    element = Array.from(canvas.querySelectorAll<HTMLElement>(`.page-running-region.${region.kind}`))
      .find(band => Math.floor((space.box(band.getBoundingClientRect()).y + .5) / space.stride) === page - 1);
  } else if (shape) {
    const figure = findOverlayShapeElement(canvas, id), bounds = pageFigureBounds(canvas, id);
    far = bounds && { left: bounds.x, top: bounds.y, width: bounds.w, height: bounds.h };
    element = (shape.cellId && figure?.querySelector<HTMLElement>(`[data-table-cell-id="${CSS.escape(shape.cellId)}"]`)) || figure;
  } else {
    const name = CSS.escape(id);
    element = sourceElements(canvas, `[data-sigma-doc-id="${name}"], [data-problem-id="${name}"]`)[0];
  }
  if (!element) return far && { far };
  if (isUndrawnElement(element, element.getBoundingClientRect()) || element.closest(`.${PROBLEM_DISPLAY_HIDDEN_SHAPE_CLASS}`)) return;
  const letters = text && lettersOf(element, text, inBody, range);
  if (letters) return { element, part: letters.getBoundingClientRect(), pieces: piecesOf(element, letters) };
  const part = formula && findFormula(element, formula.id)?.getBoundingClientRect();
  if (part) return { element, part, pieces: shownClientRects(element, part) };
  // What is not printed, such as the tags of a problem, is shown by what it belongs to.
  return { element, pieces: inBody ? blockPieceRects(canvas, id) : [element.getBoundingClientRect()] };
}
