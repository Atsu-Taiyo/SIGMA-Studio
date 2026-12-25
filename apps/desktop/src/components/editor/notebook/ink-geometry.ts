import { pageFigureBounds } from "./page-view";
import type { InkPin, OverlayPoint, OverlayShape, SigmaDocument } from "@/features/document";
import { notebookSections, type NotebookSection } from "@/lib/notebook";
import type { InkFrame } from "@/lib/notebook-ink";
import { distanceToInk, getShapeBounds, isInk, resolveConnectorEndpoints, resolveInk, strokeBounds, type InkGeometry, type InkLine } from "@/features/drawing";
import { displayRectToModel, displayToModel, modelToDisplay } from "@/features/rendering/core";
import { findBlockElement, findOverlayShapeElement } from "../page-canvas/comment-geometry";
import { glyphRect, textRuns } from "../page-canvas/block-text-dom";
import { readCanvasPageArrangement } from "../page-canvas/page-arrangement-dom";
import { shownClientRects } from "../page-canvas/layout-snapshot";
import { PROBLEM_DISPLAY_HIDDEN_SHAPE_CLASS } from "../editor-shell/use-problem-display-editing";
import type { SheetPlaces } from "@/lib/notebook-pages";
import { targetsOf } from "./snap";

export type CanvasSpace = ReturnType<typeof canvasSpace>;
export function canvasSpace(canvas: HTMLElement) {
  const rect = canvas.getBoundingClientRect();
  const scale = rect.width / (parseFloat(getComputedStyle(canvas).width) || canvas.offsetWidth || rect.width) || 1;
  const stride = Number(canvas.dataset.pageStride) || rect.height / scale || 1;
  // Two pages side by side are only shown so. The note has its places in one column.
  const spread = readCanvasPageArrangement(canvas);
  const point = (x: number, y: number) => {
    const p = { x: (x-rect.left)/scale, y: (y-rect.top)/scale };
    if (!spread) return p;
    const at = displayToModel(spread, p);
    return { x: at.x, y: at.y };
  };
  const box = (r: DOMRect) => {
    const p = { left: (r.left-rect.left)/scale, top: (r.top-rect.top)/scale, width: r.width/scale, height: r.height/scale };
    const at = spread ? displayRectToModel(spread, p) : p;
    return { x: at.left, y: at.top, w: at.width, h: at.height };
  };
  const screen = (p: OverlayPoint) => {
    const at = spread ? modelToDisplay(spread, p) : p;
    return { x: at.x*scale+rect.left, y: at.y*scale+rect.top };
  };
  return { rect, point, screen, box, scale, stride };
}

/** What is seen of the canvas, on the screen: beside the list of pages, and below `top`. */
export function seenPaper(canvas: HTMLElement, top = 0) {
  const paper = canvas.getBoundingClientRect(), room = canvas.closest(".editor-canvas")?.getBoundingClientRect() ?? paper;
  return { left: Math.max(paper.left, room.left, 0), top: Math.max(paper.top, room.top, top),
    right: Math.min(paper.right, room.right, innerWidth), bottom: Math.min(paper.bottom, room.bottom, innerHeight) };
}

/** The start of a section is drawn as a marker (`data-page-section-id`), also when the section is empty. */
export function findSectionElement(canvas: HTMLElement, section: NotebookSection) {
  return canvas.querySelector<HTMLElement>('[data-page-section-id="'+CSS.escape(section.id)+'"]')
    ?? (section.firstBlockId ? findBlockElement(canvas, section.firstBlockId) : undefined);
}

export function locateSheets(canvas: HTMLElement, sections: NotebookSection[], space = canvasSpace(canvas)) {
  // Asked for at every change of a note: one look through the page, not one for each of its sheets.
  const heads = new Map(Array.from(canvas.querySelectorAll<HTMLElement>("[data-page-section-id]")).reverse().map(el => [el.dataset.pageSectionId, el]));
  return sections.map((section, index) => {
    const head = heads.get(section.id) ?? findSectionElement(canvas, section);
    const y = head && space.box(head.getBoundingClientRect()).y;
    // A zero-margin PDF starts exactly at the stride. WebKit rounds the block's top
    // to a layout subpixel, sometimes just inside the gap above its sheet.
    return { ...section, page: !index ? 0 : y == null ? undefined : Math.max(0, Math.floor((y + .5)/space.stride)) };
  });
}

/** Where the sheets lie now. Nothing is known about a sheet whose start is not drawn. */
export function sheetPlaces(canvas: HTMLElement, doc: SigmaDocument, count = Number(canvas.dataset.pageCount) || 1): SheetPlaces {
  const space = canvasSpace(canvas);
  return { count, stride: space.stride, drawn: id => pageFigureBounds(canvas, id), pages: new Map(locateSheets(canvas, notebookSections(doc), space)
    .flatMap(({ id, page }) => page === undefined ? [] : [[id, page] as const])) };
}
/** Where a glyph is drawn, also when its paragraph continues on the next page (`shownClientRects`). */
function drawn(block: Element, rect: DOMRect) {
  return block instanceof HTMLElement && block.closest("[data-box-fragment-source-id]")
    ? shownClientRects(block, rect)[0] : rect;
}

/** The glyph at an offset, or the end of the text for the position after the last one. */
function textRect(block: Element, runs: Text[], offset: number) {
  let last: Text | undefined;
  for (const text of runs) {
    if (offset < text.length) {
      const rect = glyphRect(text, offset);
      return rect.height ? drawn(block, rect) : undefined;
    }
    offset -= text.length;
    if (text.length) last = text;
  }
  if (!last) {
    const rect = block.getBoundingClientRect();
    return rect.width ? drawn(block, rect) : undefined;
  }
  const rect = glyphRect(last, last.length-1);
  return rect.height ? drawn(block, new DOMRect(rect.right, rect.top, 0, rect.height)) : undefined;
}

function touchedText(block: HTMLElement, blockId: string, client: OverlayPoint) {
  const { x, y } = client;
  let start = 0, nearest = 14;
  let hit: { blockId: string; offset: number; rect: DOMRect } | undefined;
  for (const text of textRuns(block)) {
    const range = document.createRange();
    range.selectNodeContents(text);
    const inLine = Array.from(range.getClientRects(), r => drawn(block, r))
      .some(r => r.top-10 <= y && y <= r.bottom+10 && r.left-14 <= x && x <= r.right+14);
    if (inLine) for (let i=0; i<text.length; i++) {
      const rect = drawn(block, glyphRect(text, i));
      const distance = Math.hypot(Math.max(0, rect.left-x, x-rect.right), Math.max(0, rect.top-y, y-rect.bottom));
      if (distance >= nearest) continue;
      nearest = distance;
      hit = { blockId, offset: start+i, rect };
      if (distance === 0) return hit;
    }
    start += text.length;
  }
  return hit;
}

/** Marks written this close above, below or beside a line belong to it and move up and down with it. */
const LINE_REACH_PX = 60;

interface TextLine { blockId: string; offset: number; x: number; y: number; w: number; h: number }

/** The first glyph of each line of a block on one page. */
function linesOf(block: HTMLElement, space: CanvasSpace, page: number) {
  const lines: TextLine[] = [];
  let start = 0, top = -Infinity;
  for (const text of textRuns(block)) {
    if (text.parentElement?.closest("[data-sigma-doc-id]") === block) for (let i=0; i<text.length; i++) {
      const natural = glyphRect(text, i);
      if (!natural.height || natural.top < top + natural.height*.6) continue;
      top = natural.top;
      const line = space.box(drawn(block, natural));
      if (Math.floor(line.y/space.stride) === page) lines.push({ blockId: block.dataset.sigmaDocId!, offset: start+i, ...line });
    }
    start += text.length;
  }
  return lines;
}

/**
 * The line a mark belongs to. Room which the text leaves open, as for a drawing below a question,
 * belongs to the line above it. On the free part of the page after the text there is no such line.
 */
function nearestLine(canvas: HTMLElement, p: OverlayPoint, space: CanvasSpace) {
  const page = Math.floor(p.y/space.stride);
  const blocks = Array.from(canvas.querySelectorAll<HTMLElement>(".page-flow [data-sigma-doc-id]"), block => ({
    block, bounds: space.box(block.getBoundingClientRect()),
    // A paragraph continued on the next page is drawn below its own rectangle.
    split: !!block.closest("[data-box-fragment-source-id]"),
  }));
  let best = LINE_REACH_PX;
  let hit: TextLine | undefined;
  for (const { block, bounds, split } of blocks) {
    if (!split && (bounds.y > p.y+best || bounds.y+bounds.h < p.y-best)) continue;
    const aside = Math.max(0, bounds.x-p.x, p.x-bounds.x-bounds.w);
    for (const line of linesOf(block, space, page)) {
      const distance = Math.max(0, line.y-p.y, p.y-line.y-line.h) + Math.min(24, aside/8);
      if (distance < best) { best = distance; hit = line; }
    }
  }
  if (hit) return hit;
  const column = blocks.filter(({ block, bounds, split }) => block.textContent?.trim()
    && bounds.x-LINE_REACH_PX < p.x && p.x < bounds.x+bounds.w+LINE_REACH_PX
    && (split || (bounds.y+bounds.h > page*space.stride && bounds.y < (page+1)*space.stride)));
  if (!column.some(({ bounds }) => bounds.y > p.y)) return;
  for (const { block } of column.filter(({ bounds }) => bounds.y < p.y).sort((a,b) => b.bounds.y-a.bounds.y)) {
    const line = linesOf(block, space, page).filter(l => l.y < p.y).at(-1);
    if (line) return line;
  }
}

/** Lines which touch are one drawing. Labels and further parts of it lie a little apart. */
const TOUCHING_PX = 6, DRAWING_PX = 28;

/** Where the strokes on the page are drawn, on the screen. Measured once for strokes taken in together. Those hidden with parts of the problems are not seen. */
export function inkOnScreen(canvas: HTMLElement) {
  return Array.from(canvas.querySelectorAll<HTMLElement>(`[data-ink-brush]:not(.${PROBLEM_DISPLAY_HIDDEN_SHAPE_CLASS})`), el => ({ id: el.dataset.overlayShapeId!, rect: el.getBoundingClientRect() }));
}

/**
 * The strokes around a new one, where the editor draws them now. `drawn` are the strokes on the page, and
 * `fresh` the ones taken in a moment ago, which the page does not draw yet.
 */
export function strokesAround(canvas: HTMLElement, points: readonly OverlayPoint[], shapes: OverlayShape[], sections: NotebookSection[],
  { drawn = inkOnScreen(canvas), fresh = [] }: { drawn?: ReturnType<typeof inkOnScreen>; fresh?: readonly InkLine[] } = {}) {
  const { screen, scale } = canvasSpace(canvas);
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const a = screen({ x: Math.min(...xs), y: Math.min(...ys) }), b = screen({ x: Math.max(...xs), y: Math.max(...ys) });
  const reach = DRAWING_PX*scale;
  const near = new Set<string>();
  for (const { id, rect: r } of drawn) {
    if (r.left-reach <= b.x && a.x <= r.right+reach && r.top-reach <= b.y && a.y <= r.bottom+reach) near.add(id);
  }
  const around = near.size ? resolveCanvasInk(canvas, shapes.filter(s => near.has(s.id)), sections).filter(isInk) : [];
  const left = Math.min(...xs)-DRAWING_PX, right = Math.max(...xs)+DRAWING_PX, top = Math.min(...ys)-DRAWING_PX, bottom = Math.max(...ys)+DRAWING_PX;
  for (const stroke of fresh) {
    const box = strokeBounds([stroke]);
    if (box.left <= right && left <= box.left+box.width && box.top <= bottom && top <= box.top+box.height) around.push(stroke);
  }
  return around;
}

export interface WrittenStroke { stroke: InkLine; at: number }
export const justWritten = (stroke: InkLine, at = performance.now()): WrittenStroke => ({ stroke, at });

/** The part of a letter written a moment ago, when the new part is close enough to belong to it. `now` is when it was written. */
export function sameLetter(before: WrittenStroke | undefined, points: readonly OverlayPoint[], now = performance.now()) {
  if (!before || isMarker(before.stroke.props.ink.brush) || now-before.at > 1500) return;
  const a = strokeBounds([before.stroke]);
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const b = { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
  const small = Math.max(a.width, a.height, b.right-b.left, b.bottom-b.top) < 90;
  return small && b.left < a.left+a.width+12 && b.right > a.left-12 && b.top < a.top+a.height+12 && b.bottom > a.top-12
    ? before.stroke : undefined;
}

export const isMarker = (brush: string) => brush === "highlighter" || brush === "tape";
const isPen = (stroke: InkLine) => !isMarker(stroke.props.ink.brush);

function nearestStroke(strokes: readonly InkLine[], points: readonly OverlayPoint[], reach: number) {
  let nearest: InkLine | undefined;
  for (const stroke of strokes) {
    if (!stroke.props.ink.pin) continue;
    const box = strokeBounds([stroke]);
    points.forEach((p, i) => {
      // A straight line has two points only.
      const last = points[i-1] ?? p;
      const steps = Math.max(1, Math.ceil(Math.hypot(p.x-last.x, p.y-last.y)/TOUCHING_PX));
      for (let step=1; step<=steps; step++) {
        const at = { x: last.x+(p.x-last.x)*step/steps, y: last.y+(p.y-last.y)*step/steps };
        if (at.x < box.left-reach || at.x > box.left+box.width+reach || at.y < box.top-reach || at.y > box.top+box.height+reach) continue;
        const distance = distanceToInk(stroke, at);
        if (distance <= reach) { nearest = stroke; reach = distance-.01; }
      }
    });
  }
  return nearest;
}

export interface InkPlace {
  /** Keep the stroke on the paper, whatever the text does. */
  fixed?: boolean;
  /** Markers and tape belong to what they cover, pens first to the drawing they continue. */
  marker?: boolean;
  /** The part of the same letter written just before. */
  beside?: InkLine;
  /** Strokes nearby, as `strokesAround` finds them. */
  around?: readonly InkLine[];
}

/** `points` are the stroke in canvas coordinates. Its first point is the origin which the pin places. */
export function anchorInk(
  canvas: HTMLElement, points: readonly OverlayPoint[], sections: NotebookSection[], { fixed, marker, beside, around = [] }: InkPlace = {},
): InkPin | undefined {
  const space = canvasSpace(canvas);
  const p = points[0];
  if (!fixed) {
    // The parts of one letter or drawing stay together, whatever text each of them touches.
    const joined = beside ?? (marker ? undefined : nearestStroke(around.filter(isPen), points, TOUCHING_PX));
    const shared = joined && sharePin(canvas, space, joined, p);
    if (shared) return shared;
    const step = Math.max(1, Math.ceil(points.length/8));
    for (let i=0; i<points.length; i+=step) {
      const pin = touched(canvas, space, points[i], p);
      if (pin) return pin;
    }
    const drawing = nearestStroke(around, points, DRAWING_PX);
    const also = drawing && sharePin(canvas, space, drawing, p);
    if (also) return also;
    const line = nearestLine(canvas, p, space);
    if (line) return { type: "text", blockId: line.blockId, offset: line.offset, dx: p.x, dy: p.y-line.y, edge: true };
  }
  const page = Math.max(0, Math.floor(p.y/space.stride));
  const section = locateSheets(canvas, sections, space).reverse().find(s => s.page !== undefined && s.page <= page);
  if (section?.page === undefined) return;
  return { type: "sheet", sectionId: section.id, leaf: page-section.page, dx: p.x, dy: p.y-page*space.stride };
}

/** The same owner at the same distance, so that both strokes always move alike. */
function sharePin(canvas: HTMLElement, space: CanvasSpace, stroke: InkLine, p: OverlayPoint): InkPin | undefined {
  const { pin } = stroke.props.ink;
  const dx = p.x-stroke.x, dy = p.y-stroke.y;
  if (pin?.type === "text" || pin?.type === "sheet") return { ...pin, dx: pin.dx+dx, dy: pin.dy+dy };
  if (!pin || pin.type === "free") return;
  const owner = pin.type === "formula" ? findFormula(canvas, pin.mathInlineId) : findOverlayShapeElement(canvas, pin.shapeId);
  const box = owner && space.box(owner.getBoundingClientRect());
  return box?.w && box.h ? { ...pin, rx: pin.rx+dx/box.w, ry: pin.ry+dy/box.h } : undefined;
}

export function findFormula(canvas: HTMLElement, id: string) {
  const name = '[data-id="'+CSS.escape(id)+'"]';
  return canvas.querySelector<HTMLElement>(".inline-math-node"+name+",[data-sigma-doc-math-inline]"+name) ?? undefined;
}

function touched(canvas: HTMLElement, space: CanvasSpace, at: OverlayPoint, p: OverlayPoint): InkPin | undefined {
  const client = space.screen(at);
  for (const el of document.elementsFromPoint(client.x, client.y).filter(el => canvas.contains(el))) {
    const shape = el.closest<HTMLElement>("[data-overlay-shape-id]");
    // A line on a photo stays where it was written when the photo is moved: it belongs to what is under the photo.
    if (shape?.matches(".overlay-shape-image:not(.locked)")) continue;
    if (shape && !shape.dataset.inkBrush && shape.dataset.overlayShapeId) {
      const b = space.box(shape.getBoundingClientRect());
      if (b.w && b.h) return { type: "figure", shapeId: shape.dataset.overlayShapeId, rx: (p.x-b.x)/b.w, ry: (p.y-b.y)/b.h };
    }
    const block = el.closest<HTMLElement>("[data-sigma-doc-id]");
    if (!block?.dataset.sigmaDocId) continue;
    const blockId = block.dataset.sigmaDocId;
    const formula = el.closest<HTMLElement>(".inline-math-node[data-id],[data-sigma-doc-math-inline][data-id]");
    if (formula?.dataset.id) {
      const b = space.box(formula.getBoundingClientRect());
      if (b.w && b.h) return { type: "formula", mathInlineId: formula.dataset.id, rx: (p.x-b.x)/b.w, ry: (p.y-b.y)/b.h };
    }
    // The rest of a split paragraph is a copy. Offsets and lines are those of the original.
    const hit = touchedText(findBlockElement(canvas, blockId) ?? block, blockId, client);
    if (!hit) return;
    const origin = space.point(hit.rect.left, hit.rect.top);
    return { type: "text", blockId, offset: hit.offset, dx: p.x-origin.x, dy: p.y-origin.y };
  }
}

/** Whether a marker under the letters would be hidden here, by a picture or by a box with its own color. */
export function coversMarks(canvas: HTMLElement, points: readonly OverlayPoint[]) {
  const space = canvasSpace(canvas);
  const step = Math.max(1, Math.ceil(points.length/8));
  for (let i=0; i<points.length; i+=step) {
    const client = space.screen(points[i]);
    for (const el of document.elementsFromPoint(client.x, client.y)) {
      if (el.closest(".page-flow")) {
        if (el.matches("img,canvas,video")) return true;
        const { backgroundColor, backgroundImage } = getComputedStyle(el);
        if (backgroundImage !== "none" || !/^(transparent|rgba\(.*, 0\))$/.test(backgroundColor)) return true;
      }
    }
    // Figures over the text do not take part in hit testing.
    for (const el of canvas.querySelectorAll<HTMLElement>("[data-overlay-shape-id]:not([data-ink-brush])")) {
      if (el.closest(".page-overlay-background-layer")) continue;
      const box = el.getBoundingClientRect();
      if (box.left <= client.x && client.x <= box.right && box.top <= client.y && client.y <= box.bottom) return true;
    }
  }
  return false;
}

/** The frames of the formulas and figures which pins name, as the editor draws them now. */
export function pinFrames(canvas: HTMLElement) {
  const space = canvasSpace(canvas);
  return (pin: InkPin): InkFrame | undefined => {
    const el = pin.type === "formula" ? findFormula(canvas, pin.mathInlineId) : pin.type === "figure" ? findOverlayShapeElement(canvas, pin.shapeId) : undefined;
    const box = el?.getBoundingClientRect().width ? space.box(el.getBoundingClientRect()) : undefined;
    return box?.w && box.h ? { w: box.w, h: box.h } : undefined;
  };
}

export function resolveCanvasInk(canvas: HTMLElement, shapes: OverlayShape[], sections: NotebookSection[]): OverlayShape[] {
  if (!shapes.some(s => isInk(s) && s.props.ink.pin)) return shapes;
  if (!canvas.getBoundingClientRect().width) return shapes;
  const space = canvasSpace(canvas);
  const sheets = new Map(locateSheets(canvas, sections, space).map(s => [s.id, s.page]));
  const texts = new Map<string, Text[]>();
  const geometry: InkGeometry = {
    sheet(id, leaf) {
      const page = sheets.get(id);
      return page === undefined ? undefined : { x: 0, y: (page+leaf)*space.stride };
    },
    text(id, offset) {
      const block = findBlockElement(canvas, id);
      if (!block) return;
      if (!texts.has(id)) texts.set(id, textRuns(block));
      const rect = textRect(block, texts.get(id)!, offset);
      return rect && space.box(rect);
    },
    formula(id) {
      const el = findFormula(canvas, id);
      if (el?.getBoundingClientRect().width) return space.box(drawn(el, el.getBoundingClientRect()));
    },
    figure(id) {
      const el = findOverlayShapeElement(canvas,id);
      if (el?.getBoundingClientRect().width) return space.box(el.getBoundingClientRect());
      return pageFigureBounds(canvas, id);
    },
  };
  let changed = false;
  const next = shapes.map(shape => {
    if (!isInk(shape)) return shape;
    // A previous editing surface may have attached a generic block anchor.
    // An explicit notebook pin must own the projection, even when its target is gone.
    const pinned = shape.props.ink.pin && shape.anchor ? {...shape, anchor:undefined} : shape;
    const moved = resolveInk(pinned, geometry);
    if (moved !== shape) changed = true;
    return moved;
  });
  return changed ? next : shapes;
}

export { strokeBounds } from "@/features/drawing";

/**
 * How far from its own coordinates the editor draws a figure now. One which hangs on text keeps the coordinates it had
 * when it was last moved, and is drawn where that text is. `joined`: an end of this line lies on a figure and stays
 * there, so that the other side of its box tells how far the line itself has gone.
 */
function drift(canvas: HTMLElement, shape: OverlayShape, joined = false): OverlayPoint | undefined {
  const style = findOverlayShapeElement(canvas, shape.id)?.style, [left, top, width, height] = [style?.left, style?.top, style?.width, style?.height].map(length => parseFloat(length ?? ""));
  if (Number.isNaN(left) || Number.isNaN(top)) return;
  const { x, y, w, h } = getShapeBounds(shape), off = (near: number, far: number) => joined && Math.abs(near) < .01 ? far || 0 : near;
  return { x: off(left - x, left + width - x - w), y: off(top - y, top + height - y - h) };
}
/** The figures of `ids` at the place where they are drawn. A group is drawn as its members, and a line which is joined to figures from one to the other. */
export function resolveCanvasFigures(canvas: HTMLElement, shapes: OverlayShape[], ids: ReadonlySet<string>): OverlayShape[] {
  const by = (shape: OverlayShape, off: OverlayPoint | undefined) => !off || Math.hypot(off.x, off.y) < .01 ? shape : { ...shape, x: shape.x + off.x, y: shape.y + off.y };
  const placed = shapes.map(shape => !ids.has(shape.id) || isInk(shape) || targetsOf(shape).length ? shape
    : by(shape, drift(canvas, shape) ?? shapes.filter(s => s.parentId === shape.id).map(s => drift(canvas, s)).find(Boolean)));
  const lines = placed.filter(shape => ids.has(shape.id) && targetsOf(shape).length);
  if (!lines.length) return placed;
  const known = new Map(placed.map(shape => [shape.id, shape]));
  const run = new Map(lines.map(line => {
    const ends = targetsOf(line).flatMap(id => known.get(id) ?? []), route = (line: OverlayShape) => resolveConnectorEndpoints([line, ...ends])[0], now = route(line);
    const off = drift(canvas, now, true);
    return [line.id, off && Math.hypot(off.x, off.y) >= .01 ? route(by(line, off)) : now];
  }));
  return placed.map(shape => run.get(shape.id) ?? shape);
}
