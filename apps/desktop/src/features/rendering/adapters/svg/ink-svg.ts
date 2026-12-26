import type { InkStyle, OverlayPoint } from "@/features/document";
import { INK_GRAIN, inkParts } from "@/features/drawing";
import { escapeHtmlAttribute as escapeAttr } from "../rich-text-html";

export interface InkMarkupOptions {
  /** Has to be the only one on the page: the grain of a pencil is looked up by it. */
  id: string;
  color: string;
  opacity?: number;
  /** Where the origin of the points lies. */
  x: number;
  y: number;
}

const STEP_PX = 20;
/**
 * Where the drawing of one stroke on the paper has its corner. The browser moves each drawing to whole pixels of the
 * screen. So it begins a whole number of steps from the corner of the paper, which are whole pixels there as well (also at
 * 110 % or 125 %): the strokes, and the one under the pencil, stay where they were written. The nearest step, because
 * WebKit paints again all that lies between this corner and the line.
 */
export function inkCorner({ x, y }: OverlayPoint): OverlayPoint {
  const step = (value: number) => Math.trunc(value / STEP_PX) * STEP_PX || 0;
  return { x: step(x), y: step(y) };
}

/** A handwritten stroke as SVG. The stroke being drawn, the page, print, PDF and pictures all use this one. */
export function inkMarkup(ink: InkStyle, points: readonly OverlayPoint[], { id, color, opacity, x, y }: InkMarkupOptions): string {
  const paint = escapeAttr(color), name = escapeAttr(`ink-grain-${id}-`);
  const parts = inkParts(ink, points, opacity);
  const grain = parts.some(part => part.grain !== undefined) ? INK_GRAIN.map(({ size, turn, d }, i) =>
    `<pattern id="${name}${i}" patternUnits="userSpaceOnUse" width="${size}" height="${size}" patternTransform="rotate(${turn})"><path d="${d}" fill="${paint}" stroke="none"/></pattern>`).join("") : "";
  return `<g transform="translate(${Number(x)} ${Number(y)})">${grain && `<defs>${grain}</defs>`}${parts.map(part => part.line
    ? `<path d="${escapeAttr(part.d)}" fill="none" stroke="${paint}" stroke-opacity="${part.opacity}" stroke-width="${Number(part.line.width)}" stroke-linecap="${part.line.cap}" stroke-linejoin="round"/>`
    : `<path d="${escapeAttr(part.d)}" fill="${part.grain === undefined ? paint : `url(#${name}${part.grain})`}" fill-opacity="${part.opacity}" fill-rule="nonzero" stroke="none"/>`).join("")}</g>`;
}
