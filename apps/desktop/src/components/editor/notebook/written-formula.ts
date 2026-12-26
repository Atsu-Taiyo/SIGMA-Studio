import type { SigmaDocument } from "@/features/document";
import { MAX_STEPPED_FONT_SIZE } from "@/features/document/font-size-step";
import { ptToPx, pxToPt } from "@/features/document/overlay-text-font";
import { inkPoint, START_TEXT_BOX_WIDTH, type InkLine } from "@/features/drawing";
import { encodeInkData } from "@/features/drawing/ink-data";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { followIntoShape } from "@/lib/object-references";
import { FONT_SIZE_PRESETS } from "../editor-shell/selection-toolbar/text-model";
import { colored, shapesArea } from "./figures";
import { newFormula } from "./insert-items";

type FormulaBox = ReturnType<typeof newFormula>;

/** How large a formula is drawn. */
export interface FormulaMeasure {
  /** How far its letters go up and down from its line, and to the right, in ems. */
  letters(tex: string): { ascentEm: number; descentEm: number; widthEm: number };
  /** What a box takes around its text, and how far down in it the line of its text is. */
  box(shape: FormulaBox): { width: number; height: number; baseline: number };
}

/** The strokes as an app reads them, where they lie to each other. How hard and how fast they were drawn tells nothing about a formula. */
export const strokesToRead = (strokes: readonly InkLine[]) =>
  strokes.map(stroke => ({ id: stroke.id, data: encodeInkData(stroke.props.points.map(point => inkPoint(stroke, point))) }));

/** Nobody has erased or cut one of them since. In another place, or in another size or color, they still say the same. */
export function saysTheSame(before: readonly InkLine[], now: readonly InkLine[]): boolean {
  const points = new Map(now.map(stroke => [stroke.id, stroke.props.points.length]));
  return before.every(({ id, props }) => points.get(id) === props.points.length);
}

/** A size of the list for letters, so that formulas written one after the other come out alike. Handwriting larger than all of those keeps its size. */
function fontSizeFor(pt: number): number {
  const largest = FONT_SIZE_PRESETS[FONT_SIZE_PRESETS.length - 1];
  return pt > largest ? Math.min(MAX_STEPPED_FONT_SIZE, Math.floor(pt)) : FONT_SIZE_PRESETS.findLast(size => size <= pt) ?? FONT_SIZE_PRESETS[0];
}

/** The color which most of them have. */
function colorOf(strokes: readonly InkLine[]): string {
  const counts = new Map<string, number>();
  for (const { props: { color } } of strokes) counts.set(color, (counts.get(color) ?? 0) + 1);
  return [...counts].reduce((most, next) => next[1] > most[1] ? next : most)[0];
}

/**
 * A box with a formula where these strokes are: it begins where they begin and has its middle where they have it, in
 * their color. It is as large as they are and no larger, so that it covers nothing beside them.
 */
export function formulaInPlaceOf(strokes: readonly InkLine[], tex: string, measure: FormulaMeasure): FormulaBox {
  const area = shapesArea(strokes)!, { ascentEm, descentEm, widthEm } = measure.letters(tex);
  const fontSize = fontSizeFor(pxToPt(Math.min(area.height / (ascentEm + descentEm), area.width / widthEm)));
  const plain = newFormula(undefined, tex), box = colored({ ...plain, props: { ...plain.props, fontSize } }, colorOf(strokes)) as FormulaBox;
  const { width, height, baseline } = measure.box(box);
  const middle = baseline + (descentEm - ascentEm) / 2 * ptToPx(fontSize);
  return { ...box, x: area.left, y: area.top + area.height / 2 - middle, props: { ...box.props, w: Math.max(START_TEXT_BOX_WIDTH, Math.ceil(width)), h: height } };
}

/** The note with the box instead of these strokes: one change, so that one undo brings them back as they were. */
export function withFormula(doc: SigmaDocument, strokes: readonly InkLine[], box: FormulaBox): SigmaDocument {
  const gone = new Set(strokes.map(stroke => stroke.id));
  return withInkShapes(followIntoShape(doc, gone, box.id), [...inkShapes(doc).filter(shape => !gone.has(shape.id)), box]);
}
