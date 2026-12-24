import type { Locator, Page } from "@playwright/test";

/**
 * Waits until the paged surface stops rebuilding its page windows.
 *
 * `data-paged-surface-state="ready"` only says a cut has happened. A decorating or
 * anchor-resolution pass that lands afterwards makes the surface re-cut, replacing the
 * elements a query just resolved — with the same page count and page size, so nothing
 * coarser notices. The cut revision is the signal that the windows match the settled
 * canvas.
 *
 * Revision `"0"` is the pre-cut initial value, not a cut: it is stable from the moment the
 * surface mounts, so accepting it would let this return after ~600ms with zero page windows
 * built. Only a revision the first `cut()` produced counts.
 */
export async function waitForPagedSurfaceSettled(page: Page): Promise<void> {
  let previous = "";
  let stable = 0;
  for (let attempt = 0; attempt < 60 && stable < 4; attempt += 1) {
    const revision = await page.locator(".paged-surface")
      .getAttribute("data-paged-surface-revision") ?? "";
    if (revision && revision !== "0" && revision === previous) {
      stable += 1;
    } else {
      stable = 0;
      previous = revision;
    }
    await page.waitForTimeout(120);
  }
}

export type OutputFormatName = "PDF" | "TeX" | "印刷" | "sigmaファイル" | "テキストでコピー";

/** File > 出力する…, with the format chosen: the dialog opens on the one used last. Returns the dialog. */
export async function openOutput(page: Page, format: OutputFormatName): Promise<Locator> {
  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  await page.getByRole("menuitem", { name: "出力する…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "出力する", exact: true });
  await dialog.getByRole("radio", { name: format, exact: true }).click();
  return dialog;
}

/**
 * Shows the papers at their own size. One wider than the dialog's pane is shown smaller, which scales every rect and
 * picture a test takes of it; what is printed and saved never is. B4 and a landscape sheet are wider in most windows,
 * and A4 is in a small one: the CI's Windows and macOS have small screens.
 */
export async function showPaperAtFullSize(page: Page): Promise<void> {
  await page.addStyleTag({ content: ".preview-scroll .paged-surface-pages { margin-bottom: 0 !important; transform: none !important; }" });
}

/** The dialog's one button. A finished PDF, TeX, sigma file or copy closes the dialog; an error keeps it open. */
export async function pressOutput(dialog: Locator): Promise<void> {
  await dialog.getByRole("button", { name: "出力する", exact: true }).click();
}

/** File > 取り込む…, with one of its rows chosen: PDF, PowerPoint, TeX, 画像, sigmaファイル, テキスト, or an extension's. Returns the dialog. */
export async function openImport(page: Page, kind: string): Promise<Locator> {
  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  await page.getByRole("menuitem", { name: "取り込む…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "取り込む", exact: true });
  await dialog.getByRole("radio", { name: kind, exact: true }).click();
  return dialog;
}

/** Holds the file the stand-in picker answers, then puts it in: choosing alone imports nothing. */
export async function pressImport(dialog: Locator): Promise<void> {
  await dialog.getByRole("button", { name: "ファイルを選ぶ", exact: true }).click();
  await dialog.getByRole("button", { name: "取り込む", exact: true }).click();
}
