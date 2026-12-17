import { createScaledProblems } from "../fixtures/perf-problem-document";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import type { InlineNode, SigmaDocument } from "@/features/document";
import { selectUiOptionInPage } from "../e2e/ui-select";
import { placeClipboardCaret } from "../e2e/clipboard-caret";
import { BUNDLED_FONT, PT_PER_MM, readPdf } from "../helpers/pdf-file";
import {
  A4_TITLE, ADDED_FONT_FAMILY, ADDED_FONT_ID, B4_TITLE, EDITING_TITLE, FONT_TITLE,
  a4MixedMaterial, b4TwoColumnMaterial, editingMaterial, fontMaterial,
} from "./pdf-output-regression.fixture";

/**
 * Saves sample materials to PDF through the real app, as a user does, and checks the file itself:
 * page count, paper size, that every font is embedded under the name the material asked for, that
 * the text can be read back, and that each page still looks like its baseline image.
 *
 * Baselines live next to this file (`pdf-output-regression.spec.ts-snapshots/*.png`), one per page
 * for every OS (`snapshotPathTemplate` in playwright.electron.config.ts). When a change is meant to
 * alter how a PDF looks, take the `-actual.png` images from the failed CI run's artifact, look at
 * them, and replace the baselines with them.
 */

const APP_ROOT = path.resolve(__dirname, "../..");
const KATEX_FONTS = path.join(path.dirname(createRequire(path.join(APP_ROOT, "package.json")).resolve("katex/package.json")), "dist/fonts");
/** The added font: a face nothing else in the app draws with, so finding it in the PDF proves it was used. */
const ADDED_FONT_FILE = path.join(KATEX_FONTS, "KaTeX_Typewriter-Regular.ttf");
/**
 * How far a page image may differ from its baseline. Pixels Playwright judges to be antialiased edges
 * never count. Repeated saves gave identical images, and this Mac, the macOS runner and the Windows
 * runner matched byte for byte, while the smallest breakage this should catch, one superscript digit changed in a
 * formula, differs in 19 pixels. So up to 10 differing pixels pass: room for a few edge pixels after a
 * runner update, and still half the smallest breakage.
 */
const IMAGE_TOLERANCE = { threshold: 0, maxDiffPixels: 10 };

function environment(profile: string): Record<string, string> {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  // Never reach a real sharing server or SIGMA AI from this check.
  env.SIGMA_COLLABORATION_URL = "";
  env.SIGMA_SUPABASE_URL = "";
  env.SIGMA_SUPABASE_ANON_KEY = "";
  if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
  return env;
}

/** Opens `material` the way a user opens a .sigma file from Finder or Explorer. */
async function openMaterial(material: SigmaDocument, readyBlockId: string, options: { addedFont?: boolean } = {}) {
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-pdf-regression-"));
  const sourceFile = path.join(profile, `${material.metadata.title}.sigma`);
  writeFileSync(sourceFile, JSON.stringify(material));
  mkdirSync(path.join(profile, "data/fonts"), { recursive: true });
  const settings: Record<string, unknown> = { uiLocale: "ja" };
  if (options.addedFont) {
    copyFileSync(ADDED_FONT_FILE, path.join(profile, "data/fonts/added.ttf"));
    settings.customFonts = [{ id: ADDED_FONT_ID, displayName: "Added", fileName: "added.ttf", cssFamily: ADDED_FONT_FAMILY, importedAt: new Date(0).toISOString() }];
  }
  writeFileSync(path.join(profile, "data/settings.json"), JSON.stringify(settings));
  // Screen scale 1 everywhere: a Retina screen and a CI runner otherwise round some line positions differently.
  const app = await electron.launch({
    args: [APP_ROOT, sourceFile, "--force-device-scale-factor=1", "--force-color-profile=srgb"], cwd: APP_ROOT, env: environment(profile),
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
  await page.evaluate(() => {
    localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
    localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
    localStorage.setItem("sigma-studio:inline-math-input-mode", "mathlive");
  });
  const firstBlock = page.locator(`.page-flow [data-sigma-doc-id="${readyBlockId}"]`).first();
  await expect(firstBlock).toBeAttached({ timeout: 60_000 });
  // The app keeps the file in its open queue until it has finished opening it. Reloading before that
  // opens it a second time (as "…-2"), so wait for the queue to empty.
  await expect.poll(() => page.evaluate(() => window.desktopAPI!.file!.getPendingOpenDocument!()), { timeout: 30_000 }).toBeNull();
  await page.reload();
  await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
  await expect(firstBlock).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  const close = async () => {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  return { app, page, profile, close };
}

/**
 * File > Export > PDF, then "PDF保存". The save dialog is replaced, and like the real Windows dialog
 * it hands the window its focus back when it closes (#549: that focus used to stop every export).
 */
async function savePdf(app: ElectronApplication, page: Page, output: string): Promise<number> {
  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  await page.getByRole("menuitem", { name: "エクスポート" }).hover();
  await page.getByRole("menuitem", { name: "PDFを書き出し" }).click();
  const preview = page.getByRole("dialog", { name: "PDFプレビュー" });
  await expect(preview.locator('.paged-surface[data-paged-surface-state="ready"]')).toBeVisible({ timeout: 60_000 });
  const previewPages = await preview.locator(".paged-surface-page").count();
  await app.evaluate(({ dialog, BrowserWindow }, filePath) => {
    dialog.showSaveDialog = (async (...args: unknown[]) => {
      const owner = args[0] instanceof BrowserWindow ? args[0] : BrowserWindow.getAllWindows()[0];
      await owner.webContents.executeJavaScript('window.dispatchEvent(new Event("blur")); window.dispatchEvent(new Event("focus")); 0');
      return { canceled: false, filePath };
    }) as typeof dialog.showSaveDialog;
  }, output);
  await preview.getByRole("button", { name: "PDF保存", exact: true }).click();
  // A stopped export shows its reason in an alert instead; report that reason rather than wait.
  const saved = page.getByRole("dialog", { name: "PDFを保存しました" });
  const stopped = page.getByRole("alert").filter({ hasText: /PDF/ });
  await expect(saved.or(stopped).first()).toBeVisible({ timeout: 60_000 });
  expect(await stopped.allTextContents(), "the export stopped").toEqual([]);
  await expect(saved).toBeVisible();
  return previewPages;
}

type Expectation = {
  material: () => SigmaDocument;
  name: string;
  title: string;
  /** A block the editor draws once the material is open. */
  readyBlockId: string;
  addedFont?: boolean;
  pages: number;
  paperMm: { width: number; height: number };
  /** Words that must be readable on each page. */
  text: string[][];
  /** Font names (without subset tag) that must appear among the embedded fonts. */
  fonts: RegExp[];
  /** Pages compared with their baseline image (1-based); they must use only bundled faces. */
  comparedPages: number[];
};

const MATERIALS: Expectation[] = [
  {
    material: a4MixedMaterial, name: "a4-mixed", title: A4_TITLE, readyBlockId: "a4_heading", pages: 2, paperMm: { width: 210, height: 297 },
    text: [["二次関数の確認テスト", "平方完成すると", "太字", "明朝体の本文", "ポイント", "軸の方程式を求める。", "答え"], ["次の関数の最小値を求めよ。", "最後のページはここで終わる。"]],
    fonts: [/^MPLUS1p-Regular$/, /^MPLUS1p-Bold$/, /^NotoSerifJP/, /^KaTeX_Main-Regular$/, /^KaTeX_Math-Italic$/],
    comparedPages: [1, 2],
  },
  {
    material: b4TwoColumnMaterial, name: "b4-two-column", title: B4_TITLE, readyBlockId: "b4_prompt_0", pages: 2, paperMm: { width: 364, height: 257 },
    text: [["第1問", "第3問", "第4問", "解の公式より"], ["第6問"]],
    fonts: [/^MPLUS1p-Regular$/, /^KaTeX_Main-Regular$/, /^KaTeX_Math-Italic$/],
    comparedPages: [1, 2],
  },
  {
    material: fontMaterial, name: "fonts", title: FONT_TITLE, readyBlockId: "font_default", addedFont: true, pages: 2, paperMm: { width: 182, height: 257 },
    text: [["標準", "太字の見本", "明朝", "TeX風", "①②③", "数式", "Added font sample 2026"], ["試験開始の鐘がなるまで"]],
    // The added font must be drawn with its own file (#528, #549/#550 stopped or broke this export).
    fonts: [/^MPLUS1p-Regular$/, /^MPLUS1p-Bold$/, /^NotoSerifJP/, /^KaTeX_Main-Regular$/, /^KaTeX_Size2-Regular$/, /^KaTeX_Typewriter-Regular$/],
    // Page 2 falls back to whatever font this OS has, so only its text is checked.
    comparedPages: [1],
  },
];

for (const expected of MATERIALS) {
  test(`${expected.name}: the saved PDF keeps its pages, paper, fonts, text and look`, async ({}, testInfo) => {
    test.setTimeout(240_000);
    test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Build Electron first");
    test.skip(!process.env.SIGMA_STUDIO_E2E_BASE_URL && !existsSync(path.join(APP_ROOT, "out/index.html")), "Build the renderer first");
    const output = testInfo.outputPath(`${expected.name}.pdf`);
    const session = await openMaterial(expected.material(), expected.readyBlockId, { addedFont: expected.addedFont });
    try {
      if (expected.addedFont) {
        await expect.poll(() => session.page.evaluate(() => Array.from(document.fonts).filter(face => face.family.includes("Sigma Custom Font")).map(face => face.status))).toEqual(["loaded"]);
      }
      const previewPages = await savePdf(session.app, session.page, output);
      expect(previewPages, "pages in the preview").toBe(expected.pages);
    } finally {
      await session.close();
    }

    const bytes = readFileSync(output);
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    const { pages, images } = await readPdf(bytes);
    expect(pages.length, "pages in the saved PDF").toBe(expected.pages);
    pages.forEach((page, index) => {
      expect.soft(page.widthPt, `page ${index + 1} width`).toBeCloseTo(expected.paperMm.width * PT_PER_MM, 0);
      expect.soft(page.heightPt, `page ${index + 1} height`).toBeCloseTo(expected.paperMm.height * PT_PER_MM, 0);
      for (const word of expected.text[index] ?? []) expect.soft(page.text, `page ${index + 1} text`).toContain(word);
    });

    writeFileSync(testInfo.outputPath("fonts.json"), JSON.stringify(pages.map(page => page.fonts), null, 2));
    const fonts = pages.flatMap(page => page.fonts);
    expect.soft(fonts.filter(font => !font.embedded), "fonts that are not embedded").toEqual([]);
    for (const pattern of expected.fonts) expect.soft(fonts.map(font => font.name), `a font named ${pattern}`).toContainEqual(expect.stringMatching(pattern));
    for (const number of expected.comparedPages) {
      const foreign = pages[number - 1].fonts.filter(font => font.type3 || !BUNDLED_FONT.test(font.name));
      expect.soft(foreign, `page ${number} uses only the faces the app bundles`).toEqual([]);
    }

    for (const number of expected.comparedPages) {
      expect.soft(images[number - 1], `page ${number} looks like its baseline`).toMatchSnapshot(`${expected.name}-page-${number}.png`, IMAGE_TOLERANCE);
    }
  });
}

/** Puts the caret at the start of a body block: a click near its left edge, then Home. */
async function caretAtStart(block: Locator): Promise<void> {
  await placeClipboardCaret(block.page(), block);
  await block.evaluate(element => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    walker.nextNode();
    getSelection()!.collapse(walker.currentNode, 0);
    document.dispatchEvent(new Event("selectionchange"));
  });
}

/**
 * Selects the `words` that end `after` characters before the caret, with ← and Shift+← as a user
 * would. Keys go through the editor itself, so its selection is the one the toolbar and copy use.
 */
async function selectBeforeCaret(page: Page, words: string, after: number): Promise<void> {
  for (let step = 0; step < after; step += 1) await page.keyboard.press("ArrowLeft");
  for (let step = 0; step < words.length; step += 1) await page.keyboard.press("Shift+ArrowLeft");
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe(words);
  await expect(page.locator(".selection-toolbar-button").first()).toBeVisible();
}

const plain = (children: InlineNode[] = []) => children.map(child => child.type === "text" ? child.text : child.type === "mathInline" ? `$${child.tex}$` : "").join("");

test("editing: typing, bold, a formula, copy and paste, a page break and undo reach the saved material and its PDF", async ({}, testInfo) => {
  test.setTimeout(240_000);
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Build Electron first");
  test.skip(!process.env.SIGMA_STUDIO_E2E_BASE_URL && !existsSync(path.join(APP_ROOT, "out/index.html")), "Build the renderer first");
  const output = testInfo.outputPath("editing.pdf");
  const session = await openMaterial(editingMaterial(), "edit_heading");
  const { app, page } = session;
  try {
    const block = (id: string) => page.locator(`.page-flow [data-sigma-doc-id="${id}"]`).first();
    const activeTab = page.locator('.workspace-tab[data-tab-id^="document:"]').filter({ has: page.getByRole("tab", { selected: true }) });
    await expect(activeTab.getByRole("tab")).toHaveAccessibleName(EDITING_TITLE);
    const fileId = (await activeTab.getAttribute("data-tab-id"))!.slice("document:".length);
    const saved = async () => {
      const document = await page.evaluate(id => window.desktopAPI!.storage.loadDocument(id), fileId);
      return Object.fromEntries((document?.content ?? []).map(node => [node.id, node]));
    };

    // Type, then make some of the typed words bold from the selection's toolbar.
    await placeClipboardCaret(page, block("edit_words"));
    await page.keyboard.type("太字にする言葉を含む。");
    await expect(block("edit_words")).toHaveText("この文は太字にする言葉を含む。");
    await selectBeforeCaret(page, "太字にする言葉", "を含む。".length);
    await page.getByRole("button", { name: "選択範囲を太字に", exact: true }).click();
    await expect(block("edit_words").locator("strong, b, [style*='font-weight']").filter({ hasText: "太字にする言葉" }).first()).toBeVisible();
    // Close the floating toolbar first: it covers the start of the next line, and a click there presses its buttons.
    await page.keyboard.press("ArrowRight");
    await expect(page.locator(".selection-toolbar-button").first()).toBeHidden();

    // A formula from the keyboard (Ctrl+M), then more text after it.
    await placeClipboardCaret(page, block("edit_formula"));
    await page.keyboard.press("Control+m");
    await page.keyboard.type("x^2+1");
    await page.keyboard.press("Enter");
    await expect(block("edit_formula").locator("math-field")).toHaveCount(0);
    await page.keyboard.type("である。");
    await expect(block("edit_formula")).toContainText("である。");

    // Copy plain words and paste them at the end of the same line.
    await app.evaluate(({ clipboard }) => clipboard.clear());
    await placeClipboardCaret(page, block("edit_copy"));
    await selectBeforeCaret(page, "コピー元", "の文。".length);
    await page.keyboard.press("ControlOrMeta+c");
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe("コピー元");
    await page.keyboard.press("ArrowRight");
    await expect(page.locator(".selection-toolbar-button").first()).toBeHidden();
    await placeClipboardCaret(page, block("edit_copy"));
    await page.keyboard.press("ControlOrMeta+v");
    await expect(block("edit_copy")).toHaveText("コピー元の文。コピー元");

    // Start the last line on a new page.
    await caretAtStart(block("edit_next"));
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
    await expect(page.getByText("改ページ", { exact: true }).first()).toBeVisible();
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(async () => (await saved()).edit_next?.pagination?.break).toBe(true);

    // Type something and take it back.
    await placeClipboardCaret(page, page.locator('.page-flow [data-sigma-doc-id="edit_next"]').last());
    await page.keyboard.type("消す言葉");
    await expect(page.locator('.page-flow [data-sigma-doc-id="edit_next"]').last()).toContainText("消す言葉");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(page.locator('.page-flow [data-sigma-doc-id="edit_next"]').last()).toHaveText("次のページの文。");

    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(async () => {
      const content = await saved();
      return {
        words: content.edit_words?.type === "paragraph" ? content.edit_words.children : [],
        formula: content.edit_formula?.type === "paragraph" ? plain(content.edit_formula.children) : "",
        copy: content.edit_copy?.type === "paragraph" ? plain(content.edit_copy.children) : "",
        next: content.edit_next?.type === "paragraph" ? plain(content.edit_next.children) : "",
        nextBreaks: content.edit_next?.pagination?.break,
      };
    }).toEqual({
      words: [
        { type: "text", text: "この文は" },
        { type: "text", text: "太字にする言葉", marks: ["bold"] },
        { type: "text", text: "を含む。" },
      ],
      formula: expect.stringMatching(/^式は\$x\^\{?2\}?\+1\$である。$/),
      copy: "コピー元の文。コピー元",
      next: "次のページの文。",
      nextBreaks: true,
    });

    // What was saved is what opens again.
    await page.reload();
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await expect(block("edit_words")).toHaveText("この文は太字にする言葉を含む。");
    await expect(block("edit_formula").locator(".inline-math-node")).toHaveCount(1);
    const previewPages = await savePdf(app, page, output);
    expect(previewPages, "pages in the preview").toBe(2);
  } finally {
    await session.close();
  }

  const { pages } = await readPdf(readFileSync(output));
  expect(pages.length, "pages in the saved PDF").toBe(2);
  for (const word of ["この文は太字にする言葉を含む。", "である。", "コピー元の文。コピー元"]) expect.soft(pages[0].text).toContain(word);
  expect.soft(pages[1].text).toContain("次のページの文。");
  expect.soft(pages.map(page => page.text).join("")).not.toContain("消す言葉");
  const fonts = pages.flatMap(page => page.fonts);
  writeFileSync(testInfo.outputPath("fonts.json"), JSON.stringify(pages.map(page => page.fonts), null, 2));
  expect.soft(fonts.filter(font => !font.embedded), "fonts that are not embedded").toEqual([]);
  // The bold words are drawn with the bundled bold face, and the formula with the math faces.
  for (const pattern of [/^MPLUS1p-Bold$/, /^KaTeX_Math-Italic$/, /^KaTeX_Main-Regular$/]) {
    expect.soft(fonts.map(font => font.name), `a font named ${pattern}`).toContainEqual(expect.stringMatching(pattern));
  }
});

// One distinct, full-width character per paragraph. Counting its visible
// occurrences on each baseline detects even a one-character wrap difference.
// None occur in the surrounding fixture or in the inserted text.
const lineCharacters = "アイウエオカキケコサシスセソタチツテナニヌネノハヒヘホマミムメモヤユヨリ";
type WrappedLine = { page: number; length: number };

async function readWrappedLines(canvas: Locator) {
  return canvas.evaluate((el, characters) => {
    const bounds = el.getBoundingClientRect();
    const zoom = Number(getComputedStyle(el).getPropertyValue("--editor-zoom")) || 1;
    const stride = Number(el.getAttribute("data-page-stride")) * zoom;
    const rows = new Map<string, Map<number, number>>();
    const range = document.createRange();
    for (const p of el.querySelectorAll<HTMLElement>('.ProseMirror[contenteditable=true] > p')) {
      const viewport = p.closest("[data-box-fragment-index]")?.getBoundingClientRect();
      const sourceHeight = parseFloat(p.style.getPropertyValue("--text-flow-box-fragment-visible-height"));
      const top = viewport?.top ?? -Infinity;
      const bottom = viewport?.bottom ?? (Number.isFinite(sourceHeight)
        ? p.getBoundingClientRect().top + sourceHeight * zoom : Infinity);
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent ?? "";
        for (let i = 0; i < text.length; i++) {
          const ch = text[i];
          if (!characters.includes(ch)) continue;
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const rect = range.getBoundingClientRect();
          const y = rect.top + rect.height / 2;
          if (y < top || y >= bottom || !rect.width) continue;
          const lines = rows.get(ch) ?? new Map<number, number>();
          lines.set(y, (lines.get(y) ?? 0) + 1);
          rows.set(ch, lines);
        }
      }
    }
    return [...rows].map(([ch, lines]) => [ch, [...lines].sort(([a], [b]) => a - b)
      .map(([y, length]) => ({ page: 1 + Math.floor((y - bounds.top) / stride), length }))] as const);
  }, lineCharacters);
}

for (const scenario of ["on open", "after typing at start", "from the end"]) {
  test(`problem window page boundaries match saved PDF ${scenario}`, async ({}, info) => {
    test.setTimeout(300_000);
    const doc = createScaledProblems(36);
    let serial = 0;
    const markers = new Map<string, string>();
    for (const node of doc.content) {
      const paragraphs = node.type === "problem" ? [...node.lead, ...node.prompt, ...node.hints, ...node.solution] : [node];
      for (const block of paragraphs) {
        if (block.type !== "paragraph") continue;
        const marker = `Q${String(++serial).padStart(4, "0")}X`;
        markers.set(block.id, marker);
        block.children.unshift({ type: "text", text: marker, fontFamily: "serif" });
      }
    }
    const expectedLengths = new Map<string, number>();
    for (const [index, problem] of doc.content.filter(block => block.type === "problem").entries()) {
      const paragraph = problem.prompt[1];
      if (paragraph.type !== "paragraph") throw new Error("Expected a prompt paragraph");
      const ch = lineCharacters[index];
      // A long paragraph forces real continuation surfaces on subsequent pages.
      const length = index === 18 ? 2800 : 140 + index;
      expectedLengths.set(ch, length);
      paragraph.children.splice(1, 1, { type: "text", text: ch.repeat(53), fontFamily: "serif" });
      paragraph.children.push({ type: "text", text: ch.repeat(length - 53), fontFamily: "serif" });
    }
    const observedLines = new Map<string, WrappedLine[]>();
    const session = await openMaterial(doc, "intro_0");
    const { app, page } = session;
    const output = info.outputPath("window.pdf");
    const observed = new Map<string, number>();
    let editorPages = 0;
    try {
      const canvas = page.locator(".editor-canvas .page-canvas").first();
      if (scenario === "from the end") {
        // Non-binary scale exposed accumulated rounding in released shell heights.
        await selectUiOptionInPage(page, "ズーム", "67");
        await expect.poll(() => canvas.evaluate(el =>
          Number(getComputedStyle(el).getPropertyValue("--editor-zoom")))).toBe(0.67);
      }
      if (scenario === "after typing at start") {
        const first = canvas.locator('.ProseMirror > [data-sigma-doc-id="intro_0"]').first();
        await placeClipboardCaret(page, first);
        await page.keyboard.insertText("先頭への追記です。".repeat(95));
        await expect(first).toContainText("先頭への追記です。");
      }
      // Start with a direct jump, then cover every intervening problem. Use
      // actual unit positions so a large edit at the top cannot skew the targets.
      const jumps = scenario === "from the end" ? [35, 18, 0] : [0, 18, 35];
      for (const i of [...jumps, ...Array.from({ length: 17 }, (_, i) => 2 * (i + 1))]) {
        if (!jumps.includes(i) && observed.has(markers.get(`perf_prob_${i}_prompt_0`)!)) continue;
        await expect(canvas).toHaveAttribute("data-body-loading", "true");
        const scroll = await canvas.evaluate((el, index) => {
          const scroller = el.closest(".editor-canvas")!;
          const rect = scroller.getBoundingClientRect();
          return [rect.left + rect.width / 2, rect.top + rect.height / 2,
            el.querySelector(`[data-problem-id="perf_problem_${index}"]`)!.getBoundingClientRect().top - rect.top - rect.height / 2];
        }, i);
        await page.mouse.move(scroll[0], scroll[1]);
        await page.mouse.wheel(0, scroll[2]);
        await expect(canvas.locator(`.ProseMirror[contenteditable=true] > [data-sigma-doc-id="perf_prob_${i}_prompt_0"]`).first()).toBeAttached({ timeout: 30_000 });
        const read = () => canvas.evaluate(el => {
          const bounds = el.getBoundingClientRect();
          const zoom = Number(getComputedStyle(el).getPropertyValue("--editor-zoom")) || 1;
          const stride = Number(el.getAttribute("data-page-stride")) * zoom;
          // The continuation layer clips away the first line. Read its marker only in the source flow.
          return Array.from(el.querySelectorAll<HTMLElement>('.page-flow .ProseMirror[contenteditable=true] > p[data-sigma-doc-id]'), p => {
            const range = document.createRange();
            range.selectNodeContents(p);
            const line = range.getClientRects()[0];
            return [p.dataset.sigmaDocId!, line ? 1 + Math.floor((line.top + line.height / 2 - bounds.top) / stride) : 0] as const;
          });
        });
        await expect.poll(async () => {
          const before = await read();
          await page.waitForTimeout(350);
          return JSON.stringify(before) === JSON.stringify(await read());
        }).toBe(true);
        for (const [ch, lines] of await readWrappedLines(canvas)) {
          if (observedLines.has(ch)) expect(lines, ch).toEqual(observedLines.get(ch));
          observedLines.set(ch, lines);
        }
        const count = Number(await canvas.getAttribute("data-page-count"));
        if (editorPages) expect(count).toBe(editorPages);
        editorPages = count;
        for (const [id, number] of await read()) {
          const marker = markers.get(id);
          if (marker) observed.set(marker, number);
        }
        expect(observed.has(markers.get(`perf_prob_${i}_prompt_0`)!)).toBe(true);
      }
      expect(editorPages).toBeGreaterThan(1);
      expect(await savePdf(app, page, output)).toBe(editorPages);
    } finally {
      await session.close();
    }
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const loading = getDocument({ data: Uint8Array.from(readFileSync(output)), verbosity: 0 });
    try {
      const pdf = await loading.promise;
      expect(pdf.numPages).toBe(editorPages);
      const printed = new Map<string, number>();
      const printedLines = new Map<string, WrappedLine[]>();
      writeFileSync(info.outputPath("lines.json"), JSON.stringify(Object.fromEntries(observedLines)));
      for (let n = 1; n <= pdf.numPages; n++) {
        const content = await (await pdf.getPage(n)).getTextContent();
        const rows = new Map<string, Map<number, number>>();
        for (const item of content.items) {
          if (!("str" in item)) continue;
          for (const ch of item.str) {
            if (!expectedLengths.has(ch)) continue;
            const lines = rows.get(ch) ?? new Map<number, number>();
            const baseline = item.transform[5];
            lines.set(baseline, (lines.get(baseline) ?? 0) + 1);
            rows.set(ch, lines);
          }
        }
        for (const [ch, lines] of rows) {
          const prior = printedLines.get(ch) ?? [];
          for (const [, length] of [...lines].sort(([a], [b]) => b - a)) prior.push({ page: n, length });
          printedLines.set(ch, prior);
        }
        const text = content.items.map(item => "str" in item ? item.str : "").join("").replace(/\s/g, "");
        for (const marker of text.match(/Q\d{4}X/g) ?? []) printed.set(marker, n);
      }
      writeFileSync(info.outputPath("pdf-lines.json"), JSON.stringify(Object.fromEntries(printedLines)));
      for (const [ch, length] of expectedLengths) {
        const lines = observedLines.get(ch)!;
        expect(lines.reduce((n, row) => n + row.length, 0), ch).toBe(length);
        expect(lines.length, ch).toBeGreaterThan(1);
        expect(printedLines.get(ch), ch).toEqual(lines);
      }
      expect(new Set(observedLines.get(lineCharacters[18])!.map(row => row.page)).size).toBeGreaterThan(1);
      expect([...markers.values()].filter(marker => !observed.has(marker))).toEqual([]);
      const differences = [...observed].filter(([id, n]) => printed.get(id) !== n);
      expect(differences.map(([id, editor]) => ({ id, editor, pdf: printed.get(id) }))).toEqual([]);
    } finally {
      await loading.destroy();
    }
  });
}
