import { useLayoutEffect, useRef, type RefObject } from "react";
import { normalizeOverlaySnapshot, type OverlayAnchor, type OverlayBounds, type OverlayShape, type OverlaySnapshot, type PageOverlay, type SigmaDocument } from "@/features/document";
import { getShapeBounds } from "@/features/drawing";
import { followText, type TextPosition } from "@/lib/text-positions";
import { measureElementLineBoxes, type MeasuredBlock } from "../overlay-canvas/anchor";
import { glyphRect, textRuns } from "./block-text-dom";
import { findBlockElement } from "./comment-geometry";

type BlockAnchor = Extract<OverlayAnchor, { type: "block" }>;
type Content = SigmaDocument["content"];

/** Bodies written by this editor. A remote edit brings its author's anchors, and undo the ones from before. */
const written = new WeakSet<Content>();
export function noteLocalEdit(content: Content) { written.add(content); }
export function noteRestoredBody(content: Content) { written.delete(content); }

/** The characters of the line that a figure hangs from: its first one, and the one beside the figure. */
interface Mark {
  anchor: BlockAnchor; width: number | undefined; fontRevision: number; start: TextPosition; near: TextPosition;
  /** The figure is drawn on the text (a ring around a word), so it stays with that word when the line wraps. */
  touching: boolean;
  /** It has followed these words in an edit. They need not stand beside it any more: it goes with their line, not along it. */
  followed?: boolean;
}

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
}

/**
 * An anchor names its line by number. Once text is typed, split or joined above it, the same number is another
 * line, so the figure would stay behind (or jump) while its words move. Remember the words of the line while the
 * page is at rest, and after an edit put the number of the line that now holds them into the anchor.
 */
export function useFiguresFollowText(input: Input) {
  const { enabled, docId, content, blockRects, overlay, fontRevision } = input;
  const marks = useRef(new Map<string, Mark>());
  const body = useRef<{ docId: string; content: Content } | null>(null);
  const inputRef = useRef(input);
  useLayoutEffect(() => { inputRef.current = input; });

  useLayoutEffect(() => {
    const before = body.current;
    body.current = { docId, content };
    if (before?.content === content) return;
    if (!enabled || before?.docId !== docId || !written.has(content)) { marks.current.clear(); return; }
    follow(inputRef.current, before.content, marks.current);
  }, [enabled, docId, content]);

  useLayoutEffect(() => {
    if (enabled) remember(inputRef.current, marks.current);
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

function follow(input: Input, before: Content, marks: Map<string, Mark>) {
  const { content, flowRef, overlayRef, commitRef, preservedShapeIdsRef, zoomFactor } = input;
  const flow = flowRef.current, snapshot = overlayRef.current.overlaySnapshot;
  if (!flow || !snapshot || !marks.size) return;
  const normalized = normalizeOverlaySnapshot(snapshot);
  const byId = new Map(normalized.shapes.map(shape => [shape.id, shape]));
  const place = followText(before, content);
  const targets = new Map<string, { blockId: string; index: number; dy: number } | null>();

  for (const [id, mark] of marks) {
    const root = byId.get(id), anchor = root && lineAnchor(root);
    if (!anchor || !sameLine(anchor, mark.anchor)) { marks.delete(id); continue; }
    const start = place(mark.start), near = place(mark.near);
    // The words of the figure went to another paragraph while the beginning of its line stayed.
    const to = near && !near.removed && (mark.touching || start?.removed || near.blockId !== start?.blockId) ? near : start;
    // Its text was deleted: the figure takes the place of the deleted lines (`reanchorAfterDeletion`).
    if (!to || to.removed || !start || !near) { marks.delete(id); continue; }
    const line = lineOf(flow, to, zoomFactor);
    if (!line) { marks.delete(id); continue; }
    marks.set(id, { ...mark, followed: true, start: to === near ? near : start, near, anchor: { ...mark.anchor, blockId: to.blockId, line: { index: line.index, dy: mark.anchor.line!.dy } } });
    targets.set(id, to.blockId === mark.anchor.blockId && line.index === mark.anchor.line!.index ? null : { blockId: to.blockId, ...line });
  }

  let changed = false;
  const shapes = normalized.shapes.map(shape => {
    const anchor = lineAnchor(shape), root = rootOf(shape, byId);
    const target = targets.get(root.id), rootAnchor = lineAnchor(root);
    if (!anchor || !target || !rootAnchor || !sameLine(anchor, rootAnchor) || preservedShapeIdsRef.current.has(shape.id)) return shape;
    changed = true;
    return { ...shape, anchor: { ...anchor, blockId: target.blockId, dy: target.dy + anchor.line!.dy, line: { ...anchor.line!, index: target.index } } };
  });
  if (!changed) return;
  const next = { ...overlayRef.current, overlaySnapshot: { ...normalized, shapes }, updatedAt: new Date().toISOString() };
  overlayRef.current = next;
  commitRef.current(next, normalized);
}

function remember(input: Input, marks: Map<string, Mark>) {
  const { flowRef, overlayRef, blockRects, fontRevision } = input;
  const flow = flowRef.current, shapes = overlayRef.current.overlaySnapshot?.shapes;
  if (!flow || !shapes) { marks.clear(); return; }
  const byId = new Map(shapes.map(shape => [shape.id, shape]));
  for (const id of marks.keys()) if (!byId.has(id)) marks.delete(id);
  for (const shape of shapes) {
    const anchor = lineAnchor(shape);
    if (!anchor || rootOf(shape, byId) !== shape) { marks.delete(shape.id); continue; }
    const block = blockRects.get(anchor.blockId);
    const known = marks.get(shape.id);
    if (known && sameLine(known.anchor, anchor) && known.fontRevision === fontRevision
      && Math.abs((known.width ?? 0) - (block?.width ?? known.width ?? 0)) < 0.5) continue;
    // A font came in the middle of typing, and the words are still in this line. Those beside the figure may be others by now.
    if (known?.followed && sameLine(known.anchor, anchor) && known.anchor.dx === anchor.dx
      && lineOf(flow, known.start, input.zoomFactor)?.index === anchor.line!.index) {
      marks.set(shape.id, { ...known, width: block?.width, fontRevision });
      continue;
    }
    marks.delete(shape.id);
    const bounds = getShapeBounds(shape);
    const x = (anchor.dx ?? shape.x - (block?.left ?? 0)) + bounds.x - shape.x, y = anchor.line!.dy + bounds.y - shape.y;
    const found = wordsOf(flow, anchor, { ...bounds, x, y }, input.zoomFactor);
    if (found) marks.set(shape.id, { anchor, width: block?.width, fontRevision, ...found });
  }
}

/** The line boxes of a block, numbered as anchors number them, relative to its top left corner. */
function linesOf(block: Element, zoomFactor: number) {
  return measureElementLineBoxes(block, block.getBoundingClientRect(), 1/zoomFactor, 1/zoomFactor);
}

/** `figure` is relative to the left of the block and the top of the line. */
function wordsOf(flow: HTMLElement, anchor: BlockAnchor, figure: OverlayBounds, zoomFactor: number) {
  const block = findBlockElement(flow, anchor.blockId);
  const line = block && linesOf(block, zoomFactor).find(item => item.index === anchor.line!.index);
  if (!block || !line) return;
  const origin = block.getBoundingClientRect();
  let offset = 0, distance = Infinity, start: number | undefined, near = 0;
  for (const text of textRuns(block)) {
    for (let i = 0; i < text.length; i++) {
      const rect = glyphRect(text, i);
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

function lineOf(flow: HTMLElement, at: TextPosition, zoomFactor: number) {
  const block = findBlockElement(flow, at.blockId);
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
