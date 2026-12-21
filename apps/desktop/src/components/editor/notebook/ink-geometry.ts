import type { InkPin, OverlayPoint, OverlayShape, PageSection } from "@/features/document";
import { isInk, resolveInk, type InkGeometry } from "@/features/drawing";
import { findBlockElement, findOverlayShapeElement } from "../page-canvas/comment-geometry";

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

function textRuns(block: Element) {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      return node.parentElement?.closest(".inline-math-node,[data-sigma-doc-math-inline],[contenteditable=false]") ?
        NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    },
  });
  const result: Text[] = [];
  while (walker.nextNode()) result.push(walker.currentNode as Text);
  return result;
}

function glyph(text: Text, index: number) {
  const range = document.createRange();
  range.setStart(text, index);
  range.setEnd(text, index + 1);
  return range.getBoundingClientRect();
}

export function locateSheets(canvas: HTMLElement, sections: PageSection[], space = canvasSpace(canvas)) {
  return sections.map((section, index) => {
    const head = findBlockElement(canvas, section.startBlockId);
    const y = head && space.box(head.getBoundingClientRect()).y;
    return { ...section, page: !index ? 0 : y == null ? undefined : Math.max(0, Math.floor(y/space.stride)) };
  });
}

export function anchorInk(canvas: HTMLElement, p: OverlayPoint, sections: PageSection[], fixed = false): InkPin | undefined {
  const space = canvasSpace(canvas);
  const { x, y } = space.screen(p);
  const hits = fixed ? [] : document.elementsFromPoint(x,y).filter(el => canvas.contains(el));
  for (const el of hits) {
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
    let offset = 0;
    let nearest = 14;
    let pin: InkPin | undefined;
    for (const text of textRuns(block)) {
      const range = document.createRange();
      range.selectNodeContents(text);
      const inLine = Array.from(range.getClientRects()).some(r => r.top-10 <= y && y <= r.bottom+10 && r.left-14 <= x && x <= r.right+14);
      if (inLine) {
        for (let i=0; i<text.length; i++) {
          const b = glyph(text, i);
          const distance = Math.hypot(Math.max(0, b.left-x, x-b.right), Math.max(0, b.top-y, y-b.bottom));
          if (distance >= nearest) continue;
          nearest = distance;
          const origin = space.point(b.left,b.top);
          pin = { type: "text", blockId, offset: offset+i, dx: p.x-origin.x, dy: p.y-origin.y };
          if (distance === 0) break;
        }
      }
      offset += text.length;
      if (nearest === 0) break;
    }
    if (pin) return pin;
    break;
  }
  const page = Math.max(0, Math.floor(p.y/space.stride));
  const section = locateSheets(canvas, sections, space).reverse().find(s => s.page !== undefined && s.page <= page);
  if (section?.page === undefined) return;
  return { type: "sheet", sectionId: section.id, leaf: page-section.page, dx: p.x, dy: p.y-page*space.stride };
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
      if (!texts.has(id)) {
        const block = findBlockElement(canvas, id);
        if (!block) return;
        texts.set(id, textRuns(block));
      }
      for (const text of texts.get(id)!) {
        if (offset < text.length) {
          const r = glyph(text, offset);
          if (r.height) return space.box(r);
          return;
        }
        offset -= text.length;
      }
    },
    formula(id) {
      const el = canvas.querySelector<HTMLElement>('.inline-math-node[data-id="'+CSS.escape(id)+'"],[data-sigma-doc-math-inline][data-id="'+CSS.escape(id)+'"]');
      if (el?.getBoundingClientRect().width) return space.box(el.getBoundingClientRect());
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
