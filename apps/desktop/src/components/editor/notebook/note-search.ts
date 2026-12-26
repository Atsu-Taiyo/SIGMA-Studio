import type { OverlayShape, OverlayTextBlock, SigmaBlock, SigmaDocument } from "@/features/document";
import { isOverlayRichTextShape } from "@/features/drawing";
import { findInlineTextMatches, replaceInBlocks, replaceInDocument, searchableLines } from "@/features/text-editing";
import { withBodyShapes } from "@/lib/notebook-ink";
import type { HiddenDocumentTargets } from "../editor-shell/types";
import { isShapeLockedInTree } from "../overlay-canvas/grouping";
import { findWritten, type Letters, type WrittenSheet } from "./handwriting";

/** One place where the words which are looked for stand: in the body, in a box with text on the paper, or written by hand. */
export interface Hit {
  /** The line it is in. In handwriting its first stroke. */
  blockId: string;
  /** Where it begins in the text of its line. Left out where it touches a formula (`findInlineTextMatches`). */
  offset?: number;
  box?: string;
  /** Which line of the box this is: its lines are drawn without their ids. */
  line: number;
  /** It can be shown, but not changed: a formula, a locked box, or handwriting. */
  fixed: boolean;
  /** It is written by hand, with these strokes. */
  ink?: Letters;
}
/** What is not on the paper now, and is not looked for. */
export interface HiddenParts {
  /** The parts of the problems which are not shown. They stay as they are, whatever is replaced. */
  blocks: ReadonlySet<string>; shapes: ReadonlySet<string>;
  /** What was there before a proposal of which only the result is shown. The note itself refuses a change of it, and says why. */
  before?: HiddenDocumentTargets;
}

const shapesOf = (doc: SigmaDocument) => doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
export const sameHit = (a: Hit, b: Hit) => a.blockId === b.blockId && a.offset === b.offset && a.box === b.box;

/** All of them: those of the body in the order of its lines, and then those of the boxes. */
export function findInNote(doc: SigmaDocument, query: string, { blocks, shapes: notShown, before }: HiddenParts): Hit[] {
  if (!query) return [];
  const away = new Set([...blocks, ...before?.blockIds ?? []]), boxesAway = new Set([...notShown, ...before?.shapeIds ?? []]);
  const find = (blocks: SigmaBlock[], box?: string, locked = false): Hit[] => searchableLines(blocks, box ? undefined : away)
    .flatMap(({ id, children }, line) => findInlineTextMatches(children, query)
      .map(({ offset }) => ({ blockId: id, offset, box, line, fixed: locked || offset === undefined })));
  const shapes = shapesOf(doc);
  return [...find(doc.content), ...shapes.flatMap(shape => isOverlayRichTextShape(shape) && !boxesAway.has(shape.id)
    ? find(shape.props.blocks as SigmaBlock[], shape.id, isShapeLockedInTree(shapes, shape)) : [])];
}

/** Those written by hand. What is hidden is not looked for in them either. */
export function findInHandwriting(sheets: readonly WrittenSheet[], query: string, { shapes, before }: Pick<HiddenParts, "shapes" | "before">): Hit[] {
  return sheets.flatMap(sheet => findWritten(sheet, query))
    .filter(ink => !ink.some(strokes => strokes.some(id => shapes.has(id) || before?.shapeIds.has(id))))
    .map(ink => ({ blockId: ink[0][0], line: 0, fixed: true, ink }));
}

type Place<T> = (hit: T) => { top: number; left: number; height?: number } | null | undefined;
/** What lies on the paper by itself, beside the lines of the body: a box, or handwriting. */
type Beside = { box?: unknown; ink?: unknown };
const isBeside = ({ box, ink }: Beside) => !!(box || ink);

/** As they lie on the paper: a box, or a word written by hand, comes before the first line of the body which is below its upper edge. `page`: how far down the next page begins. */
export function asOnPaper<T extends Beside>(hits: readonly T[], place: Place<T>, page = Infinity): T[] {
  const body = hits.filter(hit => !isBeside(hit)), order: T[] = [];
  const boxes = hits.filter(isBeside).map(hit => { const { top = Infinity, left = 0, height = 0 } = place(hit) ?? {}; return { hit, top, left, height }; });
  const fromAbove = () => boxes.sort((a, b) => a.top - b.top || a.left - b.left);
  let line = { top: -Infinity, height: 0 };
  // Words which are written in one line do not begin at the same height.
  for (const word of fromAbove()) if (word.hit.ink) {
    if (word.top + word.height / 2 < line.top + line.height) word.top = line.top; else line = { ...word };
  }
  /** Only the lines of one page stand side by side: what is more than a page above is before it, with all which comes before that. There may be thousands, and each look at the paper takes time. */
  const firstBelow = (top: number, from: number) => {
    let at = from, end = body.length;
    while (at < end) {
      const middle = (at + end) >> 1;
      if ((place(body[middle])?.top ?? Infinity) < top - page) at = middle + 1; else end = middle;
    }
    while (at < body.length && (place(body[at])?.top ?? -Infinity) < top) at++;
    return at;
  };
  let next = 0;
  for (const { hit, top } of fromAbove()) {
    const at = firstBelow(top, next);
    order.push(...body.slice(next, at), hit);
    next = at;
  }
  return [...order, ...body.slice(next)];
}

/** Which of them comes first in the block `from` or below it. After the last one it begins again at the top. */
export function firstFrom(order: readonly Hit[], doc: SigmaDocument, from: string | null, place: Place<Hit>): number {
  if (!from) return 0;
  const lines = searchableLines(doc.content).map(({ id }) => id), others = new Set(searchableLines(doc.content, new Set([from])).map(({ id }) => id));
  const at = lines.findIndex(id => !others.has(id));
  if (at < 0) return 0;
  const above = new Set(lines.slice(0, at)), top = place({ blockId: lines[at], line: 0, fixed: true })?.top ?? -Infinity;
  return Math.max(0, order.findIndex(hit => isBeside(hit) ? (place(hit)?.top ?? Infinity) >= top : !above.has(hit.blockId)));
}

/** Other words in the place of one of them (`only`), or of all which can be changed. What is hidden stays as it is. */
export function replaceInNote(doc: SigmaDocument, query: string, by: string, { only, hidden }: { only?: Hit; hidden?: HiddenParts } = {}): SigmaDocument {
  if (only && (only.fixed || only.offset === undefined)) return doc;
  const one = only && { blockId: only.blockId, offset: only.offset! };
  const next = only?.box ? doc : replaceInDocument(doc, query, by, { only: one, skipBlockIds: hidden?.blocks });
  if (only && !only.box) return next;
  const shapes = shapesOf(doc);
  const changed = shapes.map((shape): OverlayShape => {
    if (!isOverlayRichTextShape(shape) || (only && only.box !== shape.id) || hidden?.shapes.has(shape.id) || isShapeLockedInTree(shapes, shape)) return shape;
    const before = shape.props.blocks as SigmaBlock[], blocks = replaceInBlocks(before, query, by, { only: one });
    return blocks === before ? shape : { ...shape, props: { ...shape.props, blocks: blocks as OverlayTextBlock[] } } as OverlayShape;
  });
  return changed.some((shape, i) => shape !== shapes[i]) ? withBodyShapes(next, changed) : next;
}

/** The one to go on with after `hit` was replaced: the next which can be changed, from the top again after the last. In the same line it has moved. */
export function afterReplacing(order: readonly Hit[], hit: Hit, query: string, by: string): { hit: Hit; index: number } | undefined {
  const at = order.indexOf(hit), index = [...order.keys()].map(i => (at + 1 + i) % order.length).find(i => i !== at && !order[i].fixed);
  if (index === undefined) return;
  const next = order[index], moves = next.blockId === hit.blockId && next.box === hit.box && index > at;
  return { hit: moves ? { ...next, offset: next.offset! + by.length - query.length } : next, index: index > at ? index - 1 : index };
}
