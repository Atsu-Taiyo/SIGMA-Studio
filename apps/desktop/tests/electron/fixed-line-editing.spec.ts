import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import type { InlineNode, ParagraphNode, ProblemNode, SigmaDocument } from "@/features/document";
import { measureEditorTokens, visibleCenter } from "./fixed-line-measure";
import { waitForEditorSettled } from "./pdf-parity-metrics";

/**
 * 固定行 (`ParagraphNode.fixedLine`) を編集したときの動き。編集した行から下だけが同じ問題の中で
 * 流し直され、前の行とほかの問題の行は動かない。元に戻すと固定も戻る。保存して読み直しても同じ。
 *
 * 各問題は 2 つの段落で、1 つ目は 3 行 (行 0〜2、行 2 に数式)、2 つ目は 2 行 (行 3〜4) を固定する。
 * 行は段落の中の改行の印で分かれる (本文に改行は無い)。行は行頭の文字 (`q1の行0` など) で測る。
 * 固定の行送り (36px) は自然な行送り (約 30.5px) と違えてあるので、固定が効いているか、外れて流れたかが
 * 位置で分かる。
 */
test.use({ trace: "off", screenshot: "off" });

const APP_ROOT = path.resolve(__dirname, "../..");
const PITCH = 36;
const FIRST = 40;
const SECOND = 330;
const run = (text: string) => ({ type: "text" as const, text });

const rowText = (prefix: string, index: number) => `${prefix}の行${index}の文章です`;

/** 行 `from`〜`to` を 1 つの段落にして、行ごとに固定する。 */
function fixedParagraph(id: string, prefix: string, start: number, from: number, to: number): ParagraphNode {
  const children: InlineNode[] = [];
  const lines: { start: number; page: number; baselinePx: number }[] = [];
  let length = 0;
  for (let index = from; index <= to; index += 1) {
    lines.push({ start: length, page: 0, baselinePx: start + index * PITCH });
    const line: InlineNode[] = index === 2
      ? [run(`${prefix}の行2の文 `), { type: "mathInline", id: `${prefix}_math`, tex: "x^2", display: "inline" }, run(" の続き")]
      : [run(rowText(prefix, index))];
    for (const node of line) length += node.type === "text" ? [...node.text].length : 1;
    children.push(...line);
  }
  return { type: "paragraph", id, children, fixedLine: { length, lines } };
}

function rows(prefix: string, start: number): ParagraphNode[] {
  return [fixedParagraph(`${prefix}_a`, prefix, start, 0, 2), fixedParagraph(`${prefix}_b`, prefix, start, 3, 4)];
}

function material(): SigmaDocument {
  const problem = (id: string, start: number): ProblemNode => ({
    type: "problem", id, tags: [], lead: [], hints: [], solution: [],
    prompt: rows(id, start),
  } as unknown as ProblemNode);
  return {
    version: "2.0", docId: "fixed_line_editing", metadata: { title: "fixed-line-editing" },
    content: [problem("q1", FIRST), problem("q2", SECOND)],
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
    pageLayout: {
      preset: "custom", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 20, right: 20, bottom: 20, left: 20 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 0 },
    },
  } as SigmaDocument;
}

const TOP_PX = 20 * 96 / 25.4;
const tokens = (prefix: string) => Array.from({ length: 5 }, (_, index) => `${prefix}の行${index}`);
const target = (prefix: string, index: number) => TOP_PX + (prefix === "q1" ? FIRST : SECOND) + index * PITCH;

/** `file` を渡すと開いた文書がアプリの保管庫へ取り込まれる。読み直しは渡さずに前回の作業状態から開く。 */
async function open(file: string | undefined, profile: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  Object.assign(env, { SIGMA_STUDIO_USER_DATA_DIR: profile, SIGMA_COLLABORATION_URL: "", SIGMA_SUPABASE_URL: "", SIGMA_SUPABASE_ANON_KEY: "" });
  const app = await electron.launch({ args: [APP_ROOT, ...(file ? [file] : []), "--force-device-scale-factor=1"], cwd: APP_ROOT, env });
  const page = await app.firstWindow();
  await (await app.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1000));
  await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
  await page.evaluate(() => {
    localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
    localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
    localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
    localStorage.setItem("sigma-studio:inline-math-input-mode", "mathlive");
  });
  const first = page.locator('.page-flow [data-sigma-doc-id="q1_a"]').first();
  await expect(first).toBeAttached({ timeout: 60_000 });
  await expect.poll(() => page.evaluate(() => window.desktopAPI!.file!.getPendingOpenDocument!()), { timeout: 30_000 }).toBeNull();
  await page.reload();
  await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
  await expect(first).toBeVisible({ timeout: 60_000 });
  await waitForEditorSettled(page);
  return { app, page };
}

/** q1 の最後の段落の下端と q2 の最初の段落の上端 (画面の px)。正なら重なっている。 */
async function rowGap(page: Page) {
  return page.evaluate(() => {
    const row = document.querySelector('.editor-canvas .page-flow p[data-sigma-doc-id="q1_b"]')!.getBoundingClientRect();
    const next = document.querySelector('.editor-canvas .page-flow p[data-sigma-doc-id="q2_a"]')!.getBoundingClientRect();
    return { q1Bottom: row.bottom, q2Top: next.top, overlapPx: row.bottom - next.top };
  });
}

/** 保存はアプリの保管庫へ入る (開いた元のファイルは書き換えない)。 */
async function saved(page: Page): Promise<SigmaDocument | null> {
  return page.evaluate(async () => {
    const storage = window.desktopAPI!.storage;
    // 取り込むと docId は付け直される。題名で探す。
    const file = (await storage.listFiles()).find((entry) => entry.title === "fixed-line-editing");
    return file ? storage.loadDocument(file.fileId) : null;
  });
}

/** 行 (`q1_r0` など) の基準線。行頭の文字で測る。 */
async function baselines(page: Page): Promise<Record<string, number>> {
  await waitForEditorSettled(page);
  const measured = await measureEditorTokens(page, [...tokens("q1"), ...tokens("q2")]);
  return Object.fromEntries(measured.map((row) => {
    const [prefix, index] = row.token.split("の行");
    return [`${prefix}_r${index}`, row.baseline ?? Number.NaN];
  }));
}

function expectFixed(measured: Record<string, number>, prefix: string, indices: number[]) {
  for (const index of indices) {
    expect(Math.abs(measured[`${prefix}_r${index}`] - target(prefix, index)), `${prefix}_r${index}`).toBeLessThanOrEqual(0.5);
  }
}

const LINE_START = process.platform === "darwin" ? "Meta+ArrowLeft" : "Home";
const LINE_END = process.platform === "darwin" ? "Meta+ArrowRight" : "End";

/** 行 (`q1_r3` など) の行頭の文字を押して、行頭か行末へ。 */
async function caretIn(page: Page, row: string, where: "start" | "end") {
  const [prefix, index] = row.split("_r");
  const [{ click: point }] = await measureEditorTokens(page, [`${prefix}の行${index}`]);
  if (!point) throw new Error(`row ${row} not found`);
  // 元に戻すと選択が戻り、選択の道具の帯が行の上に出ることがある。選択を畳んで本文が押せるようにする。
  await expect.poll(async () => {
    const hit = await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest(".page-canvas [data-sigma-doc-id], .editor-box-fragment-viewport")), point);
    if (!hit) await page.keyboard.press("ArrowRight");
    return hit;
  }, { timeout: 10_000 }).toBe(true);
  await page.mouse.click(point.x, point.y);
  await page.keyboard.press(where === "start" ? LINE_START : LINE_END);
}

async function undo(page: Page) {
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+z");
}

test("editing a fixed line reflows only that problem from the edited row", async ({}, testInfo) => {
  test.setTimeout(300_000);
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-fixed-line-editing-"));
  mkdirSync(path.join(profile, "data"), { recursive: true });
  writeFileSync(path.join(profile, "data/settings.json"), JSON.stringify({ uiLocale: "ja" }));
  const file = path.join(profile, "fixed-line-editing.sigma");
  writeFileSync(file, JSON.stringify(material()));
  let app: ElectronApplication | undefined;
  const log: Record<string, unknown> = {};
  try {
    ({ app } = await open(file, profile));
    const page = (await app.windows())[0];
    const initial = await baselines(page);
    log.initial = initial;
    expectFixed(initial, "q1", [0, 1, 2, 3, 4]);
    expectFixed(initial, "q2", [0, 1, 2, 3, 4]);

    // 画面の倍率: 紙ごと transform で拡大するので、紙の上の位置は変わらない。
    const zoomIn = page.locator('button[aria-label="拡大"]').first();
    await zoomIn.click();
    await zoomIn.click();
    const zoom = await page.evaluate(() => Number(getComputedStyle(document.querySelector(".editor-canvas .page-canvas")!).getPropertyValue("--editor-zoom")));
    log.zoom = zoom;
    expect(zoom).toBeGreaterThan(1);
    const zoomed = await baselines(page);
    log.zoomed = zoomed;
    expectFixed(zoomed, "q1", [0, 1, 2, 3, 4]);
    expectFixed(zoomed, "q2", [0, 1, 2, 3, 4]);
    const zoomOut = page.locator('button[aria-label="縮小"]').first();
    await zoomOut.click();
    await zoomOut.click();

    // 改行 (段落の 2 行目の行末で Enter): 新しい段落から下が流れ、同じ段落の q1_r0..r1 と q2 は動かない。
    await caretIn(page, "q1_r1", "end");
    await page.keyboard.press("Enter");
    await page.keyboard.type("足した行");
    const split = await baselines(page);
    log.split = split;
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(async () => JSON.stringify(await saved(page)).includes("足した行"), { timeout: 15_000 }).toBe(true);
    log.splitSaved = ((await saved(page))!.content as ProblemNode[]).map((problem) => problem.prompt.map((block) => (
      `${block.id}:${block.type === "paragraph" && block.fixedLine ? block.fixedLine.lines.map((line) => line.baselinePx).join("/") : "free"}`
    )));
    expectFixed(split, "q1", [0, 1]);
    expectFixed(split, "q2", [0, 1, 2, 3, 4]);
    expect(Math.abs(split.q1_r2 - target("q1", 2)), "q1_r2 flows in the new paragraph").toBeGreaterThan(2);
    await page.screenshot({ path: testInfo.outputPath("split.png") });
    await undo(page);
    await undo(page);
    const undone = await baselines(page);
    log.undone = undone;
    expectFixed(undone, "q1", [0, 1, 2, 3, 4]);

    // 段落の結合 (2 つ目の段落の行頭で Backspace): 前の段落の行は固定のまま、付いた文字はその後ろへ折り返す。
    await caretIn(page, "q1_r3", "start");
    await page.keyboard.press("Backspace");
    const merged = await baselines(page);
    log.merged = merged;
    expectFixed(merged, "q1", [0, 1, 2]);
    expectFixed(merged, "q2", [0, 1, 2, 3, 4]);
    expect(Math.abs(merged.q1_r3 - target("q1", 3)), "q1_r3 joined the end of q1_r2").toBeGreaterThan(5);
    await undo(page);
    expectFixed(await baselines(page), "q1", [0, 1, 2, 3, 4]);

    // 数式の変更: その行 (段落の 3 行目) から下が流れ、同じ段落の 1・2 行目は動かない。
    // 3 行目は段落の写し (行ごとに置いた段落の続き) に描かれる。見えている数式を押す。
    const math = await visibleCenter(page, '.inline-math-node[data-id="q1_math"]');
    if (!math) throw new Error("formula not shown");
    await page.mouse.click(math.x, math.y);
    const field = page.locator(".editor-canvas math-field").first();
    await expect(field).toBeFocused();
    await page.keyboard.press("End");
    await page.keyboard.type("+1");
    await page.keyboard.press("Enter");
    await expect(field).toHaveCount(0);
    const mathChanged = await baselines(page);
    log.mathChanged = mathChanged;
    expectFixed(mathChanged, "q1", [0, 1]);
    expectFixed(mathChanged, "q2", [0, 1, 2, 3, 4]);
    expect(Math.abs(mathChanged.q1_r2 - target("q1", 2)), "q1_r2 reflowed").toBeGreaterThan(2);
    expect(Math.abs(mathChanged.q1_r3 - target("q1", 3)), "q1_r3 reflowed").toBeGreaterThan(2);
    await undo(page);
    await expect.poll(async () => {
      const value = await baselines(page);
      return Math.abs(value.q1_r3 - target("q1", 3));
    }, { timeout: 15_000 }).toBeLessThanOrEqual(0.5);

    // 削除 (2 つ目の段落の 1 行目の中身を消す): その行から下が流れる。
    await caretIn(page, "q1_r3", "start");
    await page.keyboard.press(`Shift+${LINE_END}`);
    await page.keyboard.press("Backspace");
    const deleted = await baselines(page);
    log.deleted = deleted;
    expectFixed(deleted, "q1", [0, 1, 2]);
    expectFixed(deleted, "q2", [0, 1, 2, 3, 4]);
    await undo(page);
    expectFixed(await baselines(page), "q1", [0, 1, 2, 3, 4]);

    // 行末に短く書き足す (次の問題に届かない): その行も固定のまま、次の問題は動かない。元に戻すと固定も戻る。
    await caretIn(page, "q1_r4", "end");
    await page.keyboard.type("短い追記");
    const shortAdded = await baselines(page);
    log.shortAdded = shortAdded;
    expectFixed(shortAdded, "q1", [0, 1, 2, 3, 4]);
    expectFixed(shortAdded, "q2", [0, 1, 2, 3, 4]);
    await undo(page);
    expectFixed(await baselines(page), "q1", [0, 1, 2, 3, 4]);

    // 長く書き足して次の問題に届かせる: 書き足した文字は最後の行の後ろへ折り返し、次の問題は中の並びを
    // 保ったまま、まとめて下へ送られる。
    await caretIn(page, "q1_r4", "end");
    await page.keyboard.type("長い追記です。".repeat(60));
    const overflow = await baselines(page);
    log.overflow = overflow;
    log.overflowBottom = await rowGap(page);
    const pushed = (value: Record<string, number>) => [0, 1, 2, 3, 4].map((index) => value[`q2_r${index}`] - target("q2", index));
    log.overflowPushed = pushed(overflow);
    expect(pushed(overflow)[0], "q2 pushed down").toBeGreaterThan(5);
    for (const shift of pushed(overflow)) expect(Math.abs(shift - pushed(overflow)[0]), "q2 keeps its spacing").toBeLessThanOrEqual(0.5);
    expect((log.overflowBottom as { overlapPx: number }).overlapPx, "q2 no longer overlaps q1").toBeLessThanOrEqual(0.5);
    await page.screenshot({ path: testInfo.outputPath("overflow.png") });

    // 一部を消す: 最後の行の中を直したので、その段落の固定は外れる。送る量が減り、並びは保たれる。
    for (let index = 0; index < 120; index += 1) await page.keyboard.press("Backspace");
    const trimmed = await baselines(page);
    log.trimmed = trimmed;
    log.trimmedPushed = pushed(trimmed);
    for (const shift of pushed(trimmed)) expect(Math.abs(shift - pushed(trimmed)[0]), "q2 keeps its spacing after delete").toBeLessThanOrEqual(0.5);
    expect(pushed(trimmed)[0], "q2 moves back up as text is deleted").toBeLessThan(pushed(overflow)[0] - 5);
    expect(((await rowGap(page)) as { overlapPx: number }).overlapPx).toBeLessThanOrEqual(0.5);

    // 保存して読み直す: 残った固定は保存され、読み直しても同じ位置。
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(async () => {
      const q1 = (await saved(page))!.content[0] as ProblemNode;
      return q1.prompt.map((block) => {
        if (block.type !== "paragraph" || !block.fixedLine) return "free";
        const length = block.children.reduce((sum, node) => sum + (node.type === "text" ? [...node.text].length : 1), 0);
        return `${block.fixedLine.lines.length}:${block.fixedLine.length === length}`;
      }).join(",");
    }, { timeout: 15_000 }).toBe("3:true,free");
    expect((await saved(page))!.version).toBe("2.1");
    await app.close();
    app = undefined;
    ({ app } = await open(undefined, profile));
    const reloaded = await baselines((await app.windows())[0]);
    log.reloaded = reloaded;
    expectFixed(reloaded, "q1", [0, 1, 2]);
    for (const index of [3, 4]) {
      expect(Math.abs(reloaded[`q1_r${index}`] - trimmed[`q1_r${index}`]), `q1_r${index} after reload`).toBeLessThanOrEqual(0.5);
    }
    // 送った問題は、読み直しても同じ位置 (送る量は保存せず、そのつど組んで決まる)。
    for (const index of [0, 1, 2, 3, 4]) {
      expect(Math.abs(reloaded[`q2_r${index}`] - trimmed[`q2_r${index}`]), `q2_r${index} after reload`).toBeLessThanOrEqual(0.5);
    }
  } finally {
    writeFileSync(testInfo.outputPath("fixed-line-editing.json"), JSON.stringify(log, null, 1));
    await app?.close().catch(() => undefined);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
