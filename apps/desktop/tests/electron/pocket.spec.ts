import { comparableDocumentValue } from "@/lib/document-equivalence";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { grabShapeFromBody } from "../e2e/body-overlay-entry";
import { selectUiOption } from "../e2e/ui-select";
import { sampleDocument } from "@/lib/sample-document";
import { createPlainTableSpec, createTableShapeProps } from "@/components/editor/overlay-canvas/shapes/table";
import { ensurePageLayout, type SigmaDocument } from "@/features/document";
import { openMaterial, openMaterials } from "./open-material";

const APP_ROOT = path.resolve(__dirname, "../..");
const devUrl = process.env.SIGMA_STUDIO_E2E_BASE_URL;

/** 入れるだけで挿入しない 2 つ目の文章。ポケットがどこにも保存されないことを、この文字列の在り処で確かめる。 */
const POCKET_ONLY_TEXT = "ポケットにだけ置く文章XQZ";
const CARRIED_TEXT = "別の教材へ運ぶ文章";

/** ユーザーデータ配下で、指定の文字列を含むファイル (1MB 以下のテキストだけ読む)。 */
function filesContaining(root: string, needle: string): string[] {
  const hits: string[] = [];
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(entryPath);
      } else if (entry.isFile() && statSync(entryPath).size <= 1_000_000) {
        try {
          if (readFileSync(entryPath).includes(needle)) hits.push(path.relative(root, entryPath));
        } catch {
          // 他のプロセスが握っているファイルは読めなくてよい。
        }
      }
    }
  };
  visit(root);
  return hits;
}

async function selectBody(page: Page, id: string, from: number, to: number) {
  await page.evaluate(({ id, from, to }) => {
    const block = document.querySelector(`[data-sigma-doc-id="${id}"]`)!;
    const editor = block.closest<HTMLElement>(".ProseMirror")!;
    editor.focus();
    const text = document.createTreeWalker(block, NodeFilter.SHOW_TEXT).nextNode()!;
    const range = document.createRange();
    range.setStart(text, from);
    range.setEnd(text, to);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  }, { id, from, to });
}

function sourceDocument(): SigmaDocument {
  const source = ensurePageLayout({
    ...sampleDocument,
    version: "2.0",
    docId: "electron_pocket",
    metadata: { title: "ポケット 実機検証" },
    content: [
      { type: "paragraph", id: "body_carried", children: [{ type: "text", text: CARRIED_TEXT }] },
      { type: "paragraph", id: "body_pocket_only", children: [{ type: "text", text: POCKET_ONLY_TEXT }] },
    ],
  });
  source.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [{
    id: "shape_pocket",
    type: "geo",
    x: 100,
    y: 360,
    rotation: 0,
    props: { w: 160, h: 90, geo: "rectangle", fill: "solid", color: "#1133cc", labelColor: "#111111", dash: "solid", size: "m" },
  }] } };
  return source;
}

async function prepare(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.desktopAPI));
  await expect(page.locator(".page-flow .ProseMirror").first()).toBeVisible();
  await expect(page.locator(".startup-splash")).toBeHidden();
  await page.evaluate(async () => {
    localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
    await window.desktopAPI!.settings!.setUiLocale!("ja");
  });
  await page.reload();
  await expect(page.locator(".page-flow .ProseMirror").first()).toBeVisible();
  await expect(page.locator(".startup-splash")).toBeHidden();
  return page;
}

test("the pocket carries text and a shape to another material in the real app, off the clipboard and off disk", async ({}, testInfo) => {
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Run pnpm run electron:build first");
  test.skip(!devUrl && !existsSync(path.join(APP_ROOT, "out/index.html")), "Start a private dev server or build the renderer");
  const userData = mkdtempSync(path.join(tmpdir(), "sigma-pocket-"));
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  env.SIGMA_STUDIO_USER_DATA_DIR = userData;
  delete env.ELECTRON_RUN_AS_NODE;
  if (devUrl) env.SIGMA_STUDIO_DEV_SERVER_URL = devUrl;
  const launch = () => electron.launch({ args: [APP_ROOT, `--user-data-dir=${userData}`], cwd: APP_ROOT, env });
  let app = await launch();
  try {
    let page = await prepare(app);
    const source = sourceDocument();
    const created = await page.evaluate((document) => window.desktopAPI!.storage.createFileFromDocument({ document }), source);
    await openMaterial(page, created.file.fileId);
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="body_carried"]')).toBeVisible();
    const cards = () => page.locator("[data-pocket-item] button[data-kind]");

    // ポケットは OS のクリップボードに触れない: 前後で文字が同じ (テストは書き換えない)。
    // 普通のコピーなら text/plain も書かれるので、ここが変わらないことで書き込みが無いと分かる。
    const clipboard = () => app.evaluate(({ clipboard }) => clipboard.readText());
    const clipboardBefore = await clipboard();

    await selectBody(page, "body_carried", 0, CARRIED_TEXT.length);
    await page.keyboard.press("ControlOrMeta+Shift+KeyC");
    await expect(cards()).toHaveCount(1);
    await expect(cards().first()).toHaveAttribute("data-kind", "blocks");
    await expect(cards().first()).toContainText(CARRIED_TEXT);

    await selectBody(page, "body_pocket_only", 0, POCKET_ONLY_TEXT.length);
    await page.getByRole("button", { name: "ポケットに追加" }).click();
    await expect(cards()).toHaveCount(2);

    await grabShapeFromBody(page, page.locator('[data-overlay-shape-id="shape_pocket"]').first());
    await page.keyboard.press("ControlOrMeta+Shift+KeyC");
    await expect(cards()).toHaveCount(3);
    await expect(cards().nth(2)).toHaveAttribute("data-kind", "shapes");
    await expect(cards().nth(2).locator("img")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("pocket-expanded.png") });

    // 別の教材 (新しいタブ) へ運ぶ。ポケットはタブを跨いで残る。
    // 図形を掴んだままタブを増やすと切り替えが間に合わないことがあるので、先に本文へ戻る
    // (オーバーレイ編集中は locator の click が遮られるので、座標で押す)。
    const box = await page.locator('.text-flow-editor [data-sigma-doc-id="body_pocket_only"]').first().boundingBox();
    await page.mouse.click(box!.x + box!.width - 8, box!.y + box!.height / 2);
    await expect(page.locator(".page-mode").first()).toHaveAttribute("data-overlay-editing", "false");
    await page.getByRole("button", { name: "新規教材", exact: true }).click();
    await page.getByRole("dialog", { name: /を作成しました$/ }).getByRole("button", { name: "閉じる" }).click();
    await expect(page.locator(".document-tab")).toHaveCount(2);
    await expect(page.locator('[data-sigma-doc-id="body_carried"]')).toHaveCount(0);
    await expect(cards()).toHaveCount(3);

    await page.locator(".page-flow .ProseMirror").first().click();
    await cards().nth(0).click();
    await expect(page.locator(".page-flow .ProseMirror").first()).toContainText(CARRIED_TEXT);
    await cards().nth(2).click();
    await expect.poll(() => page.locator("[data-overlay-shape-id]").count()).toBeGreaterThan(0);
    await page.screenshot({ path: testInfo.outputPath("pocket-inserted.png") });

    // ポケットからの挿入も、本文・図形の順に一操作ずつ取り消し、やり直せる。
    await page.keyboard.press("ControlOrMeta+KeyZ");
    await expect(page.locator("[data-overlay-shape-id]")).toHaveCount(0);
    await expect(page.locator(".page-flow .ProseMirror").first()).toContainText(CARRIED_TEXT);
    await page.keyboard.press("ControlOrMeta+KeyZ");
    await expect(page.locator(".page-flow .ProseMirror").first()).not.toContainText(CARRIED_TEXT);
    await page.keyboard.press("ControlOrMeta+Shift+KeyZ");
    await expect(page.locator(".page-flow .ProseMirror").first()).toContainText(CARRIED_TEXT);
    await page.keyboard.press("ControlOrMeta+Shift+KeyZ");
    await expect(page.locator("[data-overlay-shape-id]")).toHaveCount(1);

    // 保存された結果: 運んだ文章と図形は新しい教材に入り、運ばなかった文章は入っていない。
    // 新しい教材のファイルは、元の教材以外のうち運んだ文章を持つもの (初期の無題の教材も並んでいる)。
    const savedCarrier = (sourceFileId: string) => page.evaluate(async ({ sourceFileId, carried }) => {
      const files = await window.desktopAPI!.storage.listFiles();
      for (const file of files.filter((candidate) => candidate.fileId !== sourceFileId)) {
        const document = await window.desktopAPI!.storage.loadDocument(file.fileId);
        if (JSON.stringify(document).includes(carried)) return document;
      }
      return null;
    }, { sourceFileId, carried: CARRIED_TEXT });
    await expect.poll(async () => (await savedCarrier(created.file.fileId)) !== null).toBe(true);
    await expect.poll(async () => JSON.stringify((await savedCarrier(created.file.fileId))?.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [])).toContain("rectangle");
    const carrier = await savedCarrier(created.file.fileId);
    expect(JSON.stringify(carrier?.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [])).toContain("rectangle");
    expect(JSON.stringify(carrier)).not.toContain(POCKET_ONLY_TEXT);
    // 元の教材は読み出しただけで書き換わっていない。
    const sourceAfter = await page.evaluate((fileId) => window.desktopAPI!.storage.loadDocument(fileId), created.file.fileId);
    expect(sourceAfter?.content.map((block) => block.id)).toEqual(["body_carried", "body_pocket_only"]);
    expect(sourceAfter?.pageLayout?.overlay?.overlaySnapshot?.shapes.map((shape) => shape.id)).toEqual(["shape_pocket"]);

    // クリップボードは前後で変わらない。
    expect(await clipboard()).toEqual(clipboardBefore);

    // ポケットだけにあった文章は、元の教材のファイルにしか無い (別ファイル・設定・ブラウザの保存領域へ漏れていない)。
    await app.close();
    const holders = filesContaining(userData, POCKET_ONLY_TEXT);
    expect(holders.filter((file) => !file.includes(created.file.fileId))).toEqual([]);

    // 再起動すると、ポケットは空になり、挿入した結果は保存から戻る。
    app = await launch();
    page = await prepare(app);
    await expect(page.locator("[data-pocket-root]")).toHaveCount(0);
    await expect.poll(async () => (await savedCarrier(created.file.fileId)) !== null).toBe(true);
  } finally {
    await app.close().catch(() => undefined);
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

/**
 * アプリを終える。保存されていない無題のホワイトボードが開いていると、終了は確認を待ち続けるので、
 * 待ちきれなければ強制的に終わらせる (テストが終わらなくなるのを避けるだけで、検証の対象ではない)。
 */
async function closeApp(app: ElectronApplication): Promise<void> {
  const closed = app.close().then(() => "closed" as const, () => "closed" as const);
  const timedOut = new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 8000));
  if ((await Promise.race([closed, timedOut])) === "timeout") {
    app.process().kill("SIGKILL");
  }
}

/** カードを掴んで画面の (x, y) まで運んで離す。 */
async function dragCardTo(page: Page, card: ReturnType<Page["locator"]>, x: number, y: number) {
  const box = await card.boundingBox();
  if (!box) throw new Error("card is not visible");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 12, box.y + box.height / 2 + 12, { steps: 4 });
  await page.mouse.move(x, y, { steps: 16 });
  await page.mouse.up();
}

/** Paper coordinates can be below the viewport after a table scrolls into view on Windows. */
async function visiblePaperDropPoint(page: Page): Promise<{ x: number; y: number }> {
  return page.locator(".page-canvas").first().evaluate(canvas => {
    const paper = canvas.getBoundingClientRect();
    const viewport = canvas.closest(".editor-canvas")!.getBoundingClientRect();
    const left = Math.max(0, paper.left, viewport.left);
    const right = Math.min(window.innerWidth, paper.right, viewport.right);
    const top = Math.max(0, paper.top, viewport.top);
    const bottom = Math.min(window.innerHeight, paper.bottom, viewport.bottom);
    if (right - left < 48 || bottom - top < 48) throw new Error("NO_VISIBLE_PAPER_DROP_TARGET");
    for (const x of [right - 24, left + 24, (left + right) / 2]) {
      for (const y of [(top + bottom) / 2, top + 24, bottom - 24]) {
        const target = document.elementFromPoint(x, y);
        if (target?.closest(".page-canvas") === canvas && !target.closest(".overlay-shape")) return { x, y };
      }
    }
    throw new Error("PAPER_DROP_TARGET_IS_COVERED");
  });
}

/** A paragraph can be wider than its scroll viewport, even after scrollIntoViewIfNeeded. */
async function visibleParagraphDropPoint(target: ReturnType<Page["locator"]>): Promise<{ x: number; y: number }> {
  await target.scrollIntoViewIfNeeded();
  return target.evaluate(element => {
    const paragraph = element.getBoundingClientRect();
    const scroller = element.closest<HTMLElement>(".editor-canvas")!;
    const viewport = scroller.getBoundingClientRect();
    const left = Math.max(0, paragraph.left, viewport.left + scroller.clientLeft);
    const right = Math.min(innerWidth, paragraph.right, viewport.left + scroller.clientLeft + scroller.clientWidth);
    const top = Math.max(0, paragraph.top, viewport.top + scroller.clientTop);
    const bottom = Math.min(innerHeight, paragraph.bottom, viewport.top + scroller.clientTop + scroller.clientHeight);
    if (right - left < 8 || bottom <= top) throw new Error("NO_VISIBLE_PARAGRAPH_DROP_TARGET");
    const y = (top + bottom) / 2;
    for (const x of [right - 4, (left + right) / 2, left + 4]) {
      const hit = document.elementFromPoint(x, y);
      const caret = document.caretRangeFromPoint(x, y);
      if (hit && element.contains(hit) && caret && element.contains(caret.startContainer)) return { x, y };
    }
    throw new Error("PARAGRAPH_DROP_TARGET_IS_COVERED_OR_HAS_NO_CARET");
  });
}

test("dragging a card lands it where it is dropped, on the page and on a whiteboard, in the real app", async ({}, testInfo) => {
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Run pnpm run electron:build first");
  test.skip(!devUrl && !existsSync(path.join(APP_ROOT, "out/index.html")), "Start a private dev server or build the renderer");
  const userData = mkdtempSync(path.join(tmpdir(), "sigma-pocket-drag-"));
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  env.SIGMA_STUDIO_USER_DATA_DIR = userData;
  delete env.ELECTRON_RUN_AS_NODE;
  if (devUrl) env.SIGMA_STUDIO_DEV_SERVER_URL = devUrl;
  const app = await electron.launch({ args: [APP_ROOT, `--user-data-dir=${userData}`], cwd: APP_ROOT, env });
  try {
    const page = await prepare(app);
    const created = await page.evaluate((document) => window.desktopAPI!.storage.createFileFromDocument({ document }), sourceDocument());
    await openMaterial(page, created.file.fileId);
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="body_carried"]')).toBeVisible();
    const cards = () => page.locator("[data-pocket-item] button[data-kind]");

    await selectBody(page, "body_carried", 0, CARRIED_TEXT.length);
    await page.keyboard.press("ControlOrMeta+Shift+KeyC");
    await grabShapeFromBody(page, page.locator('[data-overlay-shape-id="shape_pocket"]').first());
    await page.keyboard.press("ControlOrMeta+Shift+KeyC");
    await expect(cards()).toHaveCount(2);

    // 本文の「ポケットにだけ置く文章」の頭 (左端) へ文章のカードを落とす。
    // 図形を掴んだまま (図形のレイヤーが本文を覆っている最中) でも、落とした位置へ入る。
    const target = page.locator('.text-flow-editor [data-sigma-doc-id="body_pocket_only"]').first();
    const targetBox = (await target.boundingBox())!;
    await dragCardTo(page, cards().nth(0), targetBox.x + 2, targetBox.y + targetBox.height / 2);
    await expect(target).toContainText(CARRIED_TEXT);
    const droppedText = (await target.innerText()).replace(/\s+/g, "");
    expect(droppedText.indexOf(CARRIED_TEXT)).toBeLessThan(droppedText.indexOf(POCKET_ONLY_TEXT));
    await page.screenshot({ path: testInfo.outputPath("pocket-drop-body.png") });
    await page.keyboard.press("ControlOrMeta+KeyZ");
    await expect(target).not.toContainText(CARRIED_TEXT);
    await page.keyboard.press("ControlOrMeta+Shift+KeyZ");
    await expect(target).toContainText(CARRIED_TEXT);

    // 紙面の空白へ図形のカードを落とす: ポインタの位置が図形の中心になる。
    const paperTarget = { x: targetBox.x + targetBox.width / 2, y: targetBox.y + 220 };
    const shapesBefore = await page.locator(".overlay-shape").count();
    await dragCardTo(page, cards().nth(1), paperTarget.x, paperTarget.y);
    await expect.poll(() => page.locator(".overlay-shape").count()).toBeGreaterThan(shapesBefore);
    const pasted = (await page.locator('.overlay-shape:not([data-overlay-shape-id="shape_pocket"])').last().boundingBox())!;
    expect(Math.abs(pasted.x + pasted.width / 2 - paperTarget.x)).toBeLessThanOrEqual(8);
    expect(Math.abs(pasted.y + pasted.height / 2 - paperTarget.y)).toBeLessThanOrEqual(8);
    await page.keyboard.press("ControlOrMeta+KeyZ");
    await expect(page.locator(".overlay-shape")).toHaveCount(shapesBefore);
    await page.keyboard.press("ControlOrMeta+Shift+KeyZ");
    await expect(page.locator(".overlay-shape")).toHaveCount(shapesBefore + 1);

    // 保存された結果: 落とした文章が、落とした位置 (文章の前) のまま、図形も 2 つになって教材に入っている。
    const savedSource = () => page.evaluate((fileId) => window.desktopAPI!.storage.loadDocument(fileId), created.file.fileId);
    await expect.poll(async () => JSON.stringify((await savedSource())?.content ?? []).includes(`${CARRIED_TEXT}${POCKET_ONLY_TEXT}`)).toBe(true);
    await expect.poll(async () => (await savedSource())?.pageLayout?.overlay?.overlaySnapshot?.shapes.length ?? 0).toBe(2);

    // ホワイトボード: 本文のコピーは文章の図形 (オーバーレイ) として、落とした位置に置かれる。
    // (新規のホワイトボードのタブは、普通の貼り付けでも変更前から保存されないので、ここでは画面の結果だけを見る。
    //  図形の保存・読み込みの往復は clipboard-overlay-payload.test.ts がスキーマ検証で担保している。)
    const box = await target.boundingBox();
    await page.mouse.click(box!.x + box!.width - 8, box!.y + box!.height / 2);
    await expect(page.locator(".page-mode").first()).toHaveAttribute("data-overlay-editing", "false");
    await page.getByRole("button", { name: "新規教材" }).hover();
    await page.getByRole("menuitem", { name: "ホワイトボード", exact: true }).click();
    await page.getByRole("dialog", { name: /を作成しました$/ }).getByRole("button", { name: "閉じる" }).click();
    await expect(page.locator(".whiteboard-page-canvas")).toBeVisible();
    await expect(cards()).toHaveCount(2);

    const viewport = (await page.locator(".whiteboard-page-canvas").boundingBox())!;
    const drop = { x: viewport.x + 420, y: viewport.y + 280 };
    await dragCardTo(page, cards().nth(0), drop.x, drop.y);
    const textShape = page.locator(".overlay-shape", { hasText: CARRIED_TEXT });
    await expect(textShape).toHaveCount(1);
    const textBox = (await textShape.first().boundingBox())!;
    expect(Math.abs(textBox.x + textBox.width / 2 - drop.x)).toBeLessThanOrEqual(8);
    expect(textBox.y).toBeLessThanOrEqual(drop.y);
    expect(textBox.y + textBox.height).toBeGreaterThanOrEqual(drop.y);
    await page.keyboard.press("ControlOrMeta+KeyZ");
    await expect(textShape).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+Shift+KeyZ");
    await expect(textShape).toHaveCount(1);

    // クリックでの挿入は、見えている範囲に文章の図形を置く。
    await page.mouse.click(viewport.x + 60, viewport.y + viewport.height - 60);
    await cards().nth(0).click();
    await expect(textShape).toHaveCount(2);
    await dragCardTo(page, cards().nth(1), viewport.x + 700, viewport.y + 420);
    await expect.poll(() => page.locator(".overlay-shape").count()).toBe(3);
    await page.screenshot({ path: testInfo.outputPath("pocket-whiteboard.png") });
  } finally {
    await closeApp(app);
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("the selected part flies into the pocket, and the closed pocket is a chip at the top centre, in the real app", async ({}, testInfo) => {
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Run pnpm run electron:build first");
  test.skip(!devUrl && !existsSync(path.join(APP_ROOT, "out/index.html")), "Start a private dev server or build the renderer");
  const userData = mkdtempSync(path.join(tmpdir(), "sigma-pocket-fly-"));
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  env.SIGMA_STUDIO_USER_DATA_DIR = userData;
  delete env.ELECTRON_RUN_AS_NODE;
  if (devUrl) env.SIGMA_STUDIO_DEV_SERVER_URL = devUrl;
  const app = await electron.launch({ args: [APP_ROOT, `--user-data-dir=${userData}`], cwd: APP_ROOT, env });
  try {
    const page = await prepare(app);
    const created = await page.evaluate((document) => window.desktopAPI!.storage.createFileFromDocument({ document }), sourceDocument());
    await openMaterial(page, created.file.fileId);
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="body_carried"]')).toBeVisible();
    const cards = () => page.locator("[data-pocket-item] button[data-kind]");

    await selectBody(page, "body_carried", 0, CARRIED_TEXT.length);
    // 入れると、ポケットが上から開く。高さが途中の値を通って 88px になる (一瞬で切り替わらない)。
    await page.evaluate(() => {
      const heights: number[] = [];
      (window as unknown as { __pocketHeights: number[] }).__pocketHeights = heights;
      // 開き切って少し経つまで記録する (クリックまでの間も、上限までは待つ)。
      let settled = 0;
      const tick = () => {
        const height = document.querySelector("[data-pocket-root]")?.getBoundingClientRect().height ?? 0;
        heights.push(height);
        settled = height === 88 ? settled + 1 : 0;
        if (settled < 10 && heights.length < 1200) window.requestAnimationFrame(tick);
      };
      window.requestAnimationFrame(tick);
    });
    await page.getByRole("button", { name: "ポケットに追加" }).click();

    // 選んでいた部分が、ポケットのカードへ飛んでいく。飛ぶ間は本物のカードは隠れ、着くと現れる。
    const flyer = page.locator("[data-pocket-flyer]");
    await expect(flyer).toBeVisible();
    await expect(cards().first()).toHaveAttribute("data-flying", "true");
    await page.screenshot({ path: testInfo.outputPath("pocket-flying.png") });
    await expect(flyer).toHaveCount(0);
    await expect(cards().first()).not.toHaveAttribute("data-flying", "true");
    const heights = await page.evaluate(() => (window as unknown as { __pocketHeights: number[] }).__pocketHeights);
    expect(heights.some((height) => height > 8 && height < 80)).toBe(true);
    expect(heights[heights.length - 1]).toBe(88);

    // 畳むと、上部の真ん中にチップが出たままになる (マウスを上部へ持っていかなくても見える)。
    await page.locator("[data-pocket-root]").getByRole("button", { name: "ポケットを閉じる" }).click();
    const handle = page.locator("[data-pocket-root]").getByRole("button", { name: /ポケット 1件/ });
    const opacity = () => handle.evaluate((element) => parseFloat(getComputedStyle(element).opacity));
    const bar = (await page.locator("[data-pocket-root]").boundingBox())!;
    await page.mouse.move(700, bar.y + 300);
    await expect.poll(opacity).toBe(1);
    await page.waitForTimeout(500);
    expect(await opacity()).toBe(1);
    const chip = (await handle.boundingBox())!;
    const width = await page.evaluate(() => window.innerWidth);
    expect(Math.abs(chip.x + chip.width / 2 - width / 2)).toBeLessThanOrEqual(2);
    await page.screenshot({ path: testInfo.outputPath("pocket-closed-chip.png") });
    await handle.click();
    await expect(cards()).toHaveCount(1);
  } finally {
    await closeApp(app);
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("text copied across blocks pastes onto a new whiteboard as one text shape, through the real clipboard", async ({}, testInfo) => {
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Run pnpm run electron:build first");
  test.skip(!devUrl && !existsSync(path.join(APP_ROOT, "out/index.html")), "Start a private dev server or build the renderer");
  const userData = mkdtempSync(path.join(tmpdir(), "sigma-wb-paste-"));
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  env.SIGMA_STUDIO_USER_DATA_DIR = userData;
  delete env.ELECTRON_RUN_AS_NODE;
  if (devUrl) env.SIGMA_STUDIO_DEV_SERVER_URL = devUrl;
  const app = await electron.launch({ args: [APP_ROOT, `--user-data-dir=${userData}`], cwd: APP_ROOT, env });
  // OS のクリップボードを実際に使うので、終わったら元の文字へ戻す。
  const clipboardBefore = await app.evaluate(({ clipboard }) => clipboard.readText());
  try {
    const page = await prepare(app);
    const created = await page.evaluate((document) => window.desktopAPI!.storage.createFileFromDocument({ document }), sourceDocument());
    await openMaterial(page, created.file.fileId);
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="body_carried"]')).toBeVisible();

    // 2 つのブロックにまたがる範囲を選んで、ふつうにコピーする。
    await page.evaluate(() => {
      const first = document.querySelector('[data-sigma-doc-id="body_carried"]')!;
      const second = document.querySelector('[data-sigma-doc-id="body_pocket_only"]')!;
      first.closest<HTMLElement>(".ProseMirror")!.focus();
      const start = document.createTreeWalker(first, NodeFilter.SHOW_TEXT).nextNode()!;
      const end = document.createTreeWalker(second, NodeFilter.SHOW_TEXT).nextNode()!;
      const range = document.createRange();
      range.setStart(start, 0);
      range.setEnd(end, end.textContent!.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await page.keyboard.press("ControlOrMeta+C");

    await page.getByRole("button", { name: "新規教材" }).hover();
    await page.getByRole("menuitem", { name: "ホワイトボード", exact: true }).click();
    await page.getByRole("dialog", { name: /を作成しました$/ }).getByRole("button", { name: "閉じる" }).click();
    const canvas = page.locator(".whiteboard-page-canvas");
    await expect(canvas).toBeVisible();
    const viewport = (await canvas.boundingBox())!;
    await page.mouse.click(viewport.x + 80, viewport.y + viewport.height - 80);
    await expect(page.locator(".overlay-shape")).toHaveCount(0);

    await page.keyboard.press("ControlOrMeta+V");

    // 本文は貼る場所が無いので、テキスト部分が文章の図形 1 つになり、見えている範囲の中央に置かれる。
    const shape = page.locator(".overlay-shape", { hasText: CARRIED_TEXT });
    await expect(shape).toHaveCount(1);
    await expect(shape.first()).toContainText(POCKET_ONLY_TEXT);
    const box = (await shape.first().boundingBox())!;
    expect(Math.abs(box.x + box.width / 2 - (viewport.x + viewport.width / 2))).toBeLessThanOrEqual(40);
    expect(Math.abs(box.y + box.height / 2 - (viewport.y + viewport.height / 2))).toBeLessThanOrEqual(60);
    await page.screenshot({ path: testInfo.outputPath("whiteboard-body-paste.png") });

    // パンとズームのあと (原点より左上の負の座標を見ている) でも、見えている場所へ貼られる。
    // 紙の範囲へ押し戻すと、画面の外へ出て、貼れたのに何も見えなくなる。
    await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2);
    await page.mouse.wheel(-1500, -900);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, 200);
    await page.keyboard.up("Control");
    await expect.poll(() => canvas.evaluate((element) => parseFloat(getComputedStyle(element).getPropertyValue("--whiteboard-pan-x")))).toBeGreaterThan(500);
    await page.mouse.click(viewport.x + 60, viewport.y + viewport.height - 60);

    await page.keyboard.press("ControlOrMeta+V");

    await expect(page.locator(".overlay-shape", { hasText: CARRIED_TEXT })).toHaveCount(2);
    const panned = await page.locator(".overlay-shape", { hasText: CARRIED_TEXT }).evaluateAll((elements) => elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom };
    }));
    const inView = panned.filter((rect) => rect.x >= viewport.x - 1 && rect.y >= viewport.y - 1
      && rect.right <= viewport.x + viewport.width + 1 && rect.bottom <= viewport.y + viewport.height + 1);
    // 最初に貼った 1 つはパンで画面の外へ出ている。あとから貼った 1 つだけが、見えている範囲にある。
    expect(inView).toHaveLength(1);
    await page.screenshot({ path: testInfo.outputPath("whiteboard-body-paste-panned.png") });
  } finally {
    await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), clipboardBefore).catch(() => undefined);
    await closeApp(app);
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("a pocket body drop containing a problem is one undo step and survives redo and reload", async ({}, testInfo) => {
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Run pnpm run electron:build first");
  test.skip(!devUrl && !existsSync(path.join(APP_ROOT, "out/index.html")), "Start a private dev server or build the renderer");
  const userData = mkdtempSync(path.join(tmpdir(), "sigma-pocket-body-undo-"));
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  env.SIGMA_STUDIO_USER_DATA_DIR = userData;
  delete env.ELECTRON_RUN_AS_NODE;
  if (devUrl) env.SIGMA_STUDIO_DEV_SERVER_URL = devUrl;
  const app = await electron.launch({ args: [APP_ROOT, `--user-data-dir=${userData}`], cwd: APP_ROOT, env });
  try {
    const page = await prepare(app);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1400, 1200));
    const source = sourceDocument();
    source.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [] } };
    source.content = [
      { type: "paragraph", id: "p_before", children: [{ type: "text", text: "問題の前の段落です。" }] },
      {
        type: "problem", id: "problem_source", tags: [], lead: [], hints: [],
        prompt: [{ type: "paragraph", id: "problem_prompt", children: [{ type: "text", text: "問題文です。" }] }],
        solution: [{ type: "paragraph", id: "problem_solution", children: [{ type: "text", text: "解答です。" }] }],
      },
      { type: "paragraph", id: "p_after", children: [{ type: "text", text: "問題の後の段落です。" }] },
      { type: "paragraph", id: "p_target", children: [{ type: "text", text: "貼り付け先です。" }] },
    ];
    const created = await page.evaluate((document) => window.desktopAPI!.storage.createFileFromDocument({ document }), source);
    await openMaterial(page, created.file.fileId);
    const before = page.locator('.text-flow-editor [data-sigma-doc-id="p_before"]').first();
    await expect(before).toBeVisible();
    await before.click();
    await page.keyboard.press("ControlOrMeta+KeyA");
    await page.keyboard.press("ControlOrMeta+Shift+KeyC");
    const card = page.locator("[data-pocket-item] button[data-kind]").first();
    await expect(card).toHaveAttribute("data-kind", "blocks");
    await expect(card).toContainText("問題文です。");
    await expect(page.locator("[data-pocket-flyer]")).toHaveCount(0);
    const saved = () => page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), created.file.fileId);
    const original = (await saved())!.content;
    const target = page.locator('.text-flow-editor [data-sigma-doc-id="p_target"]').first();
    const drop = await visibleParagraphDropPoint(target);
    await dragCardTo(page, card, drop.x, drop.y);
    await expect.poll(async () => (await saved())!.content.filter(block => block.type === "problem").length).toBe(2);
    const inserted = (await saved())!.content;
    await page.screenshot({ path: testInfo.outputPath("problem-drop.png") });
    await page.keyboard.press("ControlOrMeta+KeyZ");
    await expect.poll(async () => (await saved())!.content).toEqual(original);
    await page.keyboard.press("ControlOrMeta+Shift+KeyZ");
    await expect.poll(async () => (await saved())!.content).toEqual(inserted);
    await page.reload();
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="p_before"]').first()).toBeVisible();
    expect((await saved())!.content).toEqual(inserted);
  } finally {
    await closeApp(app);
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("a pocket body drop into an empty paragraph is one undo step", async ({}, testInfo) => {
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Run pnpm run electron:build first");
  test.skip(!devUrl && !existsSync(path.join(APP_ROOT, "out/index.html")), "Start a private dev server or build the renderer");
  const userData = mkdtempSync(path.join(tmpdir(), "sigma-pocket-body-undo-"));
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  env.SIGMA_STUDIO_USER_DATA_DIR = userData;
  delete env.ELECTRON_RUN_AS_NODE;
  if (devUrl) env.SIGMA_STUDIO_DEV_SERVER_URL = devUrl;
  const app = await electron.launch({ args: [APP_ROOT, `--user-data-dir=${userData}`], cwd: APP_ROOT, env });
  try {
    const page = await prepare(app);
    await (await app.browserWindow(page)).evaluate(win => win.setContentSize(900, 600));
    const source = sourceDocument();
    source.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [] } };
    source.content = [
      { type: "paragraph", id: "p_before", children: [{ type: "text", text: "数式と文章" }, { type: "mathInline", id: "m", tex: "x^2+1", display: "inline", semanticRole: "expression" }] },
      { type: "paragraph", id: "p_target", children: [] },
    ];
    const created = await page.evaluate((document) => window.desktopAPI!.storage.createFileFromDocument({ document }), source);
    await openMaterial(page, created.file.fileId);
    await selectUiOption(page.getByRole("combobox", { name: "ズーム", exact: true }).first(), "200");
    const before = page.locator('.text-flow-editor [data-sigma-doc-id="p_before"]').first();
    await expect(before).toBeVisible();
    await before.click();
    await page.keyboard.press("ControlOrMeta+KeyA");
    await page.keyboard.press("ControlOrMeta+Shift+KeyC");
    const card = page.locator("[data-pocket-item] button[data-kind]").first();
    await expect(card).toHaveAttribute("data-kind", "blocks");
    await expect(card).toContainText("数式と文章");
    // 開く途中の紙面の座標を採ると、ドロップまでに空行が移動して外れる。
    await expect.poll(() => page.locator("[data-pocket-root]").evaluate(element => element.getBoundingClientRect().height)).toBe(88);
    await expect(page.locator("[data-pocket-flyer]")).toHaveCount(0);
    const saved = () => page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), created.file.fileId);
    const original = (await saved())!.content;
    const target = page.locator('.text-flow-editor [data-sigma-doc-id="p_target"]').first();
    const point = await visibleParagraphDropPoint(target);
    const dropDiagnostics = () => page.evaluate(point => {
      const target = document.querySelector('.text-flow-editor [data-sigma-doc-id="p_target"]');
      const hit = document.elementFromPoint(point.x, point.y);
      return { point, viewport: { w: innerWidth, h: innerHeight }, box: target?.getBoundingClientRect().toJSON() ?? null, hit: hit?.closest('[data-sigma-doc-id]')?.getAttribute('data-sigma-doc-id') ?? hit?.tagName ?? null, fonts: document.fonts.status };
    }, point);
    await testInfo.attach("empty-drop-before", { body: JSON.stringify(await dropDiagnostics()), contentType: "text/plain" });
    await page.screenshot({ path: testInfo.outputPath("empty-drop-before.png") });
    await dragCardTo(page, card, point.x, point.y);
    await testInfo.attach("empty-drop-after", { body: JSON.stringify(await dropDiagnostics()), contentType: "text/plain" });
    await expect.poll(async () => JSON.stringify((await saved())!.content).split("数式と文章").length).toBe(3);
    const inserted = (await saved())!.content;
    await page.screenshot({ path: testInfo.outputPath("empty-drop.png") });
    await page.keyboard.press("ControlOrMeta+KeyZ");
    await expect.poll(async () => (await saved())!.content).toEqual(original);
    await page.keyboard.press("ControlOrMeta+Shift+KeyZ");
    await expect.poll(async () => (await saved())!.content).toEqual(inserted);
    await page.reload();
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="p_before"]').first()).toBeVisible();
    expect((await saved())!.content).toEqual(inserted);
  } finally {
    await closeApp(app);
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("consecutive pocket body drops are separately undoable", async () => {
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Run pnpm run electron:build first");
  test.skip(!devUrl && !existsSync(path.join(APP_ROOT, "out/index.html")), "Start a private dev server or build the renderer");
  const userData = mkdtempSync(path.join(tmpdir(), "sigma-pocket-repeat-"));
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  env.SIGMA_STUDIO_USER_DATA_DIR = userData;
  delete env.ELECTRON_RUN_AS_NODE;
  if (devUrl) env.SIGMA_STUDIO_DEV_SERVER_URL = devUrl;
  const app = await electron.launch({ args: [APP_ROOT, `--user-data-dir=${userData}`], cwd: APP_ROOT, env });
  try {
    const page = await prepare(app);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const source = sourceDocument();
    source.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [] } };
    const created = await page.evaluate((document) => window.desktopAPI!.storage.createFileFromDocument({ document }), source);
    const savedText = () => page.evaluate(async (id) => JSON.stringify((await window.desktopAPI!.storage.loadDocument(id))!.content), created.file.fileId);
    await openMaterial(page, created.file.fileId);
    await expect(page.locator('[data-sigma-doc-id="body_carried"]').first()).toBeVisible();
    await selectBody(page, "body_carried", 0, CARRIED_TEXT.length);
    await page.keyboard.press("ControlOrMeta+Shift+KeyC");
    const card = page.locator("[data-pocket-item] button[data-kind]").first();
    await expect(card).toBeVisible();
    await expect.poll(() => page.locator("[data-pocket-root]").evaluate(element => element.getBoundingClientRect().height)).toBe(88);
    const target = page.locator('.text-flow-editor [data-sigma-doc-id="body_pocket_only"]').first();
    await card.click({ trial: true });
    const box = (await target.boundingBox())!;
    for (let count = 0; count < 2; count++) {
      await dragCardTo(page, card, box.x + 2, box.y + box.height / 2);
      await expect(target).toContainText(CARRIED_TEXT.repeat(count + 1));
    }
    await page.keyboard.press("ControlOrMeta+KeyZ");
    await expect(target).toContainText(CARRIED_TEXT);
    await expect(target).not.toContainText(CARRIED_TEXT.repeat(2));
    await page.keyboard.press("ControlOrMeta+KeyZ");
    await expect(target).not.toContainText(CARRIED_TEXT);
    await expect.poll(async () => (await savedText()).split(CARRIED_TEXT).length).toBe(2);
    await page.keyboard.press("ControlOrMeta+Shift+KeyZ");
    await expect(target).toContainText(CARRIED_TEXT);
    await expect(target).not.toContainText(CARRIED_TEXT.repeat(2));
    await page.keyboard.press("ControlOrMeta+Shift+KeyZ");
    await expect(target).toContainText(CARRIED_TEXT.repeat(2));
    await expect.poll(async () => (await savedText()).split(CARRIED_TEXT).length).toBe(4);
    await page.keyboard.press("ControlOrMeta+KeyZ");
    await expect(target).not.toContainText(CARRIED_TEXT.repeat(2));
    await expect.poll(async () => (await savedText()).split(CARRIED_TEXT).length).toBe(3);
    await page.reload();
    await expect(target).toContainText(CARRIED_TEXT);
    await expect(target).not.toContainText(CARRIED_TEXT.repeat(2));
  } finally {
    await closeApp(app);
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("table pocket copies remain independent through editing, repeated insertion, undo and reload", async ({}, testInfo) => {
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Run pnpm run electron:build first");
  test.skip(!devUrl && !existsSync(path.join(APP_ROOT, "out/index.html")), "Start a private dev server or build the renderer");
  const userData = mkdtempSync(path.join(tmpdir(), "sigma-pocket-table-"));
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  env.SIGMA_STUDIO_USER_DATA_DIR = userData;
  delete env.ELECTRON_RUN_AS_NODE;
  if (devUrl) env.SIGMA_STUDIO_DEV_SERVER_URL = devUrl;
  const app = await electron.launch({ args: [APP_ROOT, `--user-data-dir=${userData}`], cwd: APP_ROOT, env });
  try {
    const page = await prepare(app);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const source = sourceDocument();
    source.pageLayout!.overlay!.overlaySnapshot!.shapes = [{
      id: "table_source", type: "tableShape", x: 100, y: 320, rotation: 0,
      props: createTableShapeProps("plain"),
    }];
    const created = await page.evaluate(document => window.desktopAPI!.storage.createFileFromDocument({ document }), source);
    await openMaterial(page, created.file.fileId);
    await expect(page.locator('[data-sigma-doc-id="body_carried"]').first()).toBeVisible();
    await grabShapeFromBody(page, page.locator('[data-overlay-shape-id="table_source"]').first());
    await page.keyboard.press("ControlOrMeta+Shift+KeyC");
    const card = page.locator("[data-pocket-item] button[data-kind]").first();
    await expect(card).toHaveAttribute("data-kind", "shapes");
    await expect(card.locator("img")).toBeVisible();
    // ポケットを開いてもセルの編集が続く。カードの挿入はその編集面に奪われてはいけない。
    const originalTable = page.locator('[data-overlay-shape-id="table_source"] .overlay-table-shape');
    await originalTable.dblclick();
    const cell = originalTable.locator('[contenteditable="true"]').first();
    await expect(cell).toBeVisible();
    await cell.click();
    await page.keyboard.type("original edited");
    const saved = () => page.evaluate(id => window.desktopAPI!.storage.loadDocument(id), created.file.fileId);
    const tables = async () => (await saved())!.pageLayout!.overlay!.overlaySnapshot!.shapes.filter(shape => shape.type === "tableShape");
    for (let count = 2; count <= 3; count++) {
      await card.click();
      await expect.poll(async () => (await tables()).length).toBe(count);
    }
    const insertedTables = await tables();
    expect(JSON.stringify(insertedTables.find(table => table.id === "table_source"))).toContain("original edited");
    const copies = insertedTables.filter(table => table.id !== "table_source");
    expect(JSON.stringify(copies)).not.toContain("original edited");
    const rowIds = insertedTables.flatMap(table => table.props.table.rows.map(row => row.id));
    expect(new Set(rowIds).size).toBe(rowIds.length);
    await page.keyboard.press("ControlOrMeta+KeyZ");
    await expect.poll(async () => (await tables()).length).toBe(2);
    await page.keyboard.press("ControlOrMeta+Shift+KeyZ");
    await expect.poll(async () => (await tables()).length).toBe(3);
    expect(errors).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath("table-pocket.png") });
    await page.reload();
    await expect(page.locator('[data-sigma-doc-id="body_carried"]').first()).toBeVisible();
    expect(await tables()).toHaveLength(3);
    expect(await tables()).toEqual(insertedTables);
    expect(errors).toEqual([]);
  } finally {
    await closeApp(app);
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

for (const [rows, columns] of [[3, 3], [12, 8]]) {
  test(`a ${rows}x${columns} pocket table with customised inner borders saves immediately and survives an app restart`, async ({}, testInfo) => {
    test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Run pnpm run electron:build first");
    test.skip(!devUrl && !existsSync(path.join(APP_ROOT, "out/index.html")), "Start a private dev server or build the renderer");
    const userData = mkdtempSync(path.join(tmpdir(), "sigma-pocket-table-borders-"));
    const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
    env.SIGMA_STUDIO_USER_DATA_DIR = userData;
    delete env.ELECTRON_RUN_AS_NODE;
    if (devUrl) env.SIGMA_STUDIO_DEV_SERVER_URL = devUrl;
    const launch = () => electron.launch({ args: [APP_ROOT, `--user-data-dir=${userData}`], cwd: APP_ROOT, env });
    let app = await launch();
    const diagnostics: string[] = [];
    const browserWarnings: string[] = [];
    try {
      let page = await prepare(app);
      // Match the constrained desktop viewport reported by the Windows CI runner.
      await (await app.browserWindow(page)).evaluate(win => win.setContentSize(1008, 655));
      page.on("pageerror", error => diagnostics.push(`pageerror: ${error.message}`));
      page.on("console", message => {
        if (message.type() !== "error") return;
        const text = message.text();
        // Chromium reports its unsupported CSP directive as a console error on static startup.
        // Record that exact browser warning separately; every other error still fails the test.
        if (text === "Unrecognized Content-Security-Policy directive 'webrtc'.") {
          browserWarnings.push(text);
        } else {
          diagnostics.push(text);
        }
      });
      const source = sourceDocument();
      const props = { ...createTableShapeProps("plain", columns * 64, rows * 32 + 2), table: createPlainTableSpec(rows, columns) };
      props.table.grid.lineOverrides = [
        { axis: "horizontal", beforeRowId: props.table.rows[1].id, style: { borderWidth: 2, borderStyle: "double" } },
        { axis: "vertical", beforeColumnId: props.table.columns[1].id, style: { visible: false } },
        { axis: "horizontal", edge: "bottom", style: { borderColor: "#cc0000" } },
      ];
      props.table.cells[0].content = [{ type: "paragraph", id: "pocket_table_cell_text", children: [
        { type: "text", text: "表の見出し" },
        { type: "mathInline", id: "pocket_table_cell_math", tex: "\\frac{1}{2}", display: "inline" },
      ] }];
      source.pageLayout!.overlay!.overlaySnapshot!.shapes = [{
        id: "table_borders_source", type: "tableShape", x: 100, y: 320, rotation: 0, props,
      }];
      const created = await page.evaluate(document => window.desktopAPI!.storage.createFileFromDocument({ document }), source);
      await openMaterial(page, created.file.fileId);
      await grabShapeFromBody(page, page.locator('[data-overlay-shape-id="table_borders_source"]').first());
      await page.keyboard.press("ControlOrMeta+Shift+KeyC");
      const card = () => page.locator("[data-pocket-item] button[data-kind]").first();
      await expect(card()).toHaveAttribute("data-kind", "shapes");
      const tables = () => page.evaluate(async id => (await window.desktopAPI!.storage.loadDocument(id))!
        .pageLayout!.overlay!.overlaySnapshot!.shapes.filter(shape => shape.type === "tableShape"), created.file.fileId);
      await card().click();
      await page.keyboard.press("ControlOrMeta+KeyS");
      await expect(page.locator('.overlay-table-shape')).toHaveCount(2);
      await expect.poll(async () => (await tables()).length).toBe(2);
      // A second insertion through drag uses the same copy path and must keep the UI responsive.
      const drop = await visiblePaperDropPoint(page);
      await dragCardTo(page, card(), drop.x, drop.y);
      await page.keyboard.press("ControlOrMeta+KeyS");
      await expect.poll(async () => (await tables()).length).toBe(3);
      await expect(page.locator('.overlay-table-shape')).toHaveCount(3);
      await page.keyboard.press("ControlOrMeta+KeyZ");
      await expect.poll(async () => (await tables()).length).toBe(2);
      await page.keyboard.press("ControlOrMeta+Shift+KeyZ");
      await expect.poll(async () => (await tables()).length).toBe(3);
      const persisted = await tables();
      for (const table of persisted) {
        expect(table.props.table.grid.lineOverrides).toEqual([
          { axis: "horizontal", beforeRowId: table.props.table.rows[1].id, style: { borderWidth: 2, borderStyle: "double" } },
          { axis: "vertical", beforeColumnId: table.props.table.columns[1].id, style: { visible: false } },
          { axis: "horizontal", edge: "bottom", style: { borderColor: "#cc0000" } },
        ]);
        expect(JSON.stringify(table)).toContain("表の見出し");
        expect(JSON.stringify(table)).toContain("\\\\frac{1}{2}");
      }
      await page.screenshot({ path: testInfo.outputPath("pocket-table-custom-borders.png") });
      // Reuse this same card in another material, and verify that neither file loses a table.
      await page.getByRole("button", { name: "新規教材", exact: true }).click();
      await page.getByRole("dialog", { name: /を作成しました$/ }).getByRole("button", { name: "閉じる" }).click();
      const targetDrop = await visiblePaperDropPoint(page);
      await dragCardTo(page, card(), targetDrop.x, targetDrop.y);
      await page.keyboard.press("ControlOrMeta+KeyS");
      await expect(page.locator('.overlay-table-shape')).toHaveCount(1);
      const carrier = () => page.evaluate(async sourceId => {
        for (const file of await window.desktopAPI!.storage.listFiles()) {
          if (file.fileId === sourceId) continue;
          const document = await window.desktopAPI!.storage.loadDocument(file.fileId);
          if (JSON.stringify(document).includes("表の見出し")) return document;
        }
        return null;
      }, created.file.fileId);
      await expect.poll(async () => (await carrier())?.pageLayout?.overlay?.overlaySnapshot?.shapes.length).toBe(1);
      const persistedCarrier = await carrier();
      expect(await tables()).toEqual(persisted);
      expect(diagnostics).toEqual([]);
      await closeApp(app);
      app = await launch();
      page = await prepare(app);
      expect(await tables()).toEqual(persisted);
      // Opening now connects a page-fixed table to the body. Everything except that
      // anchor and save timestamps must still survive the restart unchanged.
      const targetShapeId = persistedCarrier!.pageLayout!.overlay!.overlaySnapshot!.shapes[0].id;
      await expect.poll(async () => (await carrier())?.pageLayout?.overlay?.overlaySnapshot?.shapes[0].anchor?.type).toBe("block");
      const reopened = (await carrier())!;
      const shape = reopened.pageLayout!.overlay!.overlaySnapshot!.shapes[0];
      expect(shape.anchor).toMatchObject({ type: "block", blockId: persistedCarrier!.content[0].id });
      const expected = structuredClone(persistedCarrier!);
      expected.pageLayout!.overlay!.overlaySnapshot!.shapes[0].anchor = shape.anchor;
      expected.pageLayout!.overlay!.updatedAt = reopened.pageLayout!.overlay!.updatedAt;
      expect(comparableDocumentValue(reopened)).toEqual(comparableDocumentValue(expected));
      // A second open must keep the established anchor, table geometry and content.
      await closeApp(app);
      app = await launch();
      page = await prepare(app);
      expect(comparableDocumentValue((await carrier())!)).toEqual(comparableDocumentValue(reopened));
      expect(await tables()).toEqual(persisted);
      await expect(page.locator(`[data-overlay-shape-id="${targetShapeId}"]`).first()).toBeVisible();
    } finally {
      await testInfo.attach("pocket-table-save-diagnostics", { body: diagnostics.join("\n"), contentType: "text/plain" });
      if (browserWarnings.length > 0) {
        await testInfo.attach("pocket-browser-warnings", { body: browserWarnings.join("\n"), contentType: "text/plain" });
      }
      await closeApp(app);
      rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
}

test("pocket shape cards follow focus between persistent split panes and keep the other document unchanged", async () => {
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-pocket-split-"));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  if (devUrl) env.SIGMA_STUDIO_DEV_SERVER_URL = devUrl;
  const app = await electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env });
  try {
    const page = await prepare(app);
    const source = sourceDocument();
    source.metadata.title = "ポケット左";
    const target = sourceDocument();
    target.docId = "pocket_right";
    target.metadata.title = "ポケット右";
    target.content[0].id = "pocket_right_body";
    target.pageLayout!.overlay!.overlaySnapshot!.shapes = [];
    const ids = await page.evaluate(async documents => {
      const files = [];
      for (const document of documents) files.push((await window.desktopAPI!.storage.createFileFromDocument({ document })).file.fileId);
      return files;
    }, [source, target]);
    await openMaterials(page, ids);
    const shape = page.locator('[data-overlay-shape-id="shape_pocket"]').first();
    await expect(shape).toBeVisible();
    await grabShapeFromBody(page, shape);
    await page.keyboard.press("ControlOrMeta+Shift+KeyC");
    const card = page.locator("[data-pocket-item] button[data-kind]").first();
    await expect(card).toBeVisible();
    await page.getByRole("tab", { name: "ポケット右", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "右に並べて開く" }).click();
    await expect(page.locator(".workspace-tab-group")).toHaveCount(2);
    const left = page.locator('.workspace-tab-group').filter({ has: page.locator('[data-sigma-doc-id="body_carried"]') });
    const right = page.locator('.workspace-tab-group').filter({ has: page.locator('[data-sigma-doc-id="pocket_right_body"]') });
    const counts = () => page.evaluate(async ids => Promise.all(ids.map(async id =>
      (await window.desktopAPI!.storage.loadDocument(id))?.pageLayout?.overlay?.overlaySnapshot?.shapes.length ?? 0)), ids);
    const initial = await counts();
    await left.locator('.page-canvas').first().click({ position: { x: 15, y: 100 } });
    await card.click();
    await expect.poll(counts).toEqual([initial[0] + 1, initial[1]]);
    await right.locator('.page-canvas').first().click({ position: { x: 15, y: 100 } });
    await card.click();
    await expect.poll(counts).toEqual([initial[0] + 1, initial[1] + 1]);
    await left.locator('.page-canvas').first().click({ position: { x: 15, y: 100 } });
    await card.click();
    await expect.poll(counts).toEqual([initial[0] + 2, initial[1] + 1]);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(counts).toEqual([initial[0] + 1, initial[1] + 1]);
    // Dropping has a destination even when another pane still owns keyboard input.
    const destination = (await right.locator('.page-canvas').first().boundingBox())!;
    await dragCardTo(page, card, destination.x + 100, destination.y + 200);
    await expect.poll(counts).toEqual([initial[0] + 1, initial[1] + 2]);
    await page.reload();
    await expect(page.locator(".startup-splash")).toBeHidden();
    expect(await counts()).toEqual([initial[0] + 1, initial[1] + 2]);
  } finally {
    await closeApp(app);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
