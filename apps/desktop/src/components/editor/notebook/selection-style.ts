import type { OverlayShape } from "@/features/document";
import { isInk } from "@/features/drawing";
import { colored, FIGURE_SIZES, hasColor, hasLineWidth, lined } from "./figures";
import { INK_WIDTHS, type DrawingTool } from "./ink-preferences";

/** Five widths for each tool. A figure and a pen which are chosen together take the same place in their lists. */
export const WIDTH_STEPS = FIGURE_SIZES.length;

const toolOf = (shape: OverlayShape): DrawingTool => {
  const brush = isInk(shape) ? shape.props.ink.brush : "pen";
  return brush === "highlighter" || brush === "tape" ? brush : "pen";
};
/** Whose colors are offered: those of the marker for markers alone, those of the pen as soon as anything else is chosen. */
export function paletteOf(chosen: readonly OverlayShape[]): DrawingTool | undefined {
  const tools = new Set(chosen.filter(s => hasColor(s) || hasLineWidth(s)).map(toolOf));
  return tools.has("pen") || tools.size > 1 ? "pen" : tools.values().next().value;
}
/** Markers and tape keep their own look when they are chosen together with writing. */
const takes = (shape: OverlayShape, palette: DrawingTool) => toolOf(shape) === palette;

export const withColor = (shape: OverlayShape, palette: DrawingTool, color: string) => takes(shape, palette) ? colored(shape, color) : shape;
export function withWidth(shape: OverlayShape, palette: DrawingTool, step: number): OverlayShape {
  if (!takes(shape, palette)) return shape;
  if (!isInk(shape)) return lined(shape, FIGURE_SIZES[step]);
  const width = INK_WIDTHS[palette][step];
  return { ...shape, props: { ...shape.props, strokeScale: width / 5, ink: { ...shape.props.ink, width } } };
}

/** The color and the width which everything chosen shares, or nothing where they differ. */
export function sharedStyle(chosen: readonly OverlayShape[], palette: DrawingTool): { color?: string; step?: number } {
  const own = chosen.filter(s => takes(s, palette));
  const only = <T,>(values: readonly T[]) => values.length && values.every(v => v === values[0]) ? values[0] : undefined;
  const step = only(own.filter(hasLineWidthOrInk).map(s => isInk(s) ? INK_WIDTHS[palette].indexOf(s.props.ink.width)
    : "size" in s.props ? FIGURE_SIZES.indexOf(s.props.size as typeof FIGURE_SIZES[number]) : -1));
  return { color: only(own.filter(hasColor).map(s => (s.props as { color: string }).color.toLowerCase())), step: step === -1 ? undefined : step };
}
const hasLineWidthOrInk = (shape: OverlayShape) => isInk(shape) || hasLineWidth(shape);
/** A picture or a table has neither a color nor a width of lines to choose here. */
export const hasStyle = (chosen: readonly OverlayShape[]) => paletteOf(chosen) !== undefined;
export const hasWidths = (chosen: readonly OverlayShape[]) => chosen.some(hasLineWidthOrInk);
