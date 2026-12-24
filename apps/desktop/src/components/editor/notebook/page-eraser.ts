import { strokeBounds, type InkLine } from "@/features/drawing";
import type { FigureRest } from "./cut-figure";
import { figureArea, isDrawn, type Area, type Figure } from "./figures";
import { DEFAULT_INK_PREFERENCES, erasableOf, type Erasable, type InkPreferences } from "./ink-preferences";

/** What goes, as an eraser leaves it: strokes of which nothing is left, and whole figures. */
export interface Erased { rest: Map<string, InkLine[]>; cuts: FigureRest[] }

/** The page, from 0, on which something is seen. What reaches over two belongs to the one with its middle, so that it goes with one of them only. */
export const pageOf = ({ top, height }: Area, stride: number, count: number) => Math.min(count - 1, Math.max(0, Math.floor((top + height / 2) / stride)));

/**
 * All that the eraser takes, of the kinds which are on, in one go: `ink` and `figures` where they are drawn, as far as they are `on` the
 * page. A figure whose line was erased goes as well, though the eraser finds nothing of it any more: its surface is left.
 */
export function eraseAll(ink: readonly InkLine[], figures: readonly Figure[], erases: InkPreferences["erases"], on: (area: Area) => boolean): Erased {
  return {
    rest: new Map(ink.filter(s => erases[erasableOf(s.props.ink.brush)] && on(strokeBounds([s]))).map(s => [s.id, []])),
    cuts: erases.shape ? figures.filter(s => isDrawn(s) && on(figureArea(s))).map(figure => ({ figure, pieces: [], whole: true })) : [],
  };
}

/** The kinds of which the eraser would find something there. */
export function kindsOn(ink: readonly InkLine[], figures: readonly Figure[], on: (area: Area) => boolean): ReadonlySet<Erasable> {
  const { rest, cuts } = eraseAll(ink, figures, DEFAULT_INK_PREFERENCES.erases, on);
  return new Set([...ink.flatMap(s => rest.has(s.id) ? erasableOf(s.props.ink.brush) : []), ...(cuts.length ? ["shape" as const] : [])]);
}
