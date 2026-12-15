import { expect, test, type Page } from "@playwright/test";
import sampleDocument from "../../examples/editor-react19/src/sample-document.json";

/**
 * 埋め込みの「PDF保存」は印刷プレビューを開いたまま `window.print()` を呼び、利用者のブラウザがページを印刷する。
 * 紙面はホストのページの中に流れるので、プレビューの置き場所がずれると本文の前に白紙が出たり、ホストの要素との
 * 並びが変わったりする。ここではプレビューから印刷し、Chromium で作った PDF のページを数えて中身を読む。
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

/** プレビューを開いて「PDF保存」を押し、そのときの紙面を PDF にして各ページの文字を返す。 */
async function printFromPreview(page: Page) {
  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  await page.getByRole("menuitem", { name: "エクスポート", exact: true }).hover();
  await page.getByRole("menuitem", { name: "PDFを書き出し", exact: true }).click();
  const preview = page.locator(".preview-drawer");
  await expect(preview.locator('.paged-surface[data-paged-surface-state="ready"]')).toBeVisible({ timeout: 30_000 });
  await preview.getByRole("button", { name: "PDF保存", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as PrintProbeWindow).__printCalls)).toBe(1);
  await expect(preview).toBeVisible();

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
  test(`PDF保存 in the embedded editor prints the body on one A4 page without a blank page first (${reducedMotion})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    await openEditor(page);

    const pages = await printFromPreview(page);

    expect(pages).toHaveLength(1);
    expect(pages[0].text).toContain(BODY);
    expect(pages[0]).toMatchObject({ width: 595, height: 842 });
  });
}

test("PDF保存 keeps the paper in the host page's order between the host's own header and footer", async ({ page }) => {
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

  const pages = await printFromPreview(page);

  for (const pdfPage of pages) expect(pdfPage.text.trim()).not.toBe("");
  const pageOf = (text: string) => pages.findIndex(pdfPage => pdfPage.text.includes(text));
  expect(pages.filter(pdfPage => pdfPage.text.includes(BODY))).toHaveLength(1);
  expect(pageOf(HOST_HEADER)).toBeGreaterThanOrEqual(0);
  expect(pageOf(HOST_HEADER)).toBeLessThan(pageOf(BODY));
  expect(pageOf(BODY)).toBeLessThan(pageOf(HOST_FOOTER));
});
