import { useLayoutEffect, useRef, type RefObject } from "react";
import { normalizeOverlaySnapshot, type OverlayAnchor, type OverlayBounds, type OverlayShape, type OverlaySnapshot, type PageOverlay, type SigmaDocument } from "@/features/document";
import { getShapeBounds } from "@/features/drawing";
import { areStructurallyEqual } from "@/lib/structural-equality";
import { followText, type TextPosition } from "@/lib/text-positions";
import { measureElementLineBoxes, type MeasuredBlock } from "../overlay-canvas/anchor";
import { areOverlayAnchorsEqual } from "../overlay-canvas/reanchor-model";
import { isTextFlowMeasurementReady } from "../text-flow/measurement-revision";
import { glyphRect, keepBlock, textRuns } from "./block-text-dom";
import { blockElementFinder } from "./comment-geometry";

type BlockAnchor = Extract<OverlayAnchor, { type: "block" }>;
/** Finds a block of the flow; one is made for each pass over the figures (`blockElementFinder`). */
type FindBlock = (blockId: string) => HTMLElement | null;
type Content = SigmaDocument["content"];

/** Bodies written by this editor. A remote edit brings its author's anchors, and undo the ones from before. */
const written = new WeakSet<Content>();
/** Bodies which were on the screen. One taken back before that still has the anchors from before its edit, so it comes back as an edit. */
const shown = new WeakSet<Content>();
/** Both take the body as it is shown, with the blank sheets below it. */
export function noteLocalEdit(content: Content) { written.add(content); }
export function noteRestoredBody(content: Content) { if (shown.has(content)) written.delete(content); }

/** The characters of the line that a figure hangs from: its first one, and the one beside the figure. */
interface Words {
  start: TextPosition; near: TextPosition;
  /** The figure is drawn on the text (a ring around a word), so it stays with that word when the line wraps. */
  touching: boolean;
}
type Edit = ReturnType<typeof followText>;

interface Mark {
  anchor: BlockAnchor;
  /** All the anchors that the figure got for these words. Undo and redo may bring any of them back. */
  given: BlockAnchor[];
  width: number | undefined; fontRevision: number;
  /** While its fonts load nobody knows the words of a line: they are read later, from a copy of the paragraph. */
  words: (now: Input, settled: boolean) => Words | undefined;
  /** The edits since, which the figure has not followed yet. */
  edits: readonly Edit[];
  /** It has followed these words in an edit. They need not stand beside it any more: it goes with their line, not along it. */
  followed?: boolean;
}

/** The figures that still had edits to follow in a body. Undo and redo bring it back without the anchors they got later. */
interface Waiting { content: Content; marks: ReadonlyMap<string, Mark> }
/** A shared session makes the body anew, and may bring a part of an anchor back only: each part is an entry of its own there. */
const isGiven = ({ given }: Mark, anchor: BlockAnchor) => Object.entries(anchor).every(([part, value]) => (
  given.some(known => areStructurallyEqual(known[part as keyof BlockAnchor], value))));
const waitingIn = (bodies: readonly Waiting[], content: Content) => bodies.find(body => (
  body.content === content || !written.has(content) && areStructurallyEqual(body.content, content)))?.marks;

interface Input {
  enabled: boolean;
  docId: string;
  content: Content;
  zoomFactor: number;
  fontRevision: number;
  blockRects: ReadonlyMap<string, MeasuredBlock>;
  overlay: PageOverlay;
  flowRef: RefObject<HTMLElement | null>;
  overlayRef: RefObject<PageOverlay>;
  commitRef: RefObject<(overlay: PageOverlay, base: OverlaySnapshot) => void>;
  preservedShapeIdsRef: RefObject<ReadonlySet<string>>;
  /** Whether the fonts of the text on the screen are there. If not, a new measurement comes once they are. */
  fontsAreLoaded: () => boolean;
}

/**
 * An anchor names its line by number. Once text is typed, split or joined above it, the same number is another
 * line, so the figure would stay behind (or jump) while its words move. Remember the words of the line while the
 * page is at rest, and after an edit put the number of the line that now holds them into the anchor.
 *
 * Another font breaks the lines elsewhere. So nothing is tied, and nothing written, until the text on the screen is
 * the edited one and its fonts are there. The edit itself does not wait, and is saved with the anchors from before.
 */
export function useFiguresFollowText(input: Input) {
  const { enabled, docId, content, blockRects, overlay, fontRevision } = input;
  const marks = useRef(new Map<string, Mark>());
  const waiting = useRef<readonly Waiting[]>([]);
  const body = useRef<{ docId: string; content: Content } | null>(null);
  const inputRef = useRef(input);
  useLayoutEffect(() => { inputRef.current = input; });

  useLayoutEffect(() => {
    const before = body.current;
    body.current = { docId, content };
    if (enabled) shown.add(content);
    if (before?.content === content) return;
    if (before?.docId !== docId) waiting.current = [];
    if (!enabled || before?.docId !== docId) { marks.current.clear(); return; }
    let place: Edit | undefined;
    const edit: Edit = at => (place ??= followText(before.content, content))(at);
    const here = written.has(content), restored = !here && waitingIn(waiting.current, content);
    for (const [id, mark] of marks.current) {
      if (here || (mark.edits.length && !restored)) marks.current.set(id, { ...mark, edits: [...mark.edits, edit] });
      else marks.current.delete(id);
    }
  }, [enabled, docId, content]);

  useLayoutEffect(() => {
    if (!enabled) return;
    remember(inputRef.current, marks.current, waitingIn(waiting.current, content));
    follow(inputRef.current, marks.current);
    const left = [...marks.current].filter(([, mark]) => mark.edits.length);
    if (left.length) waiting.current = [...waiting.current.filter(body => body.content !== content), { content, marks: new Map(left) }];
  }, [enabled, docId, content, overlay.overlaySnapshot, blockRects, fontRevision]);
}

function lineAnchor(shape: OverlayShape): BlockAnchor | undefined {
  return shape.anchor?.type === "block" && shape.anchor.line ? shape.anchor : undefined;
}
const sameLine = (a: BlockAnchor, b: BlockAnchor) => a.blockId === b.blockId && a.line?.index === b.line?.index;

/** The group carries its members, so all of them read the line of the group. */
function rootOf(shape: OverlayShape, byId: ReadonlyMap<string, OverlayShape>): OverlayShape {
  let root = shape;
  for (let depth = 0; root.parentId && depth < 32; depth++) {
    const parent = byId.get(root.parentId);
    if (parent?.type !== "group") break;
    root = parent;
  }
  return root;
}

/** The words after an edit. Undefined once they are deleted. */
function carry(words: Words | undefined, edit: Edit): Words | undefined {
  const start = words && edit(words.start), near = words && edit(words.near);
  // The words of the figure went to another paragraph while the beginning of its line stayed.
  const to = near && !near.removed && (words.touching || start?.removed || near.blockId !== start?.blockId) ? near : start;
  return start && near && to && !to.removed ? { ...words, start: to, near } : undefined;
}

/** Ties the figures with edits to follow to the line that now holds their words. */
function follow(input: Input, marks: Map<string, Mark>) {
  const { flowRef, overlayRef, commitRef, preservedShapeIdsRef, zoomFactor, fontsAreLoaded } = input;
  const waiting = [...marks].filter(([, mark]) => mark.edits.length);
  const flow = flowRef.current, snapshot = overlayRef.current.overlaySnapshot;
  if (!flow || !snapshot || !waiting.length) return;
  const settled = isTextFlowMeasurementReady(flow) && fontsAreLoaded();
  const find = blockElementFinder(flow);
  const normalized = normalizeOverlaySnapshot(snapshot);
  const byId = new Map(normalized.shapes.map(shape => [shape.id, shape]));
  const targets = new Map<string, { blockId: string; index: number; dy: number }>();

  for (const [id, mark] of waiting) {
    const { anchor } = mark, shape = byId.get(id);
    if (!shape) { marks.delete(id); continue; }
    // The figure would be left at an old place without its paragraph: that one is tied at once, and again with the others.
    if (!settled && find(anchor.blockId)) continue;
    const words = mark.edits.reduce(carry, mark.words(input, settled));
    const line = words && lineOf(find, words.start, zoomFactor);
    if (!line) {
      // Its text was deleted: the figure takes the place of the deleted lines (`reanchorAfterDeletion`), or stays at its line.
      const next = settled ? markOf(input, find, shape, anchor, true) : undefined;
      if (next) marks.set(id, next);
      else marks.delete(id);
      continue;
    }
    const target = { blockId: words.start.blockId, ...line };
    const moved = target.blockId !== anchor.blockId || line.index !== anchor.line!.index;
    const tied = moved ? tiedTo(anchor, target) : anchor;
    if (moved) { targets.set(id, target); mark.given.push(tied); }
    marks.set(id, { ...mark, anchor: tied, ...(settled ? { words: () => words, edits: [], followed: true } : {}) });
  }

  let changed = false;
  const shapes = normalized.shapes.map(shape => {
    const anchor = lineAnchor(shape), root = rootOf(shape, byId);
    const target = targets.get(root.id), rootAnchor = lineAnchor(root);
    if (!anchor || !target || !rootAnchor || !sameLine(anchor, rootAnchor) || preservedShapeIdsRef.current.has(shape.id)) return shape;
    changed = true;
    return { ...shape, anchor: tiedTo(anchor, target) };
  });
  if (!changed) return;
  const next = { ...overlayRef.current, overlaySnapshot: { ...normalized, shapes }, updatedAt: new Date().toISOString() };
  overlayRef.current = next;
  commitRef.current(next, normalized);
}

const tiedTo = (anchor: BlockAnchor, { blockId, index, dy }: { blockId: string; index: number; dy: number }): BlockAnchor => (
  { ...anchor, blockId, dy: dy + anchor.line!.dy, line: { ...anchor.line!, index } });

/** Keeps the marks that belong to the anchors of the document, and reads the words of the other figures. */
function remember(input: Input, marks: Map<string, Mark>, waiting: ReadonlyMap<string, Mark> | undefined) {
  const { flowRef, overlayRef, blockRects, fontRevision, fontsAreLoaded } = input;
  const flow = flowRef.current, shapes = overlayRef.current.overlaySnapshot?.shapes;
  if (!flow || !shapes) { marks.clear(); return; }
  const byId = new Map(shapes.map(shape => [shape.id, shape]));
  for (const id of marks.keys()) if (!byId.has(id)) marks.delete(id);
  // Until the text of an undo or a remote edit is on the screen, its lines cannot be read. A measurement follows it.
  const readable = isTextFlowMeasurementReady(flow), loaded = readable && fontsAreLoaded();
  const find = blockElementFinder(flow);
  for (const shape of shapes) {
    const anchor = lineAnchor(shape);
    if (!anchor || rootOf(shape, byId) !== shape) { marks.delete(shape.id); continue; }
    const width = blockRects.get(anchor.blockId)?.width;
    const known = [marks.get(shape.id), waiting?.get(shape.id)].find(mark => mark && (mark.edits.length ? isGiven(mark, anchor)
      : areOverlayAnchorsEqual(mark.anchor, anchor) && mark.fontRevision === fontRevision && Math.abs((mark.width ?? 0) - (width ?? mark.width ?? 0)) < 0.5));
    const mark = known ? { ...known, anchor } : keepFollowed(input, find, marks.get(shape.id), anchor, loaded) ?? (readable ? markOf(input, find, shape, anchor, loaded) : undefined);
    if (mark) marks.set(shape.id, mark);
    else marks.delete(shape.id);
  }
}

/** A font came in the middle of typing, and the words are still in this line. Those beside the figure may be others by now. */
function keepFollowed(input: Input, find: FindBlock, mark: Mark | undefined, anchor: BlockAnchor, loaded: boolean): Mark | undefined {
  if (!mark?.followed || mark.edits.length || !areOverlayAnchorsEqual(mark.anchor, anchor)) return;
  if (!loaded) return mark;
  if (lineOf(find, mark.words(input, true)!.start, input.zoomFactor)?.index !== anchor.line!.index) return;
  return { ...mark, width: input.blockRects.get(anchor.blockId)?.width, fontRevision: input.fontRevision };
}

/** Reads the words that the figure hangs from, or keeps the paragraph to read them once its fonts are there. */
function markOf(input: Input, find: FindBlock, shape: OverlayShape, anchor: BlockAnchor, loaded: boolean): Mark | undefined {
  const { flowRef, blockRects, fontRevision, zoomFactor } = input;
  const flow = flowRef.current!, block = find(anchor.blockId), rect = blockRects.get(anchor.blockId), bounds = getShapeBounds(shape);
  if (!block) return;
  const figure = { ...bounds, x: (anchor.dx ?? shape.x - (rect?.left ?? 0)) + bounds.x - shape.x, y: anchor.line!.dy + bounds.y - shape.y };
  const mark = { anchor, given: [anchor], width: rect?.width, fontRevision, edits: [] };
  if (loaded) {
    const words = wordsOf(block, anchor, figure, zoomFactor, true);
    return words && { ...mark, words: () => words };
  }
  const withCopy = keepBlock(flow, block);
  return { ...mark, words: (now, settled) => withCopy(now.flowRef.current!, copy => wordsOf(copy, anchor, figure, now.zoomFactor, settled)) };
}

/** The line boxes of a block, numbered as anchors number them, relative to its top left corner. */
function linesOf(block: Element, zoomFactor: number) {
  return measureElementLineBoxes(block, block.getBoundingClientRect(), 1/zoomFactor, 1/zoomFactor);
}

/** `figure` is relative to the left of the block and the top of the line. In a font that is not the final one the block may have fewer lines. */
function wordsOf(block: HTMLElement, anchor: BlockAnchor, figure: OverlayBounds, zoomFactor: number, settled: boolean): Words | undefined {
  const lines = linesOf(block, zoomFactor);
  const line = lines.find(item => item.index === anchor.line!.index) ?? (settled ? undefined : lines.at(-1));
  if (!line) return;
  const origin = block.getBoundingClientRect(), range = block.ownerDocument.createRange();
  let offset = 0, distance = Infinity, start: number | undefined, near = 0;
  for (const text of textRuns(block)) {
    for (let i = 0; i < text.length; i++) {
      const rect = glyphRect(text, i, range);
      const middle = ((rect.top + rect.bottom)/2 - origin.top)/zoomFactor;
      if (!rect.width || middle < line.top || middle > line.top + line.height) continue;
      start ??= offset + i;
      const away = Math.abs(((rect.left + rect.right)/2 - origin.left)/zoomFactor - figure.x - figure.w/2);
      if (away < distance) { distance = away; near = offset + i; }
    }
    offset += text.length;
  }
  if (start === undefined) return;
  const touching = figure.y < line.height && figure.y + figure.h > 0 && distance <= figure.w/2 + 14;
  return { start: { blockId: anchor.blockId, offset: start }, near: { blockId: anchor.blockId, offset: near }, touching };
}

function lineOf(find: FindBlock, at: TextPosition, zoomFactor: number) {
  const block = find(at.blockId);
  if (!block) return;
  let { offset } = at;
  for (const text of textRuns(block)) {
    if (offset < text.length) {
      const rect = glyphRect(text, offset);
      const middle = ((rect.top + rect.bottom)/2 - block.getBoundingClientRect().top)/zoomFactor;
      const line = linesOf(block, zoomFactor).find(item => middle >= item.top && middle <= item.top + item.height);
      return line && { index: line.index, dy: line.top };
    }
    offset -= text.length;
  }
}
