import { expect, test, type Page } from "@playwright/test";
import sampleDocument from "../../examples/editor-react19/src/sample-document.json";

/**
 * 埋め込みの「出力する」は「印刷」を選んだ状態で開き、押すとダイアログを開いたまま `window.print()` を呼んで、
 * 利用者のブラウザがページを印刷する。紙面はホストのページの中に流れるので、ダイアログの置き場所がずれると本文の前に
 * 白紙が出たり、ホストの要素との並びが変わったりする。ここではダイアログから印刷し、Chromium で作った PDF のページを
 * 数えて中身を読む。
 */

const storageKey = "sigma-sdk-answer-share-document-v2";
const BODY = "埋め込みの印刷で本文が一枚目に載ることを確かめる段落。";
const HOST_HEADER = "ホストの見出し";
const HOST_FOOTER = "ホストのフッター";

type PrintProbeWindow = Window & { __printCalls?: number };

function oneParagraphDocument() {
  const document = structuredClone(sampleDocument) as typeof sampleDocument & { content: unknown[] };
  document.content = [{ id: "p_print_body", type: "paragraph", children: [{ type: "text", text: BODY }] }];
  return document;
}

async function openEditor(page: Page) {
  await page.addInitScript(([key, value]) => {
    localStorage.setItem(key, value);
    // 印刷のダイアログは開かず、呼ばれた回数だけ数える。紙面は page.pdf() で作る。
    const probe = window as PrintProbeWindow;
    probe.__printCalls = 0;
    window.print = () => { probe.__printCalls = (probe.__printCalls ?? 0) + 1; };
  }, [storageKey, JSON.stringify(oneParagraphDocument())] as const);
  await page.goto("/#/editor/calculus-proof");
  await expect(page.locator('[data-sigma-doc-id="p_print_body"]').first()).toBeVisible({ timeout: 30_000 });
}

/** 「出力する」で「印刷」を選んで押し、そのときの紙面を PDF にして各ページの文字を返す。 */
async function printFromDialog(page: Page) {
  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  await page.getByRole("menuitem", { name: "出力する…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "出力する", exact: true });
  await expect(dialog.getByRole("radio", { name: "印刷", exact: true })).toBeChecked();
  await expect(dialog.locator('.paged-surface[data-paged-surface-state="ready"]')).toBeVisible({ timeout: 30_000 });
  await dialog.getByRole("button", { name: "出力する", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as PrintProbeWindow).__printCalls)).toBe(1);
  await expect(dialog).toBeVisible();

  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loadingTask = getDocument({ data: new Uint8Array(pdf), verbosity: 0 });
  const pdfDocument = await loadingTask.promise;
  const pages: { text: string; width: number; height: number }[] = [];
  for (let index = 1; index <= pdfDocument.numPages; index += 1) {
    const pdfPage = await pdfDocument.getPage(index);
    const content = await pdfPage.getTextContent();
    const [, , width, height] = pdfPage.view.map(Math.round);
    // 見出しの「見」は康熙部首の字 (U+2F92) で取り出されることがあるので、比べる前に NFKC で揃える。
    const text = content.items.map(item => ("str" in item ? item.str : "")).join("").normalize("NFKC");
    pages.push({ text, width, height });
  }
  await loadingTask.destroy();
  return pages;
}

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`出力する in the embedded editor prints the body on one A4 page without a blank page first (${reducedMotion})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    await openEditor(page);

    const pages = await printFromDialog(page);

    expect(pages).toHaveLength(1);
    expect(pages[0].text).toContain(BODY);
    expect(pages[0]).toMatchObject({ width: 595, height: 842 });
  });
}

test("出力する keeps the paper in the host page's order between the host's own header and footer", async ({ page }) => {
  await openEditor(page);
  // ホストのページの構造は利用者のアプリごとに違う。アプリの前後にホスト自身の要素を置いても、紙面はアプリの位置に出る。
  await page.evaluate(([headerText, footerText]) => {
    const root = document.getElementById("root")!;
    const header = document.createElement("header");
    header.textContent = headerText;
    header.style.cssText = "height: 120px; font-size: 24px;";
    const footer = document.createElement("footer");
    footer.textContent = footerText;
    footer.style.cssText = "height: 120px; font-size: 24px;";
    root.before(header);
    root.after(footer);
  }, [HOST_HEADER, HOST_FOOTER] as const);

  const pages = await printFromDialog(page);

  for (const pdfPage of pages) expect(pdfPage.text.trim()).not.toBe("");
  const pageOf = (text: string) => pages.findIndex(pdfPage => pdfPage.text.includes(text));
  expect(pages.filter(pdfPage => pdfPage.text.includes(BODY))).toHaveLength(1);
  expect(pageOf(HOST_HEADER)).toBeGreaterThanOrEqual(0);
  expect(pageOf(HOST_HEADER)).toBeLessThan(pageOf(BODY));
  expect(pageOf(BODY)).toBeLessThan(pageOf(HOST_FOOTER));
});
