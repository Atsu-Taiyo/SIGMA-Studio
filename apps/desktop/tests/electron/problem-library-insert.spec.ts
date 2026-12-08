import { handleSessionPrompts } from "./session-prompts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type Page } from "@playwright/test";
import { sampleDocument } from "@/lib/sample-document";
import type { OverlayShape, ProblemNode, SigmaBlock, SigmaDocument } from "@/features/document";
import { openMaterial } from "./open-material";

const root = path.resolve(__dirname, "../..");
const text = (value: string) => [{ type: "text" as const, text: value }];
const paragraph = (id: string, value: string) => ({ type: "paragraph" as const, id, children: text(value) });
const problem = (id: string, prompt: Array<ReturnType<typeof paragraph>>, solution: Array<ReturnType<typeof paragraph>> = []): ProblemNode => ({
  type: "problem", id, tags: [], lead: [], hints: [], prompt, solution,
});
const rect = (id: string, x: number, y: number): OverlayShape => ({
  id, type: "geo", x, y, anchor: { type: "page" },
  props: { w: 80, h: 50, geo: "rectangle", fill: "solid", color: "black", labelColor: "black", dash: "solid", size: "m" },
});
/** 図を段落の横に置くときの、段落の左上からのずれ。差し込んだ先でも同じずれで付いてくる。 */
const BESIDE = { x: 420, y: 4 };

async function openDocument(page: Page, document: SigmaDocument, visibleBlockId: string): Promise<string> {
  const fileId = await page.evaluate(async (source) => {
    const created = await window.desktopAPI!.storage.createFileFromDocument({ document: source });
    await window.desktopAPI!.storage.saveWorkspace({ openFileIds: [created.file.fileId], activeFileId: created.file.fileId });
    return created.file.fileId;
  }, document);
  await openMaterial(page, fileId);
  await expect(page.locator(".startup-splash")).toBeHidden();
  await expect(page.locator(`.page-flow [data-sigma-doc-id="${visibleBlockId}"]`).first()).toBeVisible();
  return fileId;
}

/** 紙面 (`.page-canvas`) の左上から測った位置。既定の 100% 表示では紙面のモデル座標と同じ。 */
async function offset(page: Page, selector: string) {
  return page.evaluate((target) => {
    const canvas = document.querySelector(".page-canvas")!.getBoundingClientRect();
    const rect = document.querySelector(target)!.getBoundingClientRect();
    return { x: rect.x - canvas.x, y: rect.y - canvas.y };
  }, selector);
}
const block = (id: string) => `.page-flow [data-sigma-doc-id="${id}"]`;
const figure = (id: string) => `.page-stack .overlay-shape[data-overlay-shape-id="${id}"]`;

/** Real preload, renderer, dialogs and document store; only the remote library is replaced at IPC. */
test("a library problem goes into the open material at the chosen place, with its figures", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-library-insert-"));
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  env.SIGMA_COLLABORATION_URL = ""; env.SIGMA_SUPABASE_URL = ""; env.SIGMA_SUPABASE_ANON_KEY = "";
  if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
  else delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  const app = await electron.launch({ args: [root, `--user-data-dir=${profile}`], cwd: root, env });
  try {
    const page = await app.firstWindow();
    await handleSessionPrompts(page);
    await (await app.browserWindow(page)).evaluate(win => win.setContentSize(1400, 900));
    await page.waitForFunction(() => Boolean(window.desktopAPI?.storage && window.desktopAPI?.problems?.library));
    // Let the app finish opening its first material before writing the open tabs, or its own save can land last.
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await expect(page.locator(".page-flow .ProseMirror").first()).toBeVisible({ timeout: 60_000 });
    await page.evaluate(async () => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      await window.desktopAPI!.settings!.setUiLocale!("ja");
    });

    // ライブラリの問題。配られる教材と同じく、独自の余白を持つ 1 問だけの教材で、図はページに固定されている。
    const librarySource = structuredClone(sampleDocument);
    librarySource.docId = "library_insert_e2e";
    librarySource.metadata = { title: "図のあるライブラリ問題" };
    librarySource.pageLayout = { ...librarySource.pageLayout!, preset: "custom", pageSize: { widthMm: 210, heightMm: 297 }, marginsMm: { top: 14, right: 5, bottom: 10, left: 30 } };
    librarySource.content = [problem("src_problem", [
      paragraph("src_q1", "放物線と直線で囲まれた部分の面積を求めよ。"),
      paragraph("src_q2", "ただし、図を参考にしてよい。"),
    ], [
      paragraph("src_s1", "交点の座標を求める。"),
      paragraph("src_s2", "図の斜線部分を積分する。"),
      paragraph("src_s3", "よって面積が求まる。"),
    ])];
    // 元の紙面で段落の位置を測り、その横へ図を置く (配られる教材が持つのはこの紙面の座標)。
    await openDocument(page, librarySource, "src_s3");
    const sourceQ2 = await offset(page, block("src_q2"));
    const sourceS2 = await offset(page, block("src_s2"));
    const libraryDocument = structuredClone(librarySource);
    libraryDocument.pageLayout = { ...libraryDocument.pageLayout!, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [
      rect("src_prompt_figure", sourceQ2.x + BESIDE.x, sourceQ2.y + BESIDE.y),
      rect("src_solution_figure", sourceS2.x + BESIDE.x, sourceS2.y + BESIDE.y),
    ] } } };

    await app.evaluate(({ ipcMain }, document) => {
      const replace = (channel: string, handler: () => unknown) => { ipcMain.removeHandler(channel); ipcMain.handle(channel, handler); };
      const summary = { id: "lib_figure", title: "図のあるライブラリ問題", has_solution: true, tags: [],
        preview: [{ type: "paragraph", id: "preview_1", children: [{ type: "text", text: "放物線と直線で囲まれた部分の面積を求めよ。" }] }] };
      replace("problems:search", () => ({ ok: true, search: { ok: true, results: [
        { id: 12, title: "整数の確認問題", category: "整数", problem_tex: "$n^2$を$3$で割った余りを求めよ。", has_solution: false },
      ] } }));
      replace("problems:library-access", () => ({ available: true, label: "Example library" }));
      replace("problems:library-facets", () => ({ ok: true, facets: [] }));
      replace("problems:library-page", () => ({ ok: true, page: { hasMore: false, results: [summary] } }));
      replace("problems:library-search", () => ({ ok: true, search: { total: 1, results: [summary], facetCounts: {} } }));
      replace("problems:library-counts", () => ({ ok: true, counts: { total: 1, facetCounts: {} } }));
      replace("problems:library-get", () => ({ ok: true, document }));
    }, libraryDocument);

    // 取り込み先の教材: 表題と区切り線、問題が 2 つ、末尾の空行。
    const target = structuredClone(sampleDocument);
    target.docId = "library_insert_target";
    target.metadata = { title: "二次関数の確認テスト" };
    target.content = [
      { type: "heading", id: "title", level: 1, children: text("二次関数の確認テスト") },
      { type: "divider", id: "rule" },
      problem("first", [paragraph("first_q", "一つ目の問題。最大値を求めよ。")]),
      problem("second", [paragraph("second_q", "二つ目の問題。最小値を求めよ。")]),
      { type: "paragraph", id: "tail", children: [] },
    ];
    const fileId = await openDocument(page, target, "second_q");
    const load = async () => (await page.evaluate(id => window.desktopAPI!.storage.loadDocument(id), fileId))!;
    const savedOrder = async () => (await load()).content.map(item => item.id);
    const tabs = page.locator(".document-tab");
    const tabCount = await tabs.count();

    const library = page.getByRole("dialog", { name: "問題ライブラリ" });
    const chooser = page.getByRole("dialog", { name: "取り込み先を選ぶ" });
    const openLibrary = async () => {
      await page.getByRole("button", { name: "問題", exact: true }).click();
      await expect(library.locator('article[data-source="library"]')).toHaveCount(1);
    };

    // 1. 受験数学研究所の問題を、問題 1 と問題 2 の間へ。
    await openLibrary();
    await library.locator('article[data-source="jukenmath"]').getByRole("button", { name: /^取り込む/ }).click();
    await expect(chooser).toBeVisible();
    await expect(chooser.getByRole("radio", { name: "開いている教材に追加" })).toHaveAttribute("aria-checked", "true");
    // 位置は 1 つだけ選べる: 末尾を選んでから、問題 1 と問題 2 の間へ選び直す。
    await chooser.getByRole("radio", { name: "末尾に入れる" }).click();
    await expect(chooser.getByRole("radio", { name: "末尾に入れる" })).toHaveAttribute("aria-checked", "true");
    await chooser.getByRole("radio", { name: /^「問題 1 一つ目の問題。/ }).click();
    await expect(chooser.getByRole("radio", { name: "末尾に入れる" })).toHaveAttribute("aria-checked", "false");
    await page.screenshot({ path: testInfo.outputPath("choose-between-problems.png") });
    await chooser.getByRole("button", { name: "取り込む", exact: true }).click();
    await expect(library).toBeHidden();
    await expect.poll(async () => (await savedOrder()).length).toBe(6);
    const afterFirst = await load();
    expect(afterFirst.content.map(item => item.id).filter(id => ["title", "rule", "first", "second", "tail"].includes(id))).toEqual(["title", "rule", "first", "second", "tail"]);
    expect(afterFirst.content.map(item => item.type)).toEqual(["heading", "divider", "problem", "problem", "problem", "paragraph"]);
    const juken = afterFirst.content[3] as ProblemNode;
    expect(juken.id).not.toBe("first");
    await expect(page.locator(block(juken.prompt[0].id)).first()).toContainText("で割った余りを求めよ。");
    // 新しい教材は増えない。
    expect(await tabs.count()).toBe(tabCount);
    // 紙面でも問題 1 と問題 2 の間に並ぶ。
    const ys = await Promise.all(["first_q", juken.prompt[0].id, "second_q"].map(async id => (await offset(page, block(id))).y));
    expect(ys[0]).toBeLessThan(ys[1]);
    expect(ys[1]).toBeLessThan(ys[2]);

    // 2. 図のあるライブラリの問題を末尾へ。図は元の紙面のページ座標ではなく、横の段落に付いてくる。
    await openLibrary();
    await library.locator('article[data-source="library"]').getByRole("button", { name: /^取り込む/ }).click();
    // いま選んでいるのは直前に入れた問題なので、既定の位置はその後。
    await expect(chooser.getByRole("radio", { name: /^「問題 2 /, checked: true })).toBeVisible();
    await chooser.getByRole("radio", { name: "末尾に入れる" }).click();
    await chooser.getByRole("button", { name: "取り込む", exact: true }).click();
    await expect(library).toBeHidden({ timeout: 60_000 });
    await expect.poll(async () => (await savedOrder()).length).toBe(7);
    const afterLibrary = await load();
    expect(afterLibrary.content.map(item => item.id).filter(id => ["first", juken.id, "second", "tail"].includes(id))).toEqual(["first", juken.id, "second", "tail"]);
    const inserted = afterLibrary.content[5] as ProblemNode;
    expect(inserted.type).toBe("problem");
    expect(inserted.id).not.toBe("src_problem");
    expect(inserted.prompt).toHaveLength(2);
    expect(inserted.solution).toHaveLength(3);
    const shapes = afterLibrary.pageLayout!.overlay!.overlaySnapshot!.shapes;
    expect(shapes).toHaveLength(2);
    expect(shapes.map(shape => shape.id)).not.toContain("src_prompt_figure");
    expect(shapes[0].anchor).toMatchObject({ type: "block", blockId: inserted.prompt[1].id });
    expect(shapes[1].anchor).toMatchObject({ type: "block", blockId: inserted.solution[1].id });
    // 取り込み先は余白が違い、問題は 3 問の下にある。それでも図は段落の横の同じ位置。
    const beside = async (shapeId: string, blockId: string) => {
      const [shape, anchor] = await Promise.all([offset(page, figure(shapeId)), offset(page, block(blockId))]);
      return { x: shape.x - anchor.x, y: shape.y - anchor.y };
    };
    await expect(page.locator(figure(shapes[0].id))).toBeVisible();
    for (const [shape, blockId] of [[shapes[0], inserted.prompt[1].id], [shapes[1], inserted.solution[1].id]] as const) {
      await expect.poll(async () => Math.abs((await beside(shape.id, blockId)).y - BESIDE.y)).toBeLessThan(1.5);
      expect(Math.abs((await beside(shape.id, blockId)).x - BESIDE.x)).toBeLessThan(1.5);
    }
    expect((await offset(page, block(inserted.prompt[0].id))).y).toBeGreaterThan((await offset(page, block("second_q"))).y);
    await page.screenshot({ path: testInfo.outputPath("inserted-with-figures.png") });

    // 3. 解答を含めずに先頭へ。解答と、解答に付いていた図は持ち込まない。
    await openLibrary();
    await library.getByRole("switch", { name: "解答を含める" }).click();
    await library.locator('article[data-source="library"]').getByRole("button", { name: /^取り込む/ }).click();
    await chooser.getByRole("radio", { name: "先頭に入れる" }).click();
    await chooser.getByRole("button", { name: "取り込む", exact: true }).click();
    await expect(library).toBeHidden({ timeout: 60_000 });
    await expect.poll(async () => (await savedOrder()).length).toBe(8);
    const afterPromptOnly = await load();
    const promptOnly = afterPromptOnly.content[0] as ProblemNode;
    expect(promptOnly.solution).toEqual([]);
    const allShapes = afterPromptOnly.pageLayout!.overlay!.overlaySnapshot!.shapes;
    expect(allShapes).toHaveLength(3);
    expect(allShapes[2].anchor).toMatchObject({ type: "block", blockId: promptOnly.prompt[1].id });
    // 同じ問題を 2 回入れても id は重ならない。
    const ids = (blocks: SigmaBlock[]) => blocks.flatMap(item => item.type === "problem" ? [item.id, ...item.prompt.map(child => child.id), ...item.solution.map(child => child.id)] : [item.id]);
    expect(new Set(ids(afterPromptOnly.content)).size).toBe(ids(afterPromptOnly.content).length);

    // 追加は 1 回の編集。元に戻すと問題と図が一緒に消え、やり直すと同じ場所へ戻る。
    const savedShapeCount = async () => (await load()).pageLayout!.overlay!.overlaySnapshot!.shapes.length;
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(savedOrder).toEqual(afterLibrary.content.map(item => item.id));
    await expect.poll(savedShapeCount).toBe(2);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(savedOrder).toEqual(afterPromptOnly.content.map(item => item.id));
    await expect.poll(savedShapeCount).toBe(3);

    // 4. 問題の間だけでなく、表題や区切り線の隣も選べる。区切り線と最初の問題の間へ入れる。
    await openLibrary();
    await library.locator('article[data-source="jukenmath"]').getByRole("button", { name: /^取り込む/ }).click();
    await expect(chooser.getByRole("radio", { name: "「見出し 二次関数の確認テスト」の後に入れる" })).toBeVisible();
    await chooser.getByRole("radio", { name: "「区切り線」の後に入れる" }).click();
    await page.screenshot({ path: testInfo.outputPath("choose-after-rule.png") });
    await chooser.getByRole("button", { name: "取り込む", exact: true }).click();
    await expect(library).toBeHidden();
    await expect.poll(async () => (await savedOrder()).length).toBe(9);
    const final = await load();
    const ruleIndex = final.content.findIndex(item => item.id === "rule");
    expect(final.content[ruleIndex - 1].id).toBe("title");
    expect(final.content[ruleIndex + 1].type).toBe("problem");
    expect(afterPromptOnly.content.map(item => item.id)).not.toContain(final.content[ruleIndex + 1].id);
    expect(final.content[ruleIndex + 2].id).toBe("first");

    // 5. 保存して開き直しても、位置も図もそのまま。
    await page.keyboard.press("ControlOrMeta+s");
    const beforeReload = await beside(shapes[1].id, inserted.solution[1].id);
    await page.reload();
    await expect(page.locator(".startup-splash")).toBeHidden();
    await expect(page.locator(figure(shapes[1].id))).toBeVisible();
    await expect.poll(async () => Math.abs((await beside(shapes[1].id, inserted.solution[1].id)).y - beforeReload.y)).toBeLessThan(0.5);
    const reopened = await load();
    expect(reopened.content.map(item => item.id)).toEqual(final.content.map(item => item.id));
    expect(reopened.pageLayout!.overlay!.overlaySnapshot!.shapes.map(shape => shape.anchor)).toEqual(allShapes.map(shape => shape.anchor));
    // 計測用に画面の外で組んだ紙面は残さない。
    await expect(page.locator(".paged-thumbnail-host")).toHaveCount(0);
  } finally {
    await app.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
