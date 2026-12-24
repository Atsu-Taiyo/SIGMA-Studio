import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { _electron as electron, expect, test, type Page } from "@playwright/test";
import { createBlankDocument } from "@/lib/blank-document";
import { DEFAULT_SERIF_BODY_FONT_FAMILY, TEX_BODY_FONT_FAMILY, type SigmaBlock } from "@/features/document";
import { openMaterial } from "./open-material";

const APP_ROOT = path.resolve(__dirname, "../..");
const body = (page: Page) => page.locator(".page-flow .ProseMirror").first();
const fontButton = (page: Page) => page.locator('button[aria-label^="フォント:"]').first();

const loadDocument = (page: Page, fileId: string) =>
  page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), fileId);

/** 設定画面で「既定のフォント」を選び、画面を閉じる。 */
async function chooseDefaultFont(page: Page, name: string, screenshot?: string) {
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("menuitem", { name: "アプリ設定" }).click();
  const dialog = page.getByRole("dialog", { name: "設定", exact: true });
  await dialog.getByTestId("desktop-settings-default-font-select").click();
  await page.getByRole("option", { name, exact: true }).first().click();
  await expect(dialog.getByTestId("desktop-settings-default-font-select")).toContainText(name);
  if (screenshot) await page.screenshot({ path: screenshot });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
}

async function chooseToolbarFont(page: Page, name: string) {
  await fontButton(page).click();
  await page.getByRole("menu", { name: "フォント", exact: true }).getByRole("menuitemradio", { name, exact: true }).first().click();
}

/**
 * 新しい教材を開き、本文に触れる前のツールバーの書体を確かめてから本文をクリックする。
 * 触れる前も、書き始める書体を出す (M PLUS 1p のまま残さない)。
 */
async function createBlank(page: Page, title: string, startingFont: string) {
  const document = createBlankDocument(title);
  const result = await page.evaluate((document) => window.desktopAPI!.storage.createFileFromDocument({ document }), document);
  await openMaterial(page, result.file.fileId);
  await expect(body(page)).toBeVisible();
  await expect(fontButton(page)).toHaveAttribute("aria-label", `フォント: ${startingFont}`);
  await body(page).click();
  await expect(fontButton(page)).toHaveAttribute("aria-label", `フォント: ${startingFont}`);
  return result.file.fileId;
}

test("the default font from settings is used until another font is chosen, in every new document", async ({}, testInfo) => {
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")) || !existsSync(path.join(APP_ROOT, "out/index.html")), "Run electron:prepare first");
  test.setTimeout(240_000);
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-default-font-"));
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  delete env.ELECTRON_RUN_AS_NODE;
  const launch = () => electron.launch({ args: [APP_ROOT, `--user-data-dir=${profile}`], cwd: APP_ROOT, env });
  let app = await launch();
  try {
    let page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.desktopAPI));
    await expect(body(page)).toBeVisible();
    await page.evaluate(async () => {
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true, ribbonCollapsed: false }));
    });

    // 設定を触っていなければ TeX の書体。
    const tex = await createBlank(page, "TeX", "TeX");
    await page.keyboard.insertText("次の関数 f(x) = 2x + 13 の最大値を求めよ。The quick brown fox “引用” …… 12345");
    await expect.poll(() => loadDocument(page, tex)).toMatchObject({ content: [{ children: [{ fontFamily: TEX_BODY_FONT_FAMILY }] }] });
    expect(await page.evaluate(async () => { await document.fonts.ready; return document.fonts.check('16px KaTeX_Main'); })).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("default-font-tex.png") });

    // 空の行にカーソルがあるまま既定を2回変えても、最後に決めた書体で書き始める。
    const first = await createBlank(page, "既定のフォント", "TeX");
    // メニューには、そのマシンに入っている書体だけが並ぶ。この項目は、どの OS でも並ぶ。
    await chooseDefaultFont(page, "SF Mono / Menlo");
    await body(page).click();
    await expect(fontButton(page)).toHaveAttribute("aria-label", "フォント: SF Mono / Menlo");
    await chooseDefaultFont(page, "Noto Serif JP", testInfo.outputPath("default-font-setting.png"));
    await body(page).click();
    await expect(fontButton(page)).toHaveAttribute("aria-label", "フォント: Noto Serif JP");
    await page.keyboard.insertText("既定の明朝");
    await expect.poll(() => loadDocument(page, first)).toMatchObject({
      content: [{ children: [{ text: "既定の明朝", fontFamily: DEFAULT_SERIF_BODY_FONT_FAMILY }] }],
    });

    // ツールバーで選んだ書体は、その教材で続く。標準の M PLUS 1p も選べる。
    await page.keyboard.press("Enter");
    await chooseToolbarFont(page, "M PLUS 1p");
    await page.keyboard.insertText("選んだ書体");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("続きの行");
    await expect.poll(async () => (await loadDocument(page, first))?.content.length).toBe(3);
    const written = (await loadDocument(page, first))!.content as Array<{ children: Array<{ fontFamily?: string }> }>;
    expect(written.map((block) => block.children[0]?.fontFamily)).toEqual([DEFAULT_SERIF_BODY_FONT_FAMILY, undefined, undefined]);

    // 同じウィンドウで作った新しい教材と、再起動後の教材は、既定の書体に戻る。
    await page.getByRole("button", { name: "新規教材", exact: true }).click();
    const created = page.getByRole("dialog");
    await expect(created).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(created).toBeHidden();
    await expect(body(page)).not.toContainText("既定の明朝");
    await expect(fontButton(page)).toHaveAttribute("aria-label", "フォント: Noto Serif JP");
    await body(page).click();
    await expect(fontButton(page)).toHaveAttribute("aria-label", "フォント: Noto Serif JP");

    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await expect(body(page)).toBeVisible();
    const restarted = await createBlank(page, "再起動後", "Noto Serif JP");
    await page.keyboard.insertText("再起動後も明朝");
    await expect.poll(() => loadDocument(page, restarted)).toMatchObject({
      content: [{ children: [{ text: "再起動後も明朝", fontFamily: DEFAULT_SERIF_BODY_FONT_FAMILY }] }],
    });

    // 見出しにも付く。本文がある教材では、その教材の書体 (指定なし) を続け、空行に触れただけでは書き換えない。
    const open = async (title: string, content: SigmaBlock[]) => {
      const document = { ...createBlankDocument(title), content };
      const fileId = (await page.evaluate((document) => window.desktopAPI!.storage.createFileFromDocument({ document }), document)).file.fileId;
      await openMaterial(page, fileId);
      await expect(body(page)).toBeVisible();
      return fileId;
    };
    const headed = await open("見出し", [{ type: "heading", id: "h", level: 1, children: [] }]);
    await page.locator('.page-flow .ProseMirror [data-sigma-doc-id="h"]').click();
    await page.keyboard.insertText("見出しも明朝");
    await expect.poll(() => loadDocument(page, headed)).toMatchObject({
      content: [{ children: [{ text: "見出しも明朝", fontFamily: DEFAULT_SERIF_BODY_FONT_FAMILY }] }],
    });
    const existing = await open("既存の教材", [
      { type: "paragraph", id: "old", children: [{ type: "text", text: "前の本文" }] },
      { type: "paragraph", id: "blank", children: [] },
      { type: "paragraph", id: "next", children: [] },
    ]);
    await expect(fontButton(page)).toHaveAttribute("aria-label", "フォント: M PLUS 1p");
    await page.locator('.page-flow .ProseMirror [data-sigma-doc-id="blank"]').click();
    await page.locator('.page-flow .ProseMirror [data-sigma-doc-id="next"]').click();
    await page.keyboard.insertText("続き");
    await expect.poll(async () => (await loadDocument(page, existing))?.content).toEqual([
      { type: "paragraph", id: "old", children: [{ type: "text", text: "前の本文" }] },
      { type: "paragraph", id: "blank", children: [] },
      { type: "paragraph", id: "next", children: [{ type: "text", text: "続き" }] },
    ]);

    // 既定を外すと、最後に選んだ書体 (M PLUS 1p) の引き継ぎに戻る。
    await chooseDefaultFont(page, "最後に選んだフォント");
    await createBlank(page, "既定なし", "M PLUS 1p");
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test("the TeX font can be chosen for existing text and is embedded in the exported PDF", async ({}, testInfo) => {
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")) || !existsSync(path.join(APP_ROOT, "out/index.html")), "Run electron:prepare first");
  test.setTimeout(180_000);
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-tex-font-"));
  const output = testInfo.outputPath("tex-font.pdf");
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ args: [APP_ROOT, `--user-data-dir=${profile}`], cwd: APP_ROOT, env });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.desktopAPI));
    await expect(body(page)).toBeVisible();
    const text = "関数 f(x) = 2x + 13 の最大値 Maximum value";
    const document = { ...createBlankDocument("TeXを選ぶ"), content: [{ type: "paragraph", id: "old", children: [{ type: "text", text }] }] };
    const fileId = await page.evaluate(async (document) => {
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true, ribbonCollapsed: false }));
      return (await window.desktopAPI!.storage.createFileFromDocument({ document: document as never })).file.fileId;
    }, document);
    await openMaterial(page, fileId);
    await page.locator('.page-flow .ProseMirror [data-sigma-doc-id="old"]').click();
    await expect(fontButton(page)).toHaveAttribute("aria-label", "フォント: M PLUS 1p");
    await page.keyboard.press("ControlOrMeta+a");
    await chooseToolbarFont(page, "TeX");
    await expect.poll(async () => (await loadDocument(page, fileId))?.content).toEqual([
      { type: "paragraph", id: "old", children: [{ type: "text", text, fontFamily: TEX_BODY_FONT_FAMILY }] },
    ]);

    await page.getByRole("button", { name: "ファイル", exact: true }).click();
    await page.getByRole("menuitem", { name: "書き出す" }).hover();
    await page.getByRole("menuitem", { name: "PDFを書き出す" }).click();
    const preview = page.getByRole("dialog", { name: "PDFプレビュー" });
    await expect(preview.locator('.paged-surface[data-paged-surface-state="ready"]')).toBeVisible();
    await app.evaluate(({ dialog }, output) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: output });
    }, output);
    await preview.getByRole("button", { name: "PDF保存", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "PDFを保存しました" })).toBeVisible({ timeout: 60_000 });

    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const loading = getDocument({ data: Uint8Array.from(readFileSync(output)), fontExtraProperties: true, verbosity: 0 });
    try {
      const pdfPage = await (await loading.promise).getPage(1);
      const viewport = pdfPage.getViewport({ scale: 2 });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      await pdfPage.render({ canvas: null, canvasContext: canvas.getContext("2d") as unknown as CanvasRenderingContext2D, viewport }).promise;
      await testInfo.attach("rendered-pdf", { body: canvas.toBuffer("image/png"), contentType: "image/png" });
      const items = (await pdfPage.getTextContent()).items.filter((item) => "str" in item);
      const latin = items.find((item) => item.str.includes("Maximum"));
      expect(latin).toBeDefined();
      expect((pdfPage.commonObjs.get(latin!.fontName) as { name: string }).name).toContain("KaTeX_Main");
    } finally {
      await loading.destroy();
    }
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
