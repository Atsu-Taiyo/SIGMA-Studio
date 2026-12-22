import type { InlineNode, SigmaTableSpec, SigmaTableTrackSize } from "@/features/document";
import { estimateTextWidthEm } from "@/features/drawing";
import { ptToPx } from "@/lib/font-size-units";
import { DEFAULT_MATH_RENDER_ENVIRONMENT } from "@/lib/math-environment";
import { measureTexBoxEm } from "@/features/rendering/adapters";

/** Room for the cell's border and the rounding of the measured box, beyond its padding. */
const SLACK_PX = 6;

function inlineWidthPx(children: readonly InlineNode[], fontSizePx: number): number {
  return children.reduce((sum, child) => {
    if (child.type === "mathInline") return sum + measureTexBoxEm(child.tex, DEFAULT_MATH_RENDER_ENVIRONMENT).widthEm * fontSizePx;
    if (child.type === "text") return sum + estimateTextWidthEm(child.text.replace(/\s+/g, " ")) * fontSizePx;
    return sum;
  }, 0);
}

/**
 * The narrowest each column can be and still show what is in it on one line, such as `f'(x)` in the label column
 * of a variation table: the widest cell of the column (cells that span columns are left out), plus its padding.
 */
export function measureTableColumnContentWidths(table: SigmaTableSpec): number[] {
  return table.columns.map((column) => table.cells
    .filter((cell) => cell.columnId === column.id && (cell.colSpan ?? 1) === 1)
    .reduce((widest, cell) => {
      const style = { ...table.defaultCellStyle, ...cell.style };
      // A cell's font size is in points, as everywhere in a table's style.
      const fontSizePx = ptToPx(style.fontSize ?? 15);
      const content = cell.content.reduce((max, item) => Math.max(max,
        item.type === "paragraph" ? inlineWidthPx(item.children, fontSizePx) : item.label ? inlineWidthPx(item.label, fontSizePx) : 0), 0);
      return content > 0 ? Math.max(widest, Math.ceil(content + 2 * (style.paddingX ?? 8) + SLACK_PX)) : widest;
    }, 0));
}

/**
 * A new table whose columns are at least as wide as what is in them. Only the `min` (and a `max` below it) of the
 * column tracks is raised, so the columns still share the table's width as before; nothing narrows. It is meant for
 * tables as they are made: a table already in a material keeps the tracks it was saved with.
 */
export function fitTableColumnsToContent(table: SigmaTableSpec): SigmaTableSpec {
  const widths = measureTableColumnContentWidths(table);
  let changed = false;
  const columns = table.columns.map((column, index) => {
    const need = widths[index] ?? 0;
    const track = column.width;
    if (track.mode === "fixed" || need <= (track.min ?? 0)) return column;
    changed = true;
    const width: SigmaTableTrackSize = { ...track, min: need, ...(track.max !== undefined && track.max < need ? { max: need } : {}) };
    return { ...column, width };
  });
  return changed ? { ...table, columns } : table;
}

/** The width the tracks of a table ask for at least: the sum of their minimums (fixed tracks count as they are). */
export function tableMinimumWidth(table: SigmaTableSpec): number {
  return table.columns.reduce((sum, column) => sum + (column.width.mode === "fixed" ? column.width.value : column.width.min ?? 0), 0);
}

/**
 * How far an ordinary line of a cell reaches above and below its baseline, in em: `f'(x)`, `x_1` and `e^{2}` stay
 * inside it, while a fraction, or a root that rises above it, does not. Rows are already made tall enough for an
 * ordinary line, so only a cell that reaches past one asks for more.
 */
const LINE_ASCENT_EM = 1;
const LINE_DESCENT_EM = 0.3;

/** The height of a cell's tallest line when it reaches past an ordinary line, or 0 when it does not. */
function inlineTallHeightPx(children: readonly InlineNode[], fontSizePx: number): number {
  let ascent = 0;
  let descent = 0;
  for (const child of children) {
    if (child.type !== "mathInline") continue;
    const box = measureTexBoxEm(child.tex, DEFAULT_MATH_RENDER_ENVIRONMENT);
    ascent = Math.max(ascent, box.ascentEm);
    descent = Math.max(descent, box.descentEm);
  }
  return ascent > LINE_ASCENT_EM || descent > LINE_DESCENT_EM ? (Math.max(ascent, LINE_ASCENT_EM) + Math.max(descent, LINE_DESCENT_EM)) * fontSizePx : 0;
}

/**
 * The least height each row needs for what is in it, such as `\frac{3}{2}` in a variation table: the tallest cell of
 * the row (cells that span rows are left out), plus its padding. A row with nothing taller than an ordinary line
 * needs nothing (0).
 */
export function measureTableRowContentHeights(table: SigmaTableSpec): number[] {
  return table.rows.map((row) => table.cells
    .filter((cell) => cell.rowId === row.id && (cell.rowSpan ?? 1) === 1)
    .reduce((tallest, cell) => {
      const style = { ...table.defaultCellStyle, ...cell.style };
      const fontSizePx = ptToPx(style.fontSize ?? 15);
      const content = cell.content.reduce((max, item) => Math.max(max,
        item.type === "paragraph" ? inlineTallHeightPx(item.children, fontSizePx) : item.label ? inlineTallHeightPx(item.label, fontSizePx) : 0), 0);
      return content > 0 ? Math.max(tallest, Math.ceil(content + 2 * (style.paddingY ?? 5) + SLACK_PX)) : tallest;
    }, 0));
}

/**
 * A new table whose rows are at least as tall as what is in them, as {@link fitTableColumnsToContent} does for its
 * columns: only the `min` (and a `max` below it) of the row tracks is raised, and a table without tall cells is
 * returned as it is.
 */
export function fitTableRowsToContent(table: SigmaTableSpec): SigmaTableSpec {
  const heights = measureTableRowContentHeights(table);
  let changed = false;
  const rows = table.rows.map((row, index) => {
    const need = heights[index] ?? 0;
    const track = row.height;
    if (track.mode === "fixed" || need <= (track.min ?? 0)) return row;
    changed = true;
    const height: SigmaTableTrackSize = { ...track, min: need, ...(track.max !== undefined && track.max < need ? { max: need } : {}) };
    return { ...row, height };
  });
  return changed ? { ...table, rows } : table;
}

/** The height the row tracks of a table ask for at least: the sum of their minimums (fixed tracks count as they are). */
export function tableMinimumHeight(table: SigmaTableSpec): number {
  return table.rows.reduce((sum, row) => sum + (row.height.mode === "fixed" ? row.height.value : row.height.min ?? 0), 0);
}
