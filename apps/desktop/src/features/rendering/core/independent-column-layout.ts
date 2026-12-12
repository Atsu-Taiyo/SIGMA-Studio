import type { ColumnRule } from "@/features/document";

/** Shared read-only geometry for React, ProseMirror and output column grids.
 * Column membership and normalized widths are projected from SigmaDoc by the caller.
 */
export function createIndependentColumnLayout(widths: readonly number[], gap: string) {
  const total = widths.reduce((sum, width) => sum + width, 0);
  let precedingWidth = 0;
  return {
    gridTemplateColumns: widths.map(width => `minmax(0, ${width}fr)`).join(" "),
    columnGap: gap,
    dividers: widths.slice(0, -1).map((width, index) => {
      precedingWidth += width;
      const fraction = precedingWidth / total;
      return {
        index,
        left: `calc(${fraction * 100}% + ${index + 0.5 - fraction * (widths.length - 1)} * ${gap})`,
      };
    }),
  };
}

/**
 * A column width that depends only on the container, so content measured in one column wraps the same in
 * another. With `fr` the browser hands the indivisible remainder to some columns, and equal columns end
 * up 1/64px apart: enough to move a word when a line fits exactly.
 */
export function createFixedColumnWidth(share: number, columnCount: number, gap: string): string {
  return `calc((100% - ${columnCount - 1} * ${gap}) * ${share})`;
}

export function createFixedColumnTracks(widths: readonly number[], gap: string): string {
  const total = widths.reduce((sum, width) => sum + width, 0);
  // Widths are integers out of 10000 with the rounding remainder in one column; those columns are still equal.
  const isEqual = Math.max(...widths) - Math.min(...widths) < total * 0.0005;
  return widths
    .map(width => createFixedColumnWidth(isEqual ? 1 / widths.length : width / total, widths.length, gap))
    .join(" ");
}

/** Read-only separator appearance shared by every output adapter. */
export function getColumnRulePresentation(rule?: ColumnRule) {
  return {
    style: rule?.style ?? "none",
    widthPx: rule?.style === "double" ? Math.max(3, rule.widthPx) : rule?.widthPx ?? 1,
    color: rule?.color ?? "#111111",
  };
}
