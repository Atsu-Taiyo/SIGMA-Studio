import type { InkStroke, OverlayShape, SigmaBodyBlock, SigmaDocument } from "@/features/document";
import { estimateTopLevelBlockRects } from "@/features/document/application/block-rect-estimate";
import { getPageMetrics } from "@/features/document/application/page-layout";
import { sectionsOf } from "@/features/document/model/page-section";
import { getShapeBounds } from "@/features/drawing/shape-bounds";
import { figureSection, inkOwners } from "@/lib/notebook-ink";

/** What is written by hand on one sheet of a note, or around one thing on it. The app reads its letters (`Handwriting.swift`). */
export interface Handwriting {
  /** The page it is on, from 1. Left out where only the note laid out would tell it. */
  page?: number;
  strokes: WrittenStroke[];
  /** How many of the strokes each row of an answer has, one after the other: the picture of it then has a number at each row. */
  rows?: number[];
}
export interface WrittenStroke {
  id: string;
  /** Where its first point lies. Left out: where it was written, as its data says. */
  x?: number;
  y?: number;
  /** `x` and `y` count from this place in the text, and where that is only the note laid out would tell. Left out: from the edge of the sheet. */
  on?: string;
  data: string;
}

/** Letters are written with a pen. A marker or a tape lies over what is there already. */
const isPen = ({ brush }: InkStroke) => brush !== "highlighter" && brush !== "tape";

/**
 * The handwriting of a note, in the order of its sheets. The note need not be open: where a stroke lies is taken from what it hangs
 * on, without laying anything out. So a stroke hangs together with those which hang on the same thing, wherever that is by now.
 */
export function handwriting(document: SigmaDocument): Handwriting[] {
  const shapes = document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [], byId = new Map(shapes.map(shape => [shape.id, shape]));
  const isHidden = (shape?: OverlayShape): boolean => !!shape && (!!shape.hidden || isHidden(byId.get(shape.parentId ?? "")));
  const hidden = new Set(shapes.flatMap(shape => shape.type === "inkLayer" && isHidden(shape) ? [shape.props.chunkId] : []));
  const strokes = document.ink?.chunks.flatMap(chunk => hidden.has(chunk.id) ? [] : chunk.strokes.filter(isPen)) ?? [];
  if (!strokes.length) return [];

  const sheets = sheetsOf(document), owners = inkOwners(document), lines = formulaLines(document);
  const parts = new Map<string, Handwriting & { order: number }>();
  const put = (thing: string, section: string | undefined, leaf: number | undefined, stroke: WrittenStroke) => {
    let part = parts.get(thing);
    if (!part) {
      const sheet = sheets.get(section ?? ""), page = sheet?.first && (leaf !== undefined ? sheet.first + leaf : sheet.only ? sheet.first : undefined);
      part = { ...(page && { page }), strokes: [], order: (sheet?.order ?? sheets.size) + (sheet?.only ? leaf ?? 0 : Math.min(leaf ?? 0, 999) / 1000) };
      parts.set(thing, part);
    }
    part.strokes.push(stroke);
  };
  for (const { id, data, pin } of strokes) switch (pin.type) {
    case "sheet": put(`sheet ${pin.sectionId} ${pin.leaf}`, pin.sectionId, pin.leaf, { id, x: pin.dx, y: pin.dy, data }); break;
    // An edge pin counts from the left edge of the paper and the top of its line, the others from their letter.
    case "text": put(`text ${pin.blockId}`, owners.sectionOfNode.get(pin.blockId), undefined, { id, x: pin.dx, y: pin.dy, on: `${pin.offset}${pin.edge ? " edge" : ""}`, data }); break;
    case "formula": put(`text ${lines.get(pin.mathInlineId) ?? pin.mathInlineId}`, owners.sectionOfNode.get(pin.mathInlineId), undefined, { id, data }); break;
    case "figure": {
      const { w, h } = (byId.get(pin.shapeId)?.props ?? {}) as { w?: number; h?: number };
      put(`figure ${pin.shapeId}`, figureSection(document, pin.shapeId, owners), undefined, { id, ...(w && h && { x: pin.rx * w, y: pin.ry * h }), data });
      break;
    }
    case "free": put("free", undefined, undefined, { id, data });
  }
  return [...parts.values()].sort((a, b) => a.order - b.order).map(({ page, strokes }) => ({ ...(page && { page }), strokes }));
}

interface Sheet { order: number; first?: number; only: boolean }

/** On which page each section begins, and whether it is one sheet: as far as that is known without the text being laid out. */
function sheetsOf(document: SigmaDocument): Map<string, Sheet> {
  const sheets = new Map<string, Sheet>();
  let first: number | undefined = 1;
  sectionsOf(document.content).forEach(({ section, blocks }, order) => {
    const only = isShort(document, blocks);
    sheets.set(section.id, { order, first, only });
    // Text makes pages, and strokes do not: those further down than their section lie on the pages of the next (`use-page-canvas-measurement.ts`).
    first = first !== undefined && only ? first + 1 : undefined;
  });
  return sheets;
}

/** The text ends far above the lower edge of its first sheet, even if it is much larger than estimated, and so does what hangs on it. */
function isShort({ pageLayout }: SigmaDocument, blocks: SigmaBodyBlock[]): boolean {
  if (!blocks.length) return true;
  const { page } = getPageMetrics(pageLayout), rects = estimateTopLevelBlockRects(blocks, pageLayout);
  return [...rects.values()].every(({ top, height }) => top + height < page.heightPx / 3)
    && (pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).every(shape => {
      const anchor = shape.anchor, text = anchor?.type === "block" && rects.get(anchor.blockId);
      if (!text) return true;
      const { y, h } = getShapeBounds(shape);
      // A picture as large as the paper ends at its edge.
      return text.top + anchor.dy + (y - shape.y) + h < page.heightPx + 8;
    });
}

/** The line of text in which each formula stands. */
function formulaLines({ content }: SigmaDocument): Map<string, string> {
  const lines = new Map<string, string>();
  const read = (node: unknown, line?: string) => {
    if (Array.isArray(node)) { for (const each of node) read(each, line); return; }
    if (!node || typeof node !== "object") return;
    const { type, id, ...rest } = node as { type?: string; id?: string };
    if (type === "mathInline" && id && line) lines.set(id, line);
    else for (const value of Object.values(rest)) read(value, typeof id === "string" ? id : line);
  };
  read(content);
  return lines;
}
