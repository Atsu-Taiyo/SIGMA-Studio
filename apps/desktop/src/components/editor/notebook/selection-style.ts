import type { OverlayShape } from "@/features/document";
import { isInk } from "@/features/drawing";
import { colored, FIGURE_SIZES, hasColor, hasLineWidth, lined } from "./figures";
import { INK_WIDTHS, type DrawingTool, type InkKey } from "./ink-preferences";

/** A figure has five sizes of lines, one for each width of the pen. */
const widthOfSize = (size: unknown) => INK_WIDTHS.pen[FIGURE_SIZES.indexOf(size as typeof FIGURE_SIZES[number])];
const sizeOfWidth = (width: number) => {
  const away = INK_WIDTHS.pen.map(other => Math.abs(other - width));
  return FIGURE_SIZES[away.indexOf(Math.min(...away))];
};

const toolOf = (shape: OverlayShape): DrawingTool => {
  const brush = isInk(shape) ? shape.props.ink.brush : "pen";
  return brush === "highlighter" || brush === "tape" ? brush : "pen";
};
/** Whose colors are offered: those of the marker for markers alone, those of the pen as soon as anything else is chosen. */
export function paletteOf(chosen: readonly OverlayShape[]): DrawingTool | undefined {
  const tools = new Set(chosen.filter(s => hasColor(s) || hasLineWidth(s)).map(toolOf));
  return tools.has("pen") || tools.size > 1 ? "pen" : tools.values().next().value;
}
/** The kind of "write" whose widths are offered, or those of the figures. */
export function keyOf(chosen: readonly OverlayShape[], palette: DrawingTool): InkKey {
  const brush = chosen.filter(isInk).find(shape => takes(shape, palette))?.props.ink.brush;
  return !brush ? "shape" : brush === "pen" ? "ballpoint" : brush;
}
/** Markers and tape keep their own look when they are chosen together with writing. */
const takes = (shape: OverlayShape, palette: DrawingTool) => toolOf(shape) === palette;

export const withColor = (shape: OverlayShape, palette: DrawingTool, color: string) => takes(shape, palette) ? colored(shape, color) : shape;
export function withWidth(shape: OverlayShape, palette: DrawingTool, width: number): OverlayShape {
  if (!takes(shape, palette)) return shape;
  if (!isInk(shape)) return lined(shape, sizeOfWidth(width));
  return { ...shape, props: { ...shape.props, strokeScale: width / 5, ink: { ...shape.props.ink, width } } };
}

/** The color and the width which everything chosen shares, or nothing where they differ. */
export function sharedStyle(chosen: readonly OverlayShape[], palette: DrawingTool): { color?: string; width?: number } {
  const own = chosen.filter(s => takes(s, palette));
  const only = <T,>(values: readonly T[]) => values.length && values.every(v => v === values[0]) ? values[0] : undefined;
  const width = only(own.filter(hasLineWidthOrInk).map(s => isInk(s) ? s.props.ink.width : "size" in s.props ? widthOfSize(s.props.size) : undefined));
  return { color: only(own.filter(hasColor).map(s => (s.props as { color: string }).color.toLowerCase())), width };
}
const hasLineWidthOrInk = (shape: OverlayShape) => isInk(shape) || hasLineWidth(shape);
/** A picture or a table has neither a color nor a width of lines to choose here. */
export const hasStyle = (chosen: readonly OverlayShape[]) => paletteOf(chosen) !== undefined;
export const hasWidths = (chosen: readonly OverlayShape[]) => chosen.some(hasLineWidthOrInk);
