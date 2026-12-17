import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { _electron as electron, expect, test, type ElectronApplication, type Page, type TestInfo } from "@playwright/test";
import JSZip from "jszip";
import { sampleDocument } from "@/lib/sample-document";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";
import { ensurePageLayout, type Graph3DSpec, type OverlayShape, type SigmaDocument } from "@/features/document";
import { getGraph3DPreviewSourceHash } from "@/features/drawing/graph3d-preview";
import { createGraph3DSpecPreset } from "@/features/drawing/graph3d-presets";
import { grabShapeFromBody } from "../e2e/body-overlay-entry";
import { waitForPagedSurfaceSettled } from "../e2e/paged-surface";
import { readPdf, readPdfStrings } from "../helpers/pdf-file";
import { openMaterial } from "./open-material";
import { openForParity } from "./pdf-parity-session";

const APP_ROOT = path.resolve(__dirname, "../..");
const devUrl = process.env.SIGMA_STUDIO_E2E_BASE_URL;

function paragraph(id: string, text: string) {
  return { type: "paragraph" as const, id, children: [{ type: "text" as const, text }] };
}

function block(id: string, blockId: string, label?: string): OverlayShape {
  return {
    id,
    type: "geo",
    x: 80,
    y: 200,
    rotation: 0,
    anchor: { type: "block", blockId, dy: 6 },
    props: { w: 60, h: 36, geo: "rectangle", fill: "solid", color: "#1133cc", labelColor: "#111111", dash: "solid", size: "m", label },
  };
}

function sourceDocument(solutionFigureLabel?: string): SigmaDocument {
  const source = ensurePageLayout({
    ...sampleDocument,
    version: "2.0",
    docId: "electron_problem_display",
    metadata: { title: "表示の絞り込み 実機検証" },
    content: [
      paragraph("body_intro", "本文GOLF"),
      {
        type: "problem", id: "q1", tags: [],
        lead: [paragraph("q1_lead", "導入ALPHA")],
        prompt: [paragraph("q1_prompt", "問題文BRAVO")],
        hints: [paragraph("q1_hint", "コメントCHARLIE")],
        solution: [paragraph("q1_solution", "解答DELTA")],
      },
      {
        type: "problem", id: "q2", tags: [],
        lead: [],
        prompt: [paragraph("q2_prompt", "問題文ECHO")],
        hints: [],
        solution: [paragraph("q2_solution", "解答FOXTROT")],
      },
      {
        // 箱の中の問題は箱の編集面が 4 つの領域を持ち、隠した領域をそこで畳む。
        type: "boxBlock", id: "box", styleId: "cornerbox",
        blocks: [{
          type: "problem", id: "boxed", tags: [],
          lead: [],
          prompt: [paragraph("boxed_prompt", "箱の問題文HOTEL")],
          hints: [],
          solution: [paragraph("boxed_solution", "箱の解答INDIA")],
        }],
      },
    ],
  });
  source.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [
    block("shape_in_prompt", "q1_prompt"),
    block("shape_in_solution", "q1_solution", solutionFigureLabel),
  ] } };
  return source;
}

async function prepare(page: Page) {
  await page.waitForFunction(() => Boolean(window.desktopAPI));
  await expect(page.locator(".startup-splash")).toBeHidden();
  await page.evaluate(async () => {
    localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
    await window.desktopAPI!.settings!.setUiLocale!("ja");
  });
  await page.reload();
  await expect(page.locator(".page-flow .ProseMirror").first()).toBeVisible();
  await expect(page.locator(".startup-splash")).toBeHidden();
}

/** 設定 > 表示 を開く。表示サブメニューの中身は hover で出る。 */
async function openDisplayMenu(page: Page) {
  const settings = page.locator(".editor-menubar").getByRole("button", { name: "設定", exact: true });
  if ((await settings.getAttribute("aria-expanded")) !== "true") await settings.click();
  const trigger = page.getByRole("menuitem", { name: "表示", exact: true });
  await trigger.hover();
  return {
    problem: page.getByRole("menuitemcheckbox", { name: "問題", exact: true }),
    solution: page.getByRole("menuitemcheckbox", { name: "解答", exact: true }),
    hints: page.getByRole("menuitemcheckbox", { name: "コメント", exact: true }),
  };
}

async function closeMenu(page: Page) {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "設定" })).toHaveCount(0);
}

const editorBlock = (page: Page, id: string) => page.locator(`.text-flow-editor [data-sigma-doc-id="${id}"]`).first();
const shape = (page: Page, id: string) => page.locator(`.page-mode [data-overlay-shape-id="${id}"]`).first();
const chip = (page: Page) => page.locator("[data-problem-display-chip] [role=status]");

/** 紙面の段落の末尾に打鍵する (macOS の合成キーで行末へ動かすのは当てにならないので、選択を直接置く)。 */
async function typeAtParagraphEnd(page: Page, blockId: string, value: string) {
  await page.evaluate((targetBlockId) => {
    const target = Array.from(document.querySelectorAll<HTMLElement>(`.text-flow-editor [data-sigma-doc-id="${targetBlockId}"]`))
      .find((element) => element.getClientRects().length > 0);
    const walker = target ? document.createTreeWalker(target, NodeFilter.SHOW_TEXT) : null;
    let last: Text | null = null;
    for (let node = walker?.nextNode(); node; node = walker?.nextNode()) last = node as Text;
    if (!target || !last) throw new Error(`caret target not found: ${targetBlockId}`);
    target.scrollIntoView({ block: "center" });
    target.closest<HTMLElement>('[contenteditable="true"]')?.focus({ preventScroll: true });
    const range = document.createRange();
    range.setStart(last, last.data.length);
    range.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  }, blockId);
  await page.keyboard.insertText(value);
}

type SavedProblem = Extract<SigmaDocument["content"][number], { type: "problem" }>;

/** 検証用の空の profile で 2 つ目の Electron を起動する (ユーザーのセッションには触れない)。 */
async function launchApp(prefix: string) {
  const userData = mkdtempSync(path.join(tmpdir(), prefix));
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  env.SIGMA_STUDIO_USER_DATA_DIR = userData;
  delete env.ELECTRON_RUN_AS_NODE;
  if (devUrl) env.SIGMA_STUDIO_DEV_SERVER_URL = devUrl;
  const app = await electron.launch({ args: [APP_ROOT, `--user-data-dir=${userData}`], cwd: APP_ROOT, env });
  return {
    app,
    async close() {
      await app.close().catch(() => undefined);
      rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

function skipWithoutApp() {
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Run pnpm run electron:build first");
  test.skip(!devUrl && !existsSync(path.join(APP_ROOT, "out/index.html")), "Start a private dev server or build the renderer");
}

function textOf(document: SigmaDocument | null | undefined, problemId: string, area: "lead" | "prompt" | "hints" | "solution"): string {
  const problem = document?.content.find((item): item is SavedProblem => item.type === "problem" && item.id === problemId);
  return JSON.stringify(problem?.[area] ?? null);
}

/** ページ画像の中の真っ赤な点の数。 */
async function countRed(png: Buffer): Promise<number> {
  const image = await loadImage(png);
  const context = createCanvas(image.width, image.height).getContext("2d");
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, image.width, image.height);
  let count = 0;
  for (let index = 0; index < data.length; index += 4) {
    if (data[index]! > 240 && data[index + 1]! < 16 && data[index + 2]! < 16) count += 1;
  }
  return count;
}

/**
 * 問題の中に `\\phantom` で隠して置いた値。紙面に見えない値は、書き出した PDF から文字としても取り出せない。
 * MathLive が描けない命令が1つでもあると式全体が KaTeX で描かれるので、両方の形を置く。
 * 段落は2行に収める。Windows の CI は画面が低く、紙面の下の方の文字は .tex ではなく図版に入る。
 */
const PHANTOM_VALUE = "7319042";
const PHANTOM_PREAMBLE = String.raw`\newcommand{\reviewphantom}{7319042}`;
const PHANTOM_FORMULAS = [
  String.raw`x=\phantom{\reviewphantom}`,
  String.raw`x=\hphantom{\reviewphantom}\vphantom{\reviewphantom}`,
  String.raw`1,2,\dots,\phantom{\reviewphantom}`,
  String.raw`\fbox{x}=\hphantom{\reviewphantom}\vphantom{\reviewphantom}`,
  String.raw`x=\textcolor{transparent}{\reviewphantom}`,
  String.raw`\fbox{x}=\textcolor{transparent}{\reviewphantom}`,
  String.raw`\fbox{\textcolor{transparent}{1}\phantom{\reviewphantom}}+\fbox{\textcolor{transparent}{2}\textcolor{Transparent}{3}}`,
  String.raw`{\rm P}=\phantom{\frac{\reviewphantom}{\sqrt{\reviewphantom}}}`,
  String.raw`\pmb{a}=\boxed{\phantom{\textcolor{red}{\reviewphantom}}}`,
  String.raw`\verb|x|=\phantom{\begin{pmatrix}1\\\reviewphantom\end{pmatrix}}`,
];

const inlineMath = (id: string, tex: string) => ({ type: "mathInline" as const, id, display: "inline" as const, tex });

function addPhantoms(source: SigmaDocument): void {
  source.metadata.texPreamble = PHANTOM_PREAMBLE;
  const hidden = String.raw`\fbox{x}=\phantom{\reviewphantom}`;
  source.content.unshift({ type: "heading", id: "phantom_heading", level: 2, children: [{ type: "text", text: "見出しKILO " }, inlineMath("phantom_heading_math", hidden)] });
  const problem = source.content.find((item): item is SavedProblem => item.type === "problem" && item.id === "q1")!;
  problem.prompt.push({
    type: "paragraph", id: "phantom_formulas",
    children: PHANTOM_FORMULAS.flatMap((tex, index) => [inlineMath(`phantom_math_${index}`, tex), { type: "text" as const, text: "、" }]),
  });
  const snapshot = source.pageLayout!.overlay!.overlaySnapshot!;
  const solid: Graph3DSpec = {
    ...createGraph3DSpecPreset("surface", buildGraph3DPresetNames(createTranslator("ja", "shape"))),
    annotations: [{ id: "phantom_solid_label", kind: "label", position: { x: "0", y: "0", z: "0" }, labelTex: String.raw`\text{SOLIDNOVEMBER}${hidden}` }],
  };
  const picture = createCanvas(480, 360).toDataURL("image/png");
  snapshot.assets.phantom_solid_picture = { id: "phantom_solid_picture", type: "image", props: {
    src: picture, w: 480, h: 360, mimeType: "image/png", name: "3D preview.png", fileSize: picture.length, isAnimated: false,
  } };
  const anchor = (dy: number) => ({ type: "block" as const, blockId: "phantom_formulas", dy });
  const cell = (id: string, index: number, children: unknown[]) => ({
    id, rowId: "phantom_row", columnId: `phantom_column_${index}`, content: [{ type: "paragraph", id: `${id}_text`, children }],
  });
  snapshot.shapes.push(
    {
      id: "phantom_text", type: "text", x: 330, y: 0, anchor: anchor(70),
      props: { w: 180, h: 40, color: "#111111", size: "m", fontSize: 10.5, blocks: [{ type: "paragraph", id: "phantom_text_body", children: [{ type: "text", text: "図LIMA " }, inlineMath("phantom_text_math", hidden)] }] },
    },
    {
      id: "phantom_table", type: "tableShape", x: 330, y: 0, anchor: anchor(120),
      props: { w: 240, h: 30, table: {
        version: 1, kind: "plain", grid: { borderColor: "#334155", borderWidth: 1 }, defaultCellStyle: { fontSize: 10 },
        columns: [0, 1].map((index) => ({ id: `phantom_column_${index}`, width: { mode: "fixed", value: 120 } })),
        rows: [{ id: "phantom_row", height: { mode: "fixed", value: 30 } }],
        cells: [cell("phantom_cell_0", 0, [{ type: "text", text: "表MIKE" }]), cell("phantom_cell_1", 1, [inlineMath("phantom_cell_math", hidden)])],
      } },
    } as OverlayShape,
    {
      id: "phantom_solid", type: "graph3dShape", x: 330, y: 0, anchor: anchor(160),
      props: { w: 240, h: 180, spec: solid, previewAssetId: "phantom_solid_picture", previewSourceHash: getGraph3DPreviewSourceHash(solid) },
    },
  );
}

/** 書き出しの検証用の教材。2 ページ目に 2 問目を置き、解答には枠の中の問題と図を、問題文には入れ子のリストとその図を足す。 */
function exportDocument(): SigmaDocument {
  const source = sourceDocument("HIDDENFIG");
  source.content = source.content.map(block => {
    if (block.type !== "problem") return block;
    if (block.id === "q2") return { ...block, pagination: { break: true } };
    return {
      ...block,
      prompt: [...block.prompt, {
        type: "list", id: "outer_list", listType: "bullet",
        items: [{
          type: "listItem", id: "outer_item", children: [{ type: "text", text: "OUTERLIST" }],
          nested: [{
            type: "list", id: "nested_list", listType: "bullet",
            items: [{ type: "listItem", id: "nested_item", children: [{ type: "text", text: "NESTEDLIST" }] }],
          }],
        }],
      }],
      solution: [...block.solution, {
        type: "boxBlock", id: "hidden_box", styleId: "cornerbox",
        blocks: [{
          type: "problem", id: "hidden_nested_problem", tags: [], lead: [], hints: [], solution: [],
          prompt: [paragraph("hidden_nested_prompt", "NESTEDPROBLEM")],
        }],
      }],
    };
  });
  // Keep the anchored figures beside their text so the exported pages can be read visually.
  const { shapes } = source.pageLayout!.overlay!.overlaySnapshot!;
  shapes.push(block("nested_list_shape", "nested_list", "NESTEDFIG"));
  shapes.forEach(shape => { shape.x = 350; });
  addPhantoms(source);
  return source;
}

test("問題だけで開いた PDF プレビューと保存先の各ページは解答を除き、番号と問題の図形を保つ (実機)", async ({}, testInfo) => {
  skipWithoutApp();
  const source = exportDocument();
  writeFileSync(testInfo.outputPath("表示の絞り込み 実機検証.sigma"), JSON.stringify(source));
  const { app, page, close } = await openForParity(source, "q1_prompt");
  try {
    await expect(editorBlock(page, "q1_solution")).toBeVisible();
    const menu = await openDisplayMenu(page);
    await menu.solution.click();
    await menu.hints.click();
    await closeMenu(page);
    await expect(chip(page)).toContainText("問題だけを表示中");
    await expect(editorBlock(page, "q1_solution")).toHaveCount(0);
    const echoNumber = '[data-problem-id="q2"] .problem-number-marker';
    const boxedNumber = '[data-sigma-doc-id="boxed"] [data-problem-number]';
    const nestedFigure = '[data-overlay-shape-id="nested_list_shape"]';
    await expect(page.locator(echoNumber)).toHaveText("3");
    await expect(page.locator(boxedNumber)).toHaveAttribute("data-problem-number", "4");
    await expect(page.locator(nestedFigure)).toBeVisible();

    const openPreview = async () => {
      await page.getByRole("button", { name: "ファイル", exact: true }).click();
      await page.getByRole("menuitem", { name: "エクスポート", exact: true }).hover();
      await page.getByRole("menuitem", { name: "PDFを書き出し", exact: true }).click();
      const preview = page.getByRole("dialog", { name: "PDFプレビュー", exact: true });
      await expect(preview.locator('.paged-surface[data-paged-surface-state="ready"]')).toBeVisible({ timeout: 60_000 });
      return preview;
    };

    const preview = await openPreview();
    const previewPages = preview.locator(".paged-surface-pages");
    await expect(previewPages).toContainText("問題文BRAVO");
    await expect(previewPages).toContainText("箱の問題文HOTEL");
    // Continue through the save so failures can report both the preview and the PDF contents.
    const hiddenContent = /DELTA|FOXTROT|INDIA|CHARLIE|NESTEDPROBLEM|HIDDENFIG/;
    await expect.soft(previewPages).not.toContainText(hiddenContent, { timeout: 2_000 });
    await expect.soft(previewPages.locator('[data-overlay-shape-id="shape_in_solution"]')).toHaveCount(0, { timeout: 2_000 });
    const paper = previewPages.locator(".paged-surface-page");
    await expect.soft(paper.first().locator(nestedFigure)).toBeVisible({ timeout: 2_000 });
    await expect.soft(paper.nth(1).locator(echoNumber)).toHaveText("3", { timeout: 2_000 });
    await expect.soft(paper.nth(1).locator(boxedNumber)).toHaveAttribute("data-problem-number", "4", { timeout: 2_000 });

    const save = preview.getByRole("button", { name: "PDF保存", exact: true });
    await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: true, filePath: "" }); });
    await save.click();
    await expect(page.getByText("PDF書き出しをキャンセルしました", { exact: true })).toBeAttached();
    await expect(save).toBeEnabled();
    await expect(page.getByRole("dialog", { name: "PDFを保存しました" })).toHaveCount(0);
    await preview.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(chip(page)).toContainText("問題だけを表示中");
    await expect(editorBlock(page, "q1_solution")).toHaveCount(0);
    await openPreview();

    const savePdf = async (fileName: string) => {
      const output = testInfo.outputPath(fileName);
      await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
      await save.click();
      const saved = page.getByRole("dialog", { name: "PDFを保存しました", exact: true });
      await expect(saved).toBeVisible({ timeout: 60_000 });
      await saved.getByRole("button", { name: "閉じる", exact: true }).click();
      const { pages, images } = await readPdf(readFileSync(output));
      images.forEach((bytes, index) => writeFileSync(testInfo.outputPath(`${fileName}-p${index + 1}.png`), bytes));
      return pages.map(({ text }) => text);
    };

    const pages = await savePdf("problem-only.pdf");
    expect(pages).toHaveLength(2);
    expect(pages[0]).toContain("問題文BRAVO");
    expect(pages[0]).toContain("NESTEDLIST");
    expect.soft(pages[0]).toContain("NESTEDFIG");
    expect(pages[1]).toContain("問題文ECHO");
    expect(pages[1]).toContain("箱の問題文HOTEL");
    expect.soft(pages.join("\n")).not.toMatch(hiddenContent);
    for (const kept of ["見出しKILO", "図LIMA", "表MIKE", "SOLIDNOVEMBER"]) expect.soft(pages[0]).toContain(kept);
    expect.soft(pages.join("\n")).not.toContain(PHANTOM_VALUE);
    expect.soft(pages[1].match(/\d+/g)?.sort()).toEqual(["3", "4"]);
    await preview.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(chip(page)).toContainText("問題だけを表示中");
    await expect(editorBlock(page, "q1_solution")).toHaveCount(0);

    await page.locator("[data-problem-display-chip]").getByRole("button", { name: "すべて表示に戻す" }).click();
    await expect(editorBlock(page, "q1_solution")).toBeVisible();
    await openPreview();
    const allPages = await savePdf("all.pdf");
    expect(allPages[0]).toContain("解答DELTA");
    expect(allPages[0]).toContain("コメントCHARLIE");
    expect(allPages[0]).toContain("NESTEDPROBLEM");
    expect(allPages[0]).toContain("NESTEDFIG");
    expect(allPages[0]).toContain("HIDDENFIG");
    expect(allPages[1]).toContain("解答FOXTROT");
    expect(allPages[1]).toContain("箱の解答INDIA");
    expect(allPages[1].match(/\d+/g)?.sort()).toEqual(["3", "4"]);
  } finally {
    await close();
  }
});

/** 解答とコメントだけにある文字と、解答だけが使うマクロの値。 */
const HIDDEN_CONTENT = /DELTA|FOXTROT|INDIA|CHARLIE|NESTEDPROBLEM|HIDDENFIG|8675309/;

/** TeX の書き出しの検証用の教材。解答だけに赤い画像と `\reviewsolution` があり、その定義が答えになる。 */
function texExportDocument(): SigmaDocument {
  const source = exportDocument();
  // 解答に付いた画像。文字を持たないので、図版に残っていないことは色で確かめる。
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 30"><rect width="60" height="30" fill="#ff0000"/></svg>';
  const snapshot = source.pageLayout!.overlay!.overlaySnapshot!;
  snapshot.assets.hidden_image = { id: "hidden_image", type: "image", props: {
    w: 60, h: 30, name: "解答の図.svg", mimeType: "image/svg+xml", isAnimated: false, fileSize: svg.length,
    src: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`,
  } };
  snapshot.shapes.push({ id: "image_in_solution", type: "image", x: 500, y: 200, anchor: { type: "block", blockId: "q1_solution", dy: 6 }, props: { assetId: "hidden_image", w: 60, h: 30 } });
  // マクロは教材に1つの前文で定義するので、解答だけが使うマクロの定義にも答えが入る。
  const raw = String.raw;
  source.metadata.texPreamble = [
    PHANTOM_PREAMBLE,
    raw`\newcommand{\reviewsolution}{8675309}`, raw`\newcommand{\reviewinner}[1]{\sqrt{#1}}`, raw`\newcommand{\reviewprompt}{\reviewinner{n}}`,
    raw`\newcommand{\reviewblank}[1]{\boxed{\quad}}`,
  ].join("\n");
  const formula = (id: string, tex: string) => ({ type: "paragraph" as const, id, children: [{ type: "mathInline" as const, id: `${id}_math`, display: "inline" as const, tex }] });
  source.content.forEach((item) => {
    if (item.type !== "problem" || item.id !== "q1") return;
    item.prompt.push(formula("q1_prompt_formula", raw`\reviewprompt`));
    // どれも紙面に答えが出ない式。著者の式はそのまま残るが、マクロの値はどこにも書かない。
    item.prompt.push(formula("q1_prompt_blank", raw`\reviewblank{\reviewsolution}`));
    item.prompt.push(formula("q1_prompt_unbraced", raw`\reviewblank\reviewinner{\reviewsolution}`));
    item.prompt.push(formula("q1_prompt_empty", raw`\reviewblank{}{\reviewsolution}`));
    item.prompt.push(formula("q1_prompt_base", raw`x+\overset{\reviewsolution}{}`));
    item.prompt.push(formula("q1_prompt_phantom", raw`x\phantom{\reviewsolution}`));
    item.prompt.push(formula("q1_prompt_comment", raw`x=1 % teacher note: \reviewsolution`));
    item.prompt.push(formula("q1_prompt_verb", raw`\verb\TAG\% teacher note: \reviewsolution`));
    item.solution.push(formula("q1_solution_formula", raw`\reviewsolution`));
  });
  return source;
}

/** プレビューを開いて ZIP に保存し、中身を読む。`files` はすべてのファイルの文字で、PDF は見える文字と、見えない所 (題や説明など) の文字。 */
async function exportTex(app: ElectronApplication, page: Page, testInfo: TestInfo, fileName: string) {
  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  await page.getByRole("menuitem", { name: "エクスポート", exact: true }).hover();
  await page.getByRole("menuitem", { name: "TeXを書き出し", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "TeXプレビュー", exact: true });
  await expect(preview.locator('.paged-surface[data-paged-surface-state="ready"]')).toBeVisible({ timeout: 60_000 });
  await waitForPagedSurfaceSettled(page);
  const previewText = await preview.locator(".paged-surface-pages").innerText();
  const output = testInfo.outputPath(fileName);
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
  await preview.getByRole("button", { name: "TeXを保存（ZIP）", exact: true }).click();
  const saved = page.getByRole("dialog", { name: "TeXを保存しました", exact: true });
  await expect(saved).toBeVisible({ timeout: 60_000 });
  await saved.getByRole("button", { name: "閉じる", exact: true }).click();
  await preview.getByRole("button", { name: "閉じる", exact: true }).click();

  const zip = await JSZip.loadAsync(readFileSync(output));
  const files = new Map(await Promise.all(Object.values(zip.files).filter((entry) => !entry.dir)
    .map(async (entry) => [entry.name, entry.name.endsWith(".pdf") ? readPdfStrings(await entry.async("nodebuffer")) : await entry.async("string")] as const)));
  const tex = [...files].flatMap(([name, text]) => /^fonts\/|\.pdf$/.test(name) ? [] : [text]).join("\n");
  const pdfs = await Promise.all(["reference.pdf", "artwork.pdf"].map(async (name) => {
    const { pages, images } = await readPdf(await zip.file(name)!.async("uint8array"));
    images.forEach((bytes, index) => writeFileSync(testInfo.outputPath(`${fileName}-${name}-p${index + 1}.png`), bytes));
    files.set(name, [...pages.map(({ text }) => text), files.get(name)].join("\n"));
    return { pages: pages.map(({ text }) => text), red: (await Promise.all(images.map(countRed))).some((count) => count > 0) };
  }));
  const macros = Array.from(tex.matchAll(/\\newcommand\{\\SigmaUser(\w+)\}/g), (match) => match[1]);
  return { previewText, files, tex, macros, reference: pdfs[0]!, artwork: pdfs[1]! };
}

test("問題だけで書き出した TeX は、本文・図版・見本の PDF のどれにも解答を含まず、番号と問題の図形を保つ (実機)", async ({}, testInfo) => {
  skipWithoutApp();
  const { app, page, close } = await openForParity(texExportDocument(), "q1_prompt");
  try {
    const all = await exportTex(app, page, testInfo, "all.zip");
    for (const text of [all.previewText, all.reference.pages.join("\n")]) expect(text).toMatch(/解答DELTA[^]*解答FOXTROT/);
    expect(all.tex).toContain("解答DELTA");
    expect([all.reference.red, all.artwork.red]).toEqual([true, true]);
    expect(all.macros).toEqual(["reviewphantom", "reviewsolution", "reviewinner", "reviewprompt", "reviewblank"]);

    const menu = await openDisplayMenu(page);
    await menu.solution.click();
    await menu.hints.click();
    await closeMenu(page);
    await expect(chip(page)).toContainText("問題だけを表示中");

    const filtered = await exportTex(app, page, testInfo, "problem-only.zip");
    // `\phantom` の中身は、画面のプレビューにも ZIP のファイルにも字として残らない (同じ幅の空きになる)。
    expect.soft(filtered.previewText).not.toContain("8675309");
    for (const text of [filtered.previewText, filtered.tex, ...filtered.reference.pages, ...filtered.artwork.pages]) {
      expect.soft(text).not.toMatch(HIDDEN_CONTENT);
    }
    for (const text of [filtered.tex, ...filtered.reference.pages, ...filtered.artwork.pages]) expect.soft(text).not.toContain(PHANTOM_VALUE);
    expect.soft([filtered.reference.red, filtered.artwork.red]).toEqual([false, false]);
    // 問題の式が使うマクロは、別のマクロを通して使うものも含めて展開し、定義は書かない。
    expect(filtered.tex).toContain(String.raw`\sqrt{n}`);
    expect(filtered.tex).toContain(String.raw`\boxed{\quad}`);
    expect(filtered.tex).not.toContain(String.raw`\SigmaUser`);
    for (const text of [filtered.previewText, filtered.tex, filtered.reference.pages.join("\n")]) {
      for (const kept of ["問題文BRAVO", "NESTEDLIST", "問題文ECHO", "箱の問題文HOTEL"]) expect(text).toContain(kept);
    }
    // 図の中の文字は TeX にせず、図版に入る。
    for (const text of [filtered.previewText, filtered.artwork.pages[0]!, filtered.reference.pages[0]!]) expect(text).toContain("NESTEDFIG");
    // 番号は編集画面と同じで、隠した解答の中の問題も数える。
    expect(filtered.reference.pages[1]!.match(/\d+/g)?.sort()).toEqual(["3", "4"]);
    await expect(chip(page)).toContainText("問題だけを表示中");

    const answerMenu = await openDisplayMenu(page);
    await answerMenu.solution.click();
    await answerMenu.problem.click();
    await closeMenu(page);
    const answers = await exportTex(app, page, testInfo, "solution-only.zip");
    expect(answers.tex).toContain("8675309");
    expect(answers.tex).not.toMatch(/問題文BRAVO|\\SigmaUser|reviewinner|reviewprompt/);
  } finally {
    await close();
  }
});

/** 隠した値と、その置き場所。どこに残ったかが値で分かるよう、場所ごとに違う数にする。 */
const SECRETS = {
  "解答の文": "4510001", "解答の式": "4510002", "コメント欄": "4510003", "隠した図形の文": "4510004", "短い答え": "4510005",
  "マクロの定義": "4510006", "@ を含む名前の定義": "4510007", "式のコメント": "4510008", "捨てる引数のコメント": "4510009", "捨てる引数の verb": "4510010",
  "捨てる引数": "4510011", "phantom": "4510012", "土台のない overset": "4510013",
} as const;
const placesOf = (text: string) => Object.entries(SECRETS).flatMap(([place, value]) => text.includes(value) ? [place] : []);

/**
 * 見える問題文の式と、隠す内容 (解答とコメント欄、または非表示の図形) のあちこちに値を置いた教材。
 * 短い答えがマクロを使うと、それだけで「隠れている」になる。ほかの隠し方を確かめる教材では、値をそのまま書く。
 */
function secretDocument(hidden: "areas" | "shape" | "none"): SigmaDocument {
  const raw = String.raw;
  const math = (id: string, tex: string) => ({ type: "mathInline" as const, id: `${id}_math`, display: "inline" as const, tex });
  const formula = (id: string, tex: string) => ({ type: "paragraph" as const, id, children: [math(id, tex)] });
  const answer = (id: string, text: string) => ({ type: "paragraph" as const, id, children: [
    { type: "text" as const, text }, math(`${id}_value`, SECRETS.解答の式), math(`${id}_macro`, raw`\answer`), math(`${id}_key`, raw`\answer@key`),
  ] });
  const areas = hidden === "areas";
  const source = ensurePageLayout({
    ...sampleDocument,
    version: "2.0",
    docId: "electron_tex_secrets",
    metadata: { title: "隠した値の検証", texPreamble: [
      raw`\newcommand{\answer}{${SECRETS.マクロの定義}}`, raw`\newcommand{\answer@key}{${SECRETS["@ を含む名前の定義"]}}`, raw`\newcommand{\blankbox}[1]{\boxed{\quad}}`,
    ].join("\n") },
    content: [{
      type: "problem", id: "q1", tags: [], lead: [], answer: { type: "math", expected: hidden === "none" ? raw`\answer@key=${SECRETS.短い答え}` : SECRETS.短い答え },
      prompt: [
        paragraph("q1_prompt", "問題文BRAVO"),
        formula("comment", `x=1 % ${SECRETS.式のコメント}`), formula("dropped_comment", `\\blankbox{% ${SECRETS.捨てる引数のコメント}\n}+1`),
        formula("dropped_verb", raw`\blankbox{\verb|${SECRETS["捨てる引数の verb"]}|}+2`), formula("dropped", raw`\blankbox{${SECRETS.捨てる引数}}+3`), formula("dropped_macro", raw`\blankbox{\answer}+4`),
        formula("phantom", raw`x=\phantom{${SECRETS.phantom}}`), formula("phantom_macro", raw`y=\phantom{\answer}`), formula("overset", raw`z+\overset{${SECRETS["土台のない overset"]}}{}`),
      ],
      solution: areas ? [answer("q1_solution", `解答${SECRETS.解答の文}`)] : [],
      hints: areas ? [paragraph("q1_hints", `コメント${SECRETS.コメント欄}`)] : [],
    }],
  });
  if (hidden === "shape") {
    source.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [
      { id: "answer_note", type: "text", x: 400, y: 80, hidden: true, props: { w: 260, h: 40, color: "black", size: "m", blocks: [answer("note", SECRETS.隠した図形の文)] } },
    ] } };
  }
  return source;
}

for (const [how, hidden, teacher] of [
  ["表示メニュー", "areas", { showSolutions: true, showHints: true }],
  ["出力プロファイル", "areas", {}],
  ["図形の非表示", "shape", { showSolutions: true, showHints: true }],
  ["何も隠さず短い答えだけが使うとき", "none", { showSolutions: true, showHints: true }],
] as const) {
  test(`隠した値は、教材のどこに書いてあっても、TeX の ZIP のどのファイルにも残らない: ${how} (実機)`, async ({}, testInfo) => {
    skipWithoutApp();
    const { app, page, close } = await openForParity({ ...secretDocument(hidden), outputProfiles: { ...sampleDocument.outputProfiles, teacher } }, "q1_prompt");
    try {
      if (how === "表示メニュー") {
        // 隠す前は、同じ読み方で値が見つかる。書き出しに元から出ないのは短い答えと、
        // LaTeX が名前を @ の手前までしか読めず main.tex に宣言しない \answer@key の定義だけ。
        const all = await exportTex(app, page, testInfo, "all.zip");
        const elsewhere: readonly string[] = ["隠した図形の文", "短い答え", "@ を含む名前の定義"];
        expect(placesOf([...all.files.values()].join("\n"))).toEqual(Object.keys(SECRETS).filter((place) => !elsewhere.includes(place)));
        expect(placesOf(all.files.get("reference.pdf")!)).toEqual(expect.arrayContaining(["解答の文", "解答の式", "コメント欄", "マクロの定義"]));
        const menu = await openDisplayMenu(page);
        await menu.solution.click();
        await menu.hints.click();
        await closeMenu(page);
      }
      await expect(chip(page)).toHaveCount(how === "表示メニュー" ? 1 : 0);
      const { files, tex } = await exportTex(app, page, testInfo, "hidden.zip");
      expect([...files.keys()]).toEqual(expect.arrayContaining(["main.tex", "page-list.tex", "pages/page-001.tex", "reference.pdf", "artwork.pdf", "README.txt"]));
      expect(Object.fromEntries([...files].map(([name, text]) => [name, placesOf(name + text)]).filter(([, places]) => places.length))).toEqual({});
      // 見えている問題は、式も含めて書き出す。
      expect(tex).toContain("問題文BRAVO");
      expect(tex).toContain(String.raw`\boxed{\quad}+3`);
      expect(tex).not.toContain(String.raw`\SigmaUser`);
    } finally {
      await close();
    }
  });
}

test("設定 > 表示 で絞ったまま、見えている領域を編集でき、隠した領域と図形は保存で変わらない (実機)", async ({}, testInfo) => {
  skipWithoutApp();
  const { app, close } = await launchApp("sigma-problem-display-");
  try {
    const page = await app.firstWindow();
    await prepare(page);
    const created = await page.evaluate((document) => window.desktopAPI!.storage.createFileFromDocument({ document }), sourceDocument());
    await openMaterial(page, created.file.fileId);
    await expect(editorBlock(page, "q1_solution")).toBeVisible();
    const fileId = created.file.fileId;
    const saved = () => page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), fileId);
    const before = await saved();

    // ふだんの表示: 3つともチェックが付いている。
    let menu = await openDisplayMenu(page);
    await expect(menu.problem).toHaveAttribute("aria-checked", "true");
    await expect(menu.solution).toHaveAttribute("aria-checked", "true");
    await expect(menu.hints).toHaveAttribute("aria-checked", "true");

    // 解答・コメントを外す = 問題だけ。読み取り専用の面に差し替えず、編集面のまま隠した領域だけが消える。
    await menu.solution.click();
    await menu.hints.click();
    await expect(menu.problem).toBeDisabled();
    await closeMenu(page);
    await expect(chip(page)).toContainText("問題だけを表示中");
    await expect(page.locator("[data-problem-display-view]")).toHaveCount(0);
    await expect(page.locator(".document-title-row")).not.toHaveAttribute("inert", /.*/);
    await expect(editorBlock(page, "q1_prompt")).toBeVisible();
    await expect(editorBlock(page, "body_intro")).toBeVisible();
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="q1_solution"]')).toHaveCount(0);
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="q1_hint"]')).toHaveCount(0);
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="q2_solution"]')).toHaveCount(0);
    // 箱の中の問題も、解答は畳まれて問題文だけが見える。
    await expect(editorBlock(page, "boxed_prompt")).toBeVisible();
    await expect(editorBlock(page, "boxed_solution")).toBeHidden();
    // 解答に錨を下ろした図は解答と一緒に隠れ、問題文の図は残る。
    await expect(shape(page, "shape_in_prompt")).toBeVisible();
    await expect(shape(page, "shape_in_solution")).toBeHidden();
    await page.screenshot({ path: testInfo.outputPath("01-problem-only-editable.png") });

    // 見えている問題文・箱の問題文・本文を、そのまま打って直せる。
    await typeAtParagraphEnd(page, "q1_prompt", "追記");
    await typeAtParagraphEnd(page, "boxed_prompt", "箱追記");
    await typeAtParagraphEnd(page, "body_intro", "本文追記");
    await expect(editorBlock(page, "q1_prompt")).toContainText("問題文BRAVO追記");
    await expect.poll(async () => textOf(await saved(), "q1", "prompt"), { timeout: 20_000 }).toContain("問題文BRAVO追記");
    await expect.poll(async () => JSON.stringify((await saved())?.content), { timeout: 20_000 }).toContain("箱の問題文HOTEL箱追記");
    await expect.poll(async () => JSON.stringify((await saved())?.content), { timeout: 20_000 }).toContain("本文GOLF本文追記");
    // 見えている図を動かすと、図形の保存で錨の付け替えが走る。隠した図はその付け替えで錨を移されない。
    const savedShape = (document: SigmaDocument | null | undefined, id: string) => document?.pageLayout?.overlay?.overlaySnapshot?.shapes.find((item) => item.id === id);
    const promptShapeBefore = savedShape(await saved(), "shape_in_prompt");
    await grabShapeFromBody(page, shape(page, "shape_in_prompt"));
    await expect(page.locator('.overlay-shape.selected[data-overlay-shape-id="shape_in_prompt"]')).toHaveCount(1);
    const promptShapeBox = (await page.locator('.overlay-shape.selected[data-overlay-shape-id="shape_in_prompt"]').boundingBox())!;
    await page.mouse.move(promptShapeBox.x + promptShapeBox.width / 2, promptShapeBox.y + promptShapeBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(promptShapeBox.x + promptShapeBox.width / 2 + 160, promptShapeBox.y + promptShapeBox.height / 2 + 4, { steps: 10 });
    await page.mouse.up();
    await page.keyboard.press("Escape");
    await expect.poll(async () => savedShape(await saved(), "shape_in_prompt")?.x, { timeout: 20_000 }).not.toBe(promptShapeBefore?.x);
    // 隠した領域の中身と、そこに錨を下ろした図は、保存しても前のまま。
    let current = await saved();
    expect(textOf(current, "q1", "solution")).toBe(textOf(before, "q1", "solution"));
    expect(textOf(current, "q1", "hints")).toBe(textOf(before, "q1", "hints"));
    expect(textOf(current, "q2", "solution")).toBe(textOf(before, "q2", "solution"));
    expect(JSON.stringify(current?.content)).toContain("箱の解答INDIA");
    expect(savedShape(current, "shape_in_solution")?.anchor).toEqual(savedShape(before, "shape_in_solution")?.anchor);
    expect(savedShape(current, "shape_in_prompt")?.anchor).toMatchObject({ type: "block", blockId: "q1_prompt" });
    await page.screenshot({ path: testInfo.outputPath("02-problem-only-edited.png") });

    // 解答だけ: 解答を直せる。番号は先頭の領域 (解答) に付く。問題文の図は隠れる。
    menu = await openDisplayMenu(page);
    await menu.solution.click();
    await menu.problem.click();
    await closeMenu(page);
    await expect(chip(page)).toContainText("解答だけを表示中");
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="q1_prompt"]')).toHaveCount(0);
    await expect(editorBlock(page, "q1_solution")).toBeVisible();
    await expect(editorBlock(page, "boxed_solution")).toBeVisible();
    await expect(editorBlock(page, "boxed_prompt")).toBeHidden();
    await expect(page.locator(".page-flow .problem-number-marker")).toHaveCount(2);
    await expect(shape(page, "shape_in_solution")).toBeVisible();
    await expect(shape(page, "shape_in_prompt")).toBeHidden();
    await typeAtParagraphEnd(page, "q1_solution", "解答追記");
    await expect.poll(async () => textOf(await saved(), "q1", "solution"), { timeout: 20_000 }).toContain("解答DELTA解答追記");
    current = await saved();
    expect(textOf(current, "q1", "prompt")).toContain("問題文BRAVO追記");
    expect(textOf(current, "q1", "lead")).toBe(textOf(before, "q1", "lead"));
    expect(savedShape(current, "shape_in_prompt")?.anchor).toMatchObject({ type: "block", blockId: "q1_prompt" });
    await page.screenshot({ path: testInfo.outputPath("03-solution-only-edited.png") });

    // チップのボタンで元に戻す。直した内容も隠していた内容も、すべてそろって見える。
    await page.locator("[data-problem-display-chip]").getByRole("button", { name: "すべて表示に戻す" }).click();
    await expect(page.locator("[data-problem-display-chip]")).toHaveCount(0);
    await expect(editorBlock(page, "q1_prompt")).toContainText("問題文BRAVO追記");
    await expect(editorBlock(page, "q1_solution")).toContainText("解答DELTA解答追記");
    await expect(editorBlock(page, "q1_hint")).toContainText("コメントCHARLIE");
    await expect(editorBlock(page, "boxed_solution")).toBeVisible();
    await expect(shape(page, "shape_in_prompt")).toBeVisible();
    await expect(shape(page, "shape_in_solution")).toBeVisible();
    menu = await openDisplayMenu(page);
    await expect(menu.problem).toHaveAttribute("aria-checked", "true");
    await expect(menu.solution).toHaveAttribute("aria-checked", "true");
    await expect(menu.hints).toHaveAttribute("aria-checked", "true");
    await closeMenu(page);
    await page.screenshot({ path: testInfo.outputPath("04-back-to-all.png") });

    // 絞り込みは教材 (タブ) ごと: 新しい教材はふつうの表示で、元の教材へ戻ると絞ったまま。
    menu = await openDisplayMenu(page);
    await menu.problem.click();
    await closeMenu(page);
    await expect(chip(page)).toContainText("解答・コメントだけを表示中");
    await page.getByRole("button", { name: "新規教材", exact: true }).click();
    await page.getByRole("dialog", { name: /を作成しました$/ }).getByRole("button", { name: "閉じる" }).click();
    await expect(page.locator(".document-tab")).toHaveCount(2);
    await expect(page.locator("[data-problem-display-chip]")).toHaveCount(0);
    await page.locator(".document-tab-main").first().click();
    await expect(chip(page)).toContainText("解答・コメントだけを表示中");
    // 再読み込みするとふつうの表示に戻る (絞り込みは保存しない)。保存された中身は直したとおり。
    await page.reload();
    await expect(page.locator(".page-flow .ProseMirror").first()).toBeVisible();
    await expect(page.locator("[data-problem-display-chip]")).toHaveCount(0);
    current = await saved();
    expect(textOf(current, "q1", "prompt")).toContain("問題文BRAVO追記");
    expect(textOf(current, "q1", "solution")).toContain("解答DELTA解答追記");
    expect(textOf(current, "q1", "hints")).toBe(textOf(before, "q1", "hints"));
    expect(savedShape(current, "shape_in_solution")?.anchor).toEqual(savedShape(before, "shape_in_solution")?.anchor);
  } finally {
    await close();
  }
});

/**
 * 解答を隠している間に問題文が伸びたら、解答を戻したとき解答とその図が伸びた分だけ下がる、の検証用の教材。
 * 図は解答に付いたもの (錨・ラベルのような図に付いた図・グループ) と、後ろの解答・箱の中の解答・後ろの本文に付いたもの。
 */
function shiftDocument(): SigmaDocument {
  const geo = (id: string, x: number, extra: Partial<OverlayShape>): OverlayShape => ({
    id,
    type: "geo",
    x,
    y: 200,
    rotation: 0,
    props: { w: 60, h: 36, geo: "rectangle", fill: "solid", color: "#1133cc", labelColor: "#111111", dash: "solid", size: "m" },
    ...extra,
  } as OverlayShape);
  const onBlock = (blockId: string, dy: number) => ({ anchor: { type: "block" as const, blockId, dy } });
  const source = ensurePageLayout({
    ...sampleDocument,
    version: "2.0",
    docId: "electron_problem_display_shift",
    metadata: { title: "表示の絞り込み ずれの追従" },
    content: [
      paragraph("body_intro", "本文GOLF"),
      { type: "problem", id: "q1", tags: [], lead: [], prompt: [paragraph("q1_prompt", "問題文BRAVO")], hints: [], solution: [paragraph("q1_solution", "解答DELTA")] },
      { type: "problem", id: "q2", tags: [], lead: [], prompt: [paragraph("q2_prompt", "問題文ECHO")], hints: [], solution: [paragraph("q2_solution", "解答FOXTROT")] },
      {
        type: "boxBlock", id: "box", styleId: "cornerbox",
        blocks: [{ type: "problem", id: "boxed", tags: [], lead: [], prompt: [paragraph("boxed_prompt", "箱の問題文HOTEL")], hints: [], solution: [paragraph("boxed_solution", "箱の解答INDIA")] }],
      },
      paragraph("body_after", "後ろの本文"),
    ],
  });
  source.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [
    geo("fig_solution", 300, onBlock("q1_solution", 6)),
    // 図に付いた図 (ラベルなど)。親の図と一緒に動く。
    geo("fig_solution_label", 380, { anchor: { type: "shape", shapeId: "fig_solution", dx: 80, dy: 0 } }),
    { id: "fig_group", type: "group", x: 470, y: 200, props: { w: 60, h: 80 }, ...onBlock("q1_solution", 6) } as OverlayShape,
    geo("fig_group_top", 470, { parentId: "fig_group", ...onBlock("q1_solution", 6) }),
    geo("fig_group_bottom", 470, { parentId: "fig_group", ...onBlock("q1_solution", 46) }),
    geo("fig_q2_prompt", 450, onBlock("q2_prompt", 6)),
    geo("fig_q2_solution", 300, onBlock("q2_solution", 6)),
    geo("fig_boxed_solution", 300, onBlock("boxed_solution", 6)),
    geo("fig_after", 300, onBlock("body_after", 6)),
  ] } };
  return source;
}

/** 動かさない図と、その図が付いている段落。図の上端 − 段落の上端 が変わらなければ、図は段落と一緒に動いている。 */
const FOLLOWING_FIGURES: ReadonlyArray<readonly [figureId: string, blockId: string]> = [
  ["fig_solution", "q1_solution"],
  ["fig_solution_label", "q1_solution"],
  ["fig_group_top", "q1_solution"],
  ["fig_group_bottom", "q1_solution"],
  ["fig_q2_solution", "q2_solution"],
  ["fig_boxed_solution", "boxed_solution"],
  ["fig_after", "body_after"],
];

/** 描かれている要素の上端 (画面の px)。見えない (畳んだ・描いていない) ものは null。 */
async function topOf(page: Page, selector: string): Promise<number | null> {
  return page.evaluate((target) => {
    const element = Array.from(document.querySelectorAll<HTMLElement>(target))
      .find((candidate) => candidate.getClientRects().length > 0 && getComputedStyle(candidate).visibility !== "hidden");
    return element ? element.getBoundingClientRect().top : null;
  }, selector);
}

async function figureOffsets(page: Page, scope: string, figures = FOLLOWING_FIGURES): Promise<Record<string, number | null>> {
  const entries: Array<[string, number | null]> = [];
  for (const [figureId, blockId] of figures) {
    const figureTop = await topOf(page, `${scope} [data-overlay-shape-id="${figureId}"]`);
    const blockTop = await topOf(page, `${scope} [data-sigma-doc-id="${blockId}"]`);
    entries.push([figureId, figureTop === null || blockTop === null ? null : Math.round((figureTop - blockTop) * 10) / 10]);
  }
  return Object.fromEntries(entries);
}

/** 要素の上端が何枚目の紙 (`.a4-page-sheet`) に載っているか (0 始まり)。 */
async function pageIndexOf(page: Page, selector: string): Promise<number> {
  return page.evaluate((target) => {
    const element = Array.from(document.querySelectorAll<HTMLElement>(target)).find((candidate) => candidate.getClientRects().length > 0);
    if (!element) return -1;
    const top = element.getBoundingClientRect().top;
    return Array.from(document.querySelectorAll<HTMLElement>(".page-mode .a4-page-sheet"))
      .findIndex((sheet) => {
        const rect = sheet.getBoundingClientRect();
        return top >= rect.top && top < rect.bottom;
      });
  }, selector);
}

/** 段落の末尾で改行して行を足す (問題文を縦に伸ばす)。 */
async function addLinesAfter(page: Page, blockId: string, count: number, prefix: string) {
  await typeAtParagraphEnd(page, blockId, "");
  for (let index = 0; index < count; index += 1) {
    await page.keyboard.press("Enter");
    await page.keyboard.insertText(`${prefix}${index + 1}`);
  }
}

async function toggleSolution(page: Page) {
  const menu = await openDisplayMenu(page);
  await menu.solution.click();
  await closeMenu(page);
}

test("解答を隠している間に問題文が伸びたら、解答を戻したとき解答と図はその分だけ下がる (実機)", async ({}, testInfo) => {
  skipWithoutApp();
  test.setTimeout(180_000);
  const { app, close } = await launchApp("sigma-problem-display-shift-");
  try {
    const page = await app.firstWindow();
    await prepare(page);
    const created = await page.evaluate((document) => window.desktopAPI!.storage.createFileFromDocument({ document }), shiftDocument());
    await openMaterial(page, created.file.fileId);
    await expect(editorBlock(page, "q1_solution")).toBeVisible();
    const saved = () => page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), created.file.fileId);
    const anchorsOf = (document: SigmaDocument | null | undefined) => Object.fromEntries(
      (document?.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).map((item) => [item.id, item.anchor]),
    );
    const scroller = page.locator(".editor-canvas");
    // 位置は紙面の座標で比べる (スクロールしても変わらない値にする)。
    const pageTop = async (blockId: string) => (await topOf(page, `.text-flow-editor [data-sigma-doc-id="${blockId}"]`))! + await scroller.evaluate((element) => element.scrollTop);
    await expect.poll(async () => Object.values(await figureOffsets(page, ".page-mode")).every((offset) => offset !== null)).toBe(true);
    const offsetsBefore = await figureOffsets(page, ".page-mode");
    const solutionTopBefore = await pageTop("q1_solution");
    const initialAnchors = anchorsOf(await saved());

    // 解答を隠して、問題文を 8 行伸ばす。箱の中の問題文も伸ばす。
    await toggleSolution(page);
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="q1_solution"]')).toHaveCount(0);
    const q2PromptTopHidden = await pageTop("q2_prompt");
    await addLinesAfter(page, "q1_prompt", 8, "伸ばした行");
    await addLinesAfter(page, "boxed_prompt", 3, "箱の伸ばした行");
    await expect.poll(async () => (await pageTop("q2_prompt")) - q2PromptTopHidden).toBeGreaterThan(150);
    const growth = (await pageTop("q2_prompt")) - q2PromptTopHidden;
    // 隠したまま見えている図を動かす: 図形の保存 (保存時の付け替え) が隠れた図の上でも走る。
    await grabShapeFromBody(page, shape(page, "fig_q2_prompt"));
    const grabbed = (await page.locator('.overlay-shape.selected[data-overlay-shape-id="fig_q2_prompt"]').boundingBox())!;
    await page.mouse.move(grabbed.x + grabbed.width / 2, grabbed.y + grabbed.height / 2);
    await page.mouse.down();
    await page.mouse.move(grabbed.x + grabbed.width / 2 + 80, grabbed.y + grabbed.height / 2 + 2, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.press("Escape");
    await page.screenshot({ path: testInfo.outputPath("shift-01-hidden-and-grown.png") });

    // 解答を戻す: 解答は問題文が伸びた分だけ下がり、解答の図・ラベル・グループも同じだけ下がる (段落からの位置は同じ)。
    await toggleSolution(page);
    await expect(editorBlock(page, "q1_solution")).toBeVisible();
    await expect.poll(async () => Math.abs((await pageTop("q1_solution")) - solutionTopBefore - growth)).toBeLessThanOrEqual(1);
    await expect.poll(async () => figureOffsets(page, ".page-mode")).toEqual(offsetsBefore);
    await editorBlock(page, "q1_solution").scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("shift-02-shown-again.png") });

    // 保存されたもの: 伸ばした問題文は入り、隠していた図の錨 (段落と、そこからの位置) は変わらない。
    await expect.poll(async () => JSON.stringify((await saved())?.content), { timeout: 20_000 }).toContain("伸ばした行8");
    await expect.poll(async () => JSON.stringify((await saved())?.content), { timeout: 20_000 }).toContain("箱の伸ばした行3");
    const anchorsAfter = anchorsOf(await saved());
    for (const id of ["fig_solution", "fig_solution_label", "fig_group", "fig_group_top", "fig_group_bottom", "fig_q2_solution", "fig_boxed_solution"]) {
      expect(anchorsAfter[id], id).toEqual(initialAnchors[id]);
    }

    // ページをまたぐほど伸ばしても同じ: 解答が次のページへ送られ、図もそのページへ一緒に行く。
    await toggleSolution(page);
    await addLinesAfter(page, "q1_prompt", 30, "さらに伸ばした行");
    await toggleSolution(page);
    await expect(editorBlock(page, "q1_solution")).toBeVisible();
    await expect.poll(async () => pageIndexOf(page, '.text-flow-editor [data-sigma-doc-id="q1_solution"]')).toBeGreaterThan(0);
    await expect.poll(async () => figureOffsets(page, ".page-mode")).toEqual(offsetsBefore);
    expect(await pageIndexOf(page, '.page-mode [data-overlay-shape-id="fig_solution"]'))
      .toBe(await pageIndexOf(page, '.text-flow-editor [data-sigma-doc-id="q1_solution"]'));
    await editorBlock(page, "q1_solution").scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("shift-03-next-page.png") });

    // 開き直しても同じ位置に描かれる。
    await expect.poll(async () => JSON.stringify((await saved())?.content), { timeout: 20_000 }).toContain("さらに伸ばした行30");
    await page.reload();
    await expect(editorBlock(page, "q1_solution")).toBeVisible();
    await expect.poll(async () => figureOffsets(page, ".page-mode")).toEqual(offsetsBefore);

    // PDF プレビューでも、解答の図は解答の横に付いたまま。
    // (箱の中の問題に錨を下ろした図は、PDF では絞り込みと関係なく描かれない既存の制約があるので外す。)
    await page.locator(".editor-menubar").getByRole("button", { name: "ファイル", exact: true }).click();
    await page.getByRole("menuitem", { name: "エクスポート", exact: true }).hover();
    await page.getByRole("menuitem", { name: "PDFを書き出し", exact: true }).click();
    const pdfFigures = FOLLOWING_FIGURES.filter(([figureId]) => figureId !== "fig_boxed_solution");
    const pdfOffsetsBefore = Object.fromEntries(pdfFigures.map(([figureId]) => [figureId, offsetsBefore[figureId]]));
    await expect.poll(async () => figureOffsets(page, ".preview-drawer .paged-surface-pages", pdfFigures), { timeout: 30_000 })
      .toEqual(pdfOffsetsBefore);
    await page.screenshot({ path: testInfo.outputPath("shift-04-pdf.png") });
  } finally {
    await close();
  }
});
