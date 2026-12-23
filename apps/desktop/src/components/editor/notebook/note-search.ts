import type { OverlayShape, OverlayTextBlock, SigmaBlock, SigmaDocument } from "@/features/document";
import { isOverlayRichTextShape } from "@/features/drawing";
import { findInlineTextMatches, replaceInBlocks, replaceInDocument, searchableLines } from "@/features/text-editing";
import { withBodyShapes } from "@/lib/notebook-ink";
import { isShapeLockedInTree } from "../overlay-canvas/grouping";

/** One place where the words which are looked for stand: in the body, or in a box with text on the paper. */
export interface Hit {
  blockId: string;
  /** Where it begins in the text of its line. Left out where it touches a formula (`findInlineTextMatches`). */
  offset?: number;
  box?: string;
  /** Which line of the box this is: its lines are drawn without their ids. */
  line: number;
  /** It can be shown, but not changed: a formula, or a locked box. */
  fixed: boolean;
}
/** What is not on the paper now, with parts of the problems hidden. */
export interface HiddenParts { blocks: ReadonlySet<string>; shapes?: ReadonlySet<string> }

const shapesOf = (doc: SigmaDocument) => doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
export const sameHit = (a: Hit, b: Hit) => a.blockId === b.blockId && a.offset === b.offset && a.box === b.box;

/** All of them: those of the body in the order of its lines, and then those of the boxes. */
export function findInNote(doc: SigmaDocument, query: string, hidden: HiddenParts): Hit[] {
  if (!query) return [];
  const find = (blocks: SigmaBlock[], box?: string, locked = false): Hit[] => searchableLines(blocks, box ? undefined : hidden.blocks)
    .flatMap(({ id, children }, line) => findInlineTextMatches(children, query)
      .map(({ offset }) => ({ blockId: id, offset, box, line, fixed: locked || offset === undefined })));
  const shapes = shapesOf(doc);
  return [...find(doc.content), ...shapes.flatMap(shape => isOverlayRichTextShape(shape) && !hidden.shapes?.has(shape.id)
    ? find(shape.props.blocks as SigmaBlock[], shape.id, isShapeLockedInTree(shapes, shape)) : [])];
}

/** As they lie on the paper: a box comes before the first line of the body which is below its upper edge. */
export function asOnPaper(hits: readonly Hit[], place: (hit: Hit) => { top: number; left: number } | undefined): Hit[] {
  const body = hits.filter(hit => !hit.box);
  const boxes = hits.filter(hit => hit.box).map(hit => { const { top = Infinity, left = 0 } = place(hit) ?? {}; return { hit, top, left }; }).sort((a, b) => a.top - b.top || a.left - b.left);
  if (!boxes.length || !body.length) return [...body, ...boxes.map(({ hit }) => hit)];
  const order: Hit[] = [];
  for (const hit of body) {
    const top = place(hit)?.top ?? -Infinity;
    while (boxes.length && boxes[0].top <= top) order.push(boxes.shift()!.hit);
    order.push(hit);
  }
  return [...order, ...boxes.map(({ hit }) => hit)];
}

/** Other words in the place of one of them (`only`), or of all which can be changed. What is hidden stays as it is. */
export function replaceInNote(doc: SigmaDocument, query: string, by: string, { only, hidden }: { only?: Hit; hidden?: HiddenParts } = {}): SigmaDocument {
  if (only && (only.fixed || only.offset === undefined)) return doc;
  const one = only && { blockId: only.blockId, offset: only.offset! };
  const next = only?.box ? doc : replaceInDocument(doc, query, by, !only, { only: one, skipBlockIds: hidden?.blocks });
  if (only && !only.box) return next;
  const shapes = shapesOf(doc);
  const changed = shapes.map((shape): OverlayShape => {
    if (!isOverlayRichTextShape(shape) || (only && only.box !== shape.id) || hidden?.shapes?.has(shape.id) || isShapeLockedInTree(shapes, shape)) return shape;
    const before = shape.props.blocks as SigmaBlock[], blocks = replaceInBlocks(before, query, by, !only, { only: one });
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
