import type { Locator } from "@playwright/test";

/** 部分段組の、段ごとのブロックの id (左の段から)。段の所属は教材の `columnStartIds` が決める。 */
export async function readLocalColumns(section: Locator): Promise<string[][]> {
  return section.locator(".layout-section-independent-columns").first().evaluate((grid) => (
    Array.from(grid.querySelectorAll(":scope > .layout-section-independent-column"), (column) => (
      Array.from(column.querySelectorAll<HTMLElement>("[data-sigma-doc-id]"), (block) => block.dataset.sigmaDocId ?? "")
    ))
  ));
}
