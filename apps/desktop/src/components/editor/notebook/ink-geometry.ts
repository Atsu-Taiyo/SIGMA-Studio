import type { InkPin, OverlayPoint, OverlayShape, PageSection } from "@/features/document";
import { isInk, resolveInk, type InkGeometry, type InkStroke } from "@/features/drawing";
import { findBlockElement, findOverlayShapeElement } from "../page-canvas/comment-geometry";
import { glyphRect, textRuns } from "../page-canvas/block-text-dom";
import { shownClientRects } from "../page-canvas/layout-snapshot";

export type CanvasSpace = ReturnType<typeof canvasSpace>;
export function canvasSpace(canvas: HTMLElement) {
  const rect = canvas.getBoundingClientRect();
  const scale = rect.width / (parseFloat(getComputedStyle(canvas).width) || canvas.offsetWidth || rect.width) || 1;
  const stride = Number(canvas.dataset.pageStride) || rect.height / scale || 1;
  const point = (x: number, y: number) => ({ x: (x-rect.left)/scale, y: (y-rect.top)/scale });
  const box = (r: DOMRect) => ({ ...point(r.left, r.top), w: r.width/scale, h: r.height/scale });
  const screen = (p: OverlayPoint) => ({ x: p.x*scale+rect.left, y: p.y*scale+rect.top });
  return { rect, point, screen, box, scale, stride };
}

export function locateSheets(canvas: HTMLElement, sections: PageSection[], space = canvasSpace(canvas)) {
  return sections.map((section, index) => {
    const head = findBlockElement(canvas, section.startBlockId);
    const y = head && space.box(head.getBoundingClientRect()).y;
    return { ...section, page: !index ? 0 : y == null ? undefined : Math.max(0, Math.floor(y/space.stride)) };
  });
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

function nearestLine(canvas: HTMLElement, p: OverlayPoint, space: CanvasSpace) {
  let best = LINE_REACH_PX;
  let hit: { blockId: string; offset: number; y: number } | undefined;
  const page = Math.floor(p.y/space.stride);
  for (const block of canvas.querySelectorAll<HTMLElement>(".page-flow [data-sigma-doc-id]")) {
    const bounds = space.box(block.getBoundingClientRect());
    // A paragraph continued on the next page is drawn below its own rectangle.
    const split = block.closest("[data-box-fragment-source-id]");
    if (!split && (bounds.y > p.y+best || bounds.y+bounds.h < p.y-best)) continue;
    let start = 0, top = -Infinity;
    for (const text of textRuns(block)) {
      if (text.parentElement?.closest("[data-sigma-doc-id]") === block) for (let i=0; i<text.length; i++) {
        const natural = glyphRect(text, i);
        if (!natural.height || natural.top < top + natural.height*.6) continue;
        top = natural.top;
        const line = space.box(drawn(block, natural));
        if (Math.floor(line.y/space.stride) !== page) continue;
        const aside = Math.max(0, bounds.x-p.x, p.x-bounds.x-bounds.w);
        const distance = Math.max(0, line.y-p.y, p.y-line.y-line.h) + Math.min(24, aside/8);
        if (distance >= best) continue;
        best = distance;
        hit = { blockId: block.dataset.sigmaDocId!, offset: start+i, y: line.y };
      }
      start += text.length;
    }
  }
  return hit;
}

/** `points` are the stroke in canvas coordinates. Its first point is the origin which the pin places. */
export function anchorInk(
  canvas: HTMLElement, points: readonly OverlayPoint[], sections: PageSection[], fixed = false, beside?: InkStroke,
): InkPin | undefined {
  const space = canvasSpace(canvas);
  const p = points[0];
  if (!fixed) {
    // The parts of one handwritten letter stay together, whatever text each of them touches.
    const shared = beside && sharePin(beside, p);
    if (shared) return shared;
    const step = Math.max(1, Math.ceil(points.length/8));
    for (let i=0; i<points.length; i+=step) {
      const pin = touched(canvas, space, points[i], p);
      if (pin) return pin;
    }
    const line = nearestLine(canvas, p, space);
    if (line) return { type: "text", blockId: line.blockId, offset: line.offset, dx: p.x, dy: p.y-line.y, edge: true };
  }
  const page = Math.max(0, Math.floor(p.y/space.stride));
  const section = locateSheets(canvas, sections, space).reverse().find(s => s.page !== undefined && s.page <= page);
  if (section?.page === undefined) return;
  return { type: "sheet", sectionId: section.id, leaf: page-section.page, dx: p.x, dy: p.y-page*space.stride };
}

function sharePin(stroke: InkStroke, p: OverlayPoint): InkPin | undefined {
  const pin = stroke.props.ink.pin;
  return pin?.type === "text" || pin?.type === "sheet"
    ? { ...pin, dx: pin.dx+p.x-stroke.x, dy: pin.dy+p.y-stroke.y } : undefined;
}

function touched(canvas: HTMLElement, space: CanvasSpace, at: OverlayPoint, p: OverlayPoint): InkPin | undefined {
  const client = space.screen(at);
  for (const el of document.elementsFromPoint(client.x, client.y).filter(el => canvas.contains(el))) {
    const shape = el.closest<HTMLElement>("[data-overlay-shape-id]");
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
      if (b.w && b.h) return { type: "formula", mathInlineId: formula.dataset.id, blockId, rx: (p.x-b.x)/b.w, ry: (p.y-b.y)/b.h };
    }
    // The rest of a split paragraph is a copy. Offsets and lines are those of the original.
    const hit = touchedText(findBlockElement(canvas, blockId) ?? block, blockId, client);
    if (!hit) return;
    const origin = space.point(hit.rect.left, hit.rect.top);
    return { type: "text", blockId, offset: hit.offset, dx: p.x-origin.x, dy: p.y-origin.y };
  }
}

export function resolveCanvasInk(canvas: HTMLElement, shapes: OverlayShape[], sections: PageSection[]): OverlayShape[] {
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
      const el = canvas.querySelector<HTMLElement>('.inline-math-node[data-id="'+CSS.escape(id)+'"],[data-sigma-doc-math-inline][data-id="'+CSS.escape(id)+'"]');
      if (el?.getBoundingClientRect().width) return space.box(drawn(el, el.getBoundingClientRect()));
    },
    figure(id) {
      const el = findOverlayShapeElement(canvas,id);
      if (el?.getBoundingClientRect().width) return space.box(el.getBoundingClientRect());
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
