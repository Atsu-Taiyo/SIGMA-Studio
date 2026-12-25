import { expect, test, type Page } from "@playwright/test";

import type { SigmaBlock, SigmaDocument } from "@/features/document";
import { createBoxBlock } from "@/lib/box-blocks";
import type { DesktopMcpEditProposalSummary } from "@/types/desktop";

import { installDesktopRuntimeMock } from "./desktop-runtime-mock";
import { waitForPagedSurfaceSettled } from "./paged-surface";
import { selectUiOptionInPage } from "./ui-select";

/**
 * ページ・段をまたぐブロックに付く、コメントの印・AI の印とカード・選択の浮かぶ操作。
 *
 * 続きは複製で描かれ、正本は切り取られた下に自然配置のまま残る。位置の期待値は、正本ではなく
 * 実際に見えている文字の矩形から取る。
 */

function paragraph(id: string, lines: number): SigmaBlock {
  return {
    type: "paragraph",
    id,
    children: [{ type: "text", text: Array.from({ length: lines }, (_, index) => `${id} の ${index + 1} 行目`).join("\n") }],
  } as SigmaBlock;
}

const splitBox = () => ({
  ...createBoxBlock("fancybox", "", { id: "box", bodyId: "unused" }),
  blocks: [paragraph("b1", 8), paragraph("b2", 8), paragraph("b3", 4)],
}) as SigmaBlock;

const splitProblem = () => ({
  type: "problem", id: "problem", tags: [], lead: [],
  prompt: [paragraph("q1", 2), splitBox()], hints: [], solution: [paragraph("s1", 3)],
  frame: { enabled: true, styleId: "doublebox" },
}) as unknown as SigmaBlock;

/** offset は改行を数えない (本文の文字だけ)。 */
function comment(id: string, start: [string, number], end: [string, number]) {
  return {
    id,
    anchor: { type: "textRange", start: { blockId: start[0], offset: start[1] }, end: { blockId: end[0], offset: end[1] }, quote: id },
    createdAt: "2026-01-01T00:00:00.000Z",
    messages: [{ id: `${id}_m`, body: [{ type: "text", text: `${id} について` }], createdAt: "2026-01-01T00:00:00.000Z" }],
  };
}

function documentOf(content: SigmaBlock[], columnCount: number, comments: unknown[] = []): SigmaDocument {
  return {
    version: "2.0",
    docId: "doc_e2e_split_anchors",
    metadata: { title: "またぐブロックの印" },
    content,
    comments,
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
    pageLayout: {
      preset: "custom",
      orientation: "portrait",
      pageSize: { widthMm: 180, heightMm: 110 },
      marginsMm: { top: 12, right: 12, bottom: 12, left: 12 },
      flow: { type: "columns", columnCount, columnGapMm: 8 },
    },
  } as unknown as SigmaDocument;
}

interface View { name: string; columnCount: number; zoom?: string; spread?: boolean }

const VIEWS: View[] = [
  { name: "1 column", columnCount: 1 },
  { name: "2 columns", columnCount: 2 },
  { name: "2 columns, 150%", columnCount: 2, zoom: "150" },
  { name: "1 column, pages side by side", columnCount: 1, spread: true },
];

async function open(
  page: Page,
  document: SigmaDocument,
  view: View,
  ai = false,
  { initialProposals, location }: { initialProposals?: DesktopMcpEditProposalSummary[]; location?: object } = {},
): Promise<void> {
  await page.setViewportSize({ width: 1500, height: 1000 });
  await installDesktopRuntimeMock(page, document, { ai: { enabled: ai, initialProposals } });
  await page.addInitScript(() => localStorage.setItem("sigma-studio:ai-edit-model-preferences", JSON.stringify({ provider: "chatgpt" })));
  await page.goto(location ? `/?fileId=file_e2e_document&location=${encodeURIComponent(JSON.stringify(location))}` : "/");
  await expect(page.locator(".startup-splash")).toBeHidden();
  await page.evaluate(() => globalThis.document.fonts.ready);
  if (view.zoom) await selectUiOptionInPage(page, "ズーム", view.zoom);
  if (view.spread) {
    await page.getByRole("button", { name: "ページの並び: 2列" }).click();
    await expect(page.locator(".page-canvas")).toHaveAttribute("data-page-arrangement", "spread");
  }
  await expect(page.locator(".editor-box-fragment-viewport").first()).toBeVisible();
  await page.waitForTimeout(400);
}

/** 用紙の右に余白が無い見え方。コメントは小さなアイコンになる。 */
const isTight = (view: View) => Boolean(view.zoom || view.spread);

/** コメントをカードで見せる。小さなアイコンになっていれば、1つ押して広げる。 */
async function showCommentCards(page: Page, view: View): Promise<void> {
  if (!isTight(view)) return;
  const rail = page.locator("[data-comment-rail]");
  await expect(rail).toHaveAttribute("data-compact", "true");
  await rail.getByRole("button", { name: /^コメントを開く/ }).first().click();
}

interface Box { left: number; top: number; right: number; bottom: number }

/** 見えている文字列の矩形。切り取られた側 (正本の続き・複製の前後) は数えない。 */
async function shownText(page: Page, text: string): Promise<Box[]> {
  return page.evaluate((wanted) => {
    const found: Box[] = [];
    interface Box { left: number; top: number; right: number; bottom: number }
    for (const block of document.querySelectorAll<HTMLElement>(".page-canvas .ProseMirror [data-sigma-doc-id]")) {
      if (block.querySelector("[data-sigma-doc-id]")) continue;
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      const nodes: Text[] = [];
      while (walker.nextNode()) nodes.push(walker.currentNode as Text);
      const start = nodes.map((node) => node.data).join("").indexOf(wanted);
      if (start < 0) continue;
      const point = (offset: number): [Text, number] => {
        let rest = offset;
        for (const node of nodes) {
          if (rest <= node.length) return [node, rest];
          rest -= node.length;
        }
        throw new Error("offset out of range");
      };
      const range = document.createRange();
      range.setStart(...point(start));
      range.setEnd(...point(start + wanted.length));
      const { left, top, right, bottom } = range.getBoundingClientRect();
      const y = (top + bottom) / 2;
      const viewport = block.closest(".editor-box-fragment-viewport");
      const source = block.closest<HTMLElement>("[data-box-fragment-source-id]");
      const clip = viewport?.getBoundingClientRect() ?? source?.getBoundingClientRect();
      const visible = source && !viewport ? Number.parseFloat(getComputedStyle(source).getPropertyValue("--text-flow-box-fragment-visible-height")) : 0;
      if (clip && (y < clip.top || y > (viewport ? clip.bottom : clip.top + visible))) continue;
      found.push({ left, top, right, bottom });
    }
    return found;
  }, text);
}

/** 文字列がちょうど 1 か所に見えていて、その中ほどを押せば当たる印の数。 */
async function marksOn(page: Page, threadId: string, text: string): Promise<number> {
  const shown = await shownText(page, text);
  expect(shown, text).toHaveLength(1);
  const [{ left, right, top, bottom }] = shown;
  return page.evaluate(({ id, x, y }) => (
    document.elementsFromPoint(x, y).filter((element) => element.matches(`[data-comment-thread-ids~="${id}"]`)).length
  ), { id: threadId, x: left + Math.min(20, (right - left) / 2), y: (top + bottom) / 2 });
}

async function scrollToText(page: Page, text: string): Promise<void> {
  const [{ top }] = await shownText(page, text);
  await page.locator(".editor-canvas").first().evaluate((scroller, y) => {
    scroller.scrollTop += y - scroller.getBoundingClientRect().top - scroller.clientHeight / 2;
  }, top);
  await page.waitForTimeout(200);
}

/** 文字列の行が、本文の窓の中ほどからどれだけ離れて見えているか。紙面の終わりで寄せ切れない分は数えない。 */
async function distanceFromCenter(page: Page, text: string): Promise<number> {
  const [line] = await shownText(page, text);
  return page.locator(".editor-canvas").first().evaluate((scroller, y) => {
    const view = scroller.getBoundingClientRect();
    const off = y - (view.top + view.height / 2);
    const room = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    return off > 0 && room <= 1 ? 0 : Math.abs(off);
  }, (line.top + line.bottom) / 2);
}

/** 何ページ・何段にも分かれる枠。終わりの行は、正本の自然配置の位置から大きく離れた所に描かれる。 */
const longBox = () => ({
  ...createBoxBlock("fancybox", "", { id: "box", bodyId: "unused" }),
  blocks: [paragraph("b1", 45), paragraph("b2", 45), paragraph("b3", 1)],
}) as SigmaBlock;
const longDocument = (columnCount: number) => documentOf([paragraph("before", 4), longBox(), paragraph("after", 60)], columnCount);

for (const view of VIEWS) {
  const { columnCount } = view;
  test(`finding text scrolls to the line it is drawn on, and frames it there (${view.name})`, async ({ page }) => {
    await open(page, longDocument(columnCount), view);
    await page.keyboard.press("ControlOrMeta+f");
    const search = page.locator(".find-widget"), input = search.getByRole("searchbox");
    for (const [direction, text] of [["次", "b3 の 1 行目"], ["次", "b2 の 40 行目"], ["前", "b1 の 44 行目"]] as const) {
      await input.fill(text);
      await search.getByRole("button", { name: `${direction}を検索`, exact: true }).click();
      await expect.poll(() => distanceFromCenter(page, text), { message: text }).toBeLessThanOrEqual(20);
      // なめらかに送っている間は、行と枠を測る時点の差がそのままずれに見える。
      await expect.poll(async () => {
        const [line] = await shownText(page, text), frame = (await page.locator(".notebook-found[data-now]").boundingBox())!;
        return Math.max(Math.abs(frame.x - line.left), Math.abs(frame.y - line.top), Math.abs(frame.x + frame.width - line.right));
      }, { message: text }).toBeLessThanOrEqual(2);
    }
  });

  test(`a cited or linked place in a continuation is scrolled to where it is drawn (${view.name})`, async ({ page }) => {
    const draft = {
      summary: "段落を直す",
      plan: ["段落を直す"],
      warnings: [],
      operations: [{ operation: "replace" as const, summary: "段落を直す", targetId: "before", replacementBlock: paragraph("before", 3) as never }],
    };
    const proposal = {
      proposalId: "proposal_1", fileId: "file_e2e_document", baseRevision: 1, baseDocId: "doc_e2e_split_anchors", title: "またぐブロックの印",
      summary: draft.summary, plan: draft.plan, warnings: [], changedIds: ["before"], provider: "chatgpt", runId: "run_1", roomId: "room_1",
      draft, status: "pending", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
      sourceReferences: [{ type: "document", fileId: "file_e2e_document", title: "参照した行", blockId: "b3" }],
    } as DesktopMcpEditProposalSummary;
    await open(page, longDocument(columnCount), view, true, { initialProposals: [proposal] });
    await page.locator(".ai-source-ref-chip--document:visible").first().click();
    await expect.poll(() => distanceFromCenter(page, "b3 の 1 行目")).toBeLessThanOrEqual(20);

    // 「この場所へのリンク」も同じ所へ着く。
    await open(page, longDocument(columnCount), { name: view.name, columnCount }, false, {
      location: { type: "textRange", start: { blockId: "b2", offset: 390 }, end: { blockId: "b2", offset: 395 } },
    });
    await expect.poll(() => distanceFromCenter(page, "b2 の 40 行目")).toBeLessThanOrEqual(20);
  });

  test(`a comment in a box quotes the marked line (${view.name})`, async ({ page }) => {
    await open(page, documentOf([paragraph("before", 4), splitBox(), paragraph("after", 12)], columnCount, [
      comment("t_last", ["b3", 27], ["b3", 36]),
      comment("t_gone", ["missing", 0], ["missing", 3]),
    ]), view);
    await showCommentCards(page, view);
    const card = page.locator(".comment-thread-card", { hasText: "t_last について" });
    await expect(card.locator(".comment-anchor-quote")).toHaveText("b3 の 4 行目");
    await expect(card).not.toContainText("対象なし");
    await expect(page.locator(".comment-thread-card", { hasText: "t_gone について" })).toContainText("対象なし");
  });

  test(`an AI run on one paragraph is badged once, on its lines (${view.name})`, async ({ page }) => {
    await open(page, documentOf([paragraph("before", 2), paragraph("p", 3), splitBox()], columnCount), view, true);
    const [line] = await shownText(page, "p の 1 行目");
    const y = (line.top + line.bottom) / 2;
    await page.mouse.move(line.left + 2, y);
    await page.mouse.down();
    await page.mouse.move(line.right - 4, y, { steps: 5 });
    await page.mouse.up();
    await page.locator('.selection-action-popover button[aria-label="AIに追加"]').click();
    const composer = page.locator(".ai-chat-composer--inline");
    await composer.locator("textarea").fill("SLOW");
    await composer.locator(".ai-chat-send-button").click();
    // 実行中の段落には「AIを停止して編集」が重なる。行の外に置くボタンなので、行として数えない。
    await expect(page.locator(".ai-edit-lock-stop-button")).toBeAttached();
    const badge = page.locator(".ai-run-anchor-badge");
    await expect(badge).toHaveCount(1);
    await page.waitForTimeout(500);
    await expect(badge).toHaveCount(1);
    const box = (await badge.boundingBox())!;
    expect(box.x + box.width / 2).toBeLessThanOrEqual(line.right);
  });

  test(`comments in a continuation are marked, clickable and reachable (${view.name})`, async ({ page }) => {
    await open(page, documentOf([paragraph("before", 4), splitBox(), paragraph("after", 12)], columnCount, [
      comment("t_first", ["b1", 0], ["b1", 9]),
      comment("t_through", ["before", 0], ["b2", 9]),
      comment("t_last", ["b3", 27], ["b3", 36]),
    ]), view);
    // 前の段落から枠の続きまで伸びる範囲。途中の帯にも、終わりの行にも印が付き、その先には付かない。
    await scrollToText(page, "b1 の 8 行目");
    expect(await marksOn(page, "t_through", "b1 の 8 行目")).toBe(1);
    expect(await marksOn(page, "t_through", "b2 の 1 行目")).toBe(1);
    expect(await marksOn(page, "t_through", "b2 の 2 行目")).toBe(0);

    // カードを押すと、見えている続きの行が窓の中ほどに来て、その行だけが光る。
    await showCommentCards(page, view);
    await page.locator(".editor-canvas").first().evaluate((scroller) => { scroller.scrollTop = 0; });
    const card = page.locator(".comment-thread-card", { hasText: "t_last について" });
    await card.click();
    const canvas = (await page.locator(".editor-canvas").first().boundingBox())!;
    const offCenter = async () => {
      const [line] = await shownText(page, "b3 の 4 行目");
      const room = await page.locator(".editor-canvas").first().evaluate((scroller) => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop);
      const off = (line.top + line.bottom) / 2 - (canvas.y + canvas.height / 2);
      // 紙面の終わりまで送ったら、それ以上は寄せられない。
      return off > 0 && room <= 1 ? 0 : Math.abs(off);
    };
    await expect.poll(offCenter).toBeLessThanOrEqual(20);
    expect(await marksOn(page, "t_last", "b3 の 4 行目")).toBe(1);
    const [line] = await shownText(page, "b3 の 4 行目");
    const color = await page.evaluate(({ x, y }) => {
      const mark = document.elementsFromPoint(x, y).find((element) => element.matches("[data-comment-thread-ids]"))!;
      return mark.className;
    }, { x: line.left + 20, y: (line.top + line.bottom) / 2 });
    expect(color).toContain("comment-highlight-active");

    // 続きの行の印を押すと、そのコメントが選ばれる。小さなアイコンに戻っていても、カードが開く。
    if (isTight(view)) {
      await page.keyboard.press("Escape");
      await expect(page.locator(".comment-thread-card")).toHaveCount(0);
    }
    await scrollToText(page, "b1 の 8 行目");
    const [through] = await shownText(page, "b1 の 8 行目");
    await page.mouse.click(through.left + 20, (through.top + through.bottom) / 2);
    await expect(page.locator(".comment-thread-card.active")).toContainText("t_through について");
  });

  test(`an AI run on a continuation is badged on the lines it edits (${view.name})`, async ({ page }) => {
    await open(page, documentOf([paragraph("before", 2), splitBox(), paragraph("after", 2)], columnCount), view, true);
    await scrollToText(page, "b3 の 4 行目");
    const [line] = await shownText(page, "b3 の 4 行目");
    const y = (line.top + line.bottom) / 2;
    await page.mouse.move(line.left + 2, y);
    await page.mouse.down();
    await page.mouse.move(line.right - 4, y, { steps: 5 });
    await page.mouse.up();
    await page.locator('.selection-action-popover button[aria-label="AIに追加"]').click();
    const composer = page.locator(".ai-chat-composer--inline");
    await composer.locator("textarea").fill("SLOW");
    await composer.locator(".ai-chat-send-button").click();

    const badges = page.locator(".ai-run-anchor-badge");
    await expect(badges).toHaveCount(2);
    // b3 の行は 2 つの帯に分かれる。印は帯ごとに、見えている b3 の行の範囲の中に出る。
    const [first] = await shownText(page, "b3 の 1 行目");
    const [third] = await shownText(page, "b3 の 3 行目");
    const [fourth] = await shownText(page, "b3 の 4 行目");
    const bands = [{ ...first, bottom: third.bottom }, fourth];
    for (const [index, band] of bands.entries()) {
      const badge = (await badges.nth(index).boundingBox())!;
      const center = { x: badge.x + badge.width / 2, y: badge.y + badge.height / 2 };
      expect(center.y, `badge ${index}`).toBeGreaterThanOrEqual(band.top);
      expect(center.y, `badge ${index}`).toBeLessThanOrEqual(band.bottom);
      expect(center.x, `badge ${index}`).toBeGreaterThanOrEqual(band.left);
      expect(center.x, `badge ${index}`).toBeLessThanOrEqual(band.right);
    }

    // カードは、印のある帯の幅を基準に開く (幅の広いカードは左端を帯に揃える)。
    const badge = (await badges.nth(1).boundingBox())!;
    // 送った入力欄は、外を 1 回押すと閉じる。
    await page.mouse.click(1300, 900);
    await expect(page.locator(".ai-inline-catcher")).toHaveCount(0);
    // 人と同じに少しずつ寄せる。幕が消えた直後に1回で飛ぶと、ブラウザは「消えた幕の親から来た」と伝え、
    // React はしるしに入った合図 (`onMouseEnter`) を出さない。
    await page.mouse.move(badge.x + badge.width / 2, badge.y + badge.height / 2, { steps: 5 });
    const card = page.locator(".ai-run-anchor-card");
    await expect(card).toBeVisible();
    const viewport = (await page.locator(".editor-box-fragment-viewport").last().boundingBox())!;
    await expect.poll(async () => Math.abs((await card.boundingBox())!.x - viewport.x)).toBeLessThanOrEqual(20 * Number(view.zoom ?? 100) / 100);
  });

  test(`the actions of a selected split problem sit at the end of the selection (${view.name})`, async ({ page }) => {
    await open(page, documentOf([paragraph("before", 2), splitProblem(), paragraph("after", 2)], columnCount), view, true);
    const lead = (await page.locator('[data-problem-id="problem"][data-problem-area="lead"]').first().boundingBox())!;
    await page.mouse.move(lead.x + 60, lead.y + 2);
    await page.locator('.page-block-handle[data-block-id="problem"]').click();
    await page.keyboard.press("Escape");
    const chip = page.locator(".selection-action-popover--trailing");
    await expect(chip).toBeVisible();
    const outlines = page.locator(".page-block-selection-outline");
    const scroller = page.locator(".editor-canvas").first();
    for (const scrollTop of [0, 250, 500]) {
      await scroller.evaluate((element, top) => { element.scrollTop = top; }, scrollTop);
      // 下端が窓に見えている最後の帯の、すぐ下。下に入らないときだけ、その帯のすぐ上。
      await expect.poll(async () => {
        const view = (await scroller.boundingBox())!;
        const bands = await Promise.all((await outlines.all()).map(async (outline) => (await outline.boundingBox())!));
        const end = bands.findLast((band) => band.y + band.height > view.y && band.y + band.height <= view.y + view.height)!;
        const box = (await chip.boundingBox())!;
        const roomBelow = view.y + view.height - (end.y + end.height);
        return roomBelow > box.height + 24
          ? Math.abs(box.y - (end.y + end.height))
          : Math.min(Math.abs(box.y - (end.y + end.height)), Math.abs(box.y + box.height - end.y));
      }, { message: `scrolled ${scrollTop}` }).toBeLessThanOrEqual(12);
    }
  });
}

/** 枠の下の線の太さ (黒に直した px。枠の線は 0.7px 以上、欠けると 0.05 未満)。線が画素の境目にまたがると 2 行に薄く分かれるので、下の縁の前後 3px を足す。 */
async function bottomLineInk(page: Page, box: { x: number; width: number; bottom: number }): Promise<number> {
  const shot = await page.screenshot({ clip: { x: Math.round(box.x + box.width / 2), y: Math.round(box.bottom) - 3, width: 20, height: 6 } });
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const rows = Array.from({ length: image.height }, (_, y) => {
      const pixels = context.getImageData(0, y, image.width, 1).data;
      return pixels.filter((_, index) => index % 4 === 0).reduce((sum, value) => sum + value, 0) / image.width;
    });
    return rows.reduce((sum, value) => sum + (255 - value) / 255, 0);
  }, shot.toString("base64"));
}

/** 最後の帯の窓と、その中の枠の下端。 */
async function lastBand(page: Page, root: string) {
  // PDF の面は、ページごとに紙面全体の複製を窓で切って見せる。その窓の中に見えているものだけを測る。
  const viewport = await page.evaluateHandle((selector) => (
    Array.from(document.querySelectorAll<HTMLElement>(`${selector} .editor-box-fragment-viewport`)).filter((element) => {
      const sheet = element.closest(selector)!.getBoundingClientRect();
      const { top, bottom } = element.getBoundingClientRect();
      return element.querySelector(".sigma-doc-box-block") && top >= sheet.top && bottom <= sheet.bottom;
    }).at(-1)!
  ), root);
  await viewport.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(200);
  return viewport.evaluate((element) => {
    const box = element.querySelector(".sigma-doc-box-block")!.getBoundingClientRect();
    return { x: box.x, width: box.width, bottom: box.bottom, windowBottom: element.getBoundingClientRect().bottom };
  });
}

test("the last band of a split box draws its bottom line, on screen and on paper", async ({ page }) => {
  for (const lines of [3, 4, 5, 6]) {
    await open(page, documentOf([paragraph("before", lines), splitBox(), paragraph("after", 12)], 1), VIEWS[0]);
    const edited = await lastBand(page, ".page-canvas");
    expect(edited.windowBottom, `editor, ${lines} lines before`).toBeGreaterThanOrEqual(edited.bottom);
    expect(await bottomLineInk(page, edited), `editor, ${lines} lines before`).toBeGreaterThan(0.5);

    await page.goto("/print?fileId=file_e2e_document&profile=teacher");
    await waitForPagedSurfaceSettled(page);
    const printed = await lastBand(page, ".paged-surface-page");
    expect(printed.windowBottom, `paper, ${lines} lines before`).toBeGreaterThanOrEqual(printed.bottom);
    expect(await bottomLineInk(page, printed), `paper, ${lines} lines before`).toBeGreaterThan(0.5);
  }
});
