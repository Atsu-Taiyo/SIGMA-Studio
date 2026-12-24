import { expect, test, type Page } from "@playwright/test";

import { sampleDocument } from "@/lib/sample-document";
import type { SigmaCommentThread, SigmaDocument } from "@/types/sigma-doc";

import { installDesktopRuntimeMock } from "./desktop-runtime-mock";

/**
 * 本文編集面の表示言語。**ja / en の両方**を回すのが要点で、英語化したつもりが
 * 日本語のまま残っている面と、英語化のついでに日本語を壊した面の両方を捕まえる。
 */

function emptyDocument(): SigmaDocument {
  const document = structuredClone(sampleDocument) as SigmaDocument;
  document.docId = "doc_e2e_editor_canvas_locale";
  document.comments = [];
  // 空の段落 1 つ = プレースホルダが必ず出る状態。見出しと問題も 1 つずつ置いて、
  // アウトラインに**中身のある行**が並ぶようにする (空だと空状態の文言しか見えない)。
  document.content = [
    { type: "paragraph", id: "p_empty", children: [] },
    { type: "heading", id: "h_1", level: 2, children: [] },
    { type: "problem", id: "prob_1", tags: [], lead: [], prompt: [], solution: [], hints: [] },
    {
      type: "layoutSection",
      id: "sec_1",
      layout: { columnCount: 2 },
      children: [{ type: "paragraph", id: "p_col", children: [] }],
    },
  ] as unknown as SigmaDocument["content"];
  return document;
}

/** 文書全体へのコメント 1 件。書いた人と本文は英字にして、カードの日本語が画面の文言だけになるようにする。 */
const COMMENT: SigmaCommentThread = {
  id: "thread_locale",
  anchor: { type: "document" },
  messages: [{
    id: "message_locale",
    authorName: "Alice",
    body: [{ type: "text", text: "Please check" }],
    createdAt: "2026-01-02T03:04:05.000Z",
  }],
  createdAt: "2026-01-02T03:04:05.000Z",
};

async function openEditor(page: Page, comments: SigmaCommentThread[] = []): Promise<void> {
  // 用紙の右にコメントのカードを置ける幅。狭いと、カードは小さなアイコンに畳まれる。
  await page.setViewportSize({ width: 1700, height: 900 });
  await installDesktopRuntimeMock(page, { ...emptyDocument(), comments });
  await page.goto("/");
  await expect(page.locator(".startup-splash")).toBeHidden();
  await expect(page.locator(".text-flow-editor").first()).toBeVisible();
}

/** 空段落に出るプレースホルダ。CSS の `content: attr(data-placeholder)` で描かれる。 */
function placeholderOf(page: Page): Promise<string | null> {
  return page.locator(".text-flow-editor [data-placeholder]").first().getAttribute("data-placeholder");
}

/** `/` を打って挿入候補を開く。 */
async function openSlashMenu(page: Page): Promise<void> {
  const paragraph = page.locator("[data-sigma-doc-id='p_empty']").first();
  await paragraph.click();
  await expect.poll(() => page.evaluate(
    () => document.activeElement?.closest(".text-flow-editor") !== null,
  )).toBe(true);
  await page.keyboard.type("/");
  await expect(page.locator(".slash-command-popover")).toBeVisible();
}

test.describe("body editing in English", () => {
  test.use({ locale: "en-US" });

  test("writes the body placeholder, the slash menu and the outline in English", async ({ page }) => {
    await openEditor(page);

    expect(await placeholderOf(page)).toBe("Write here");
    await expect(page.locator("[data-sigma-doc-id='p_empty'] .text-formatting-mark")).toHaveCount(0);

    await openSlashMenu(page);
    const popover = page.locator(".slash-command-popover");
    await expect(popover.locator(".slash-command-title")).toHaveText("Insert");
    // 箱コマンドの説明も辞書から出る。
    await expect(popover).toContainText("Frames the text in a full-width box");
    // 候補の並びは素材が先に来ることもあるので、種別ラベルは集合で見る。
    await expect(popover.locator(".slash-command-kind")).toContainText(["Box"]);
    await page.keyboard.press("Escape");

    // アウトラインはキャンバス左上のカード。行の名前は `collectOutline` が付ける名前がそのまま出る。
    // 設定メニューには無い (入口はカードのアイコンだけ)。
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Show outline" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /^Outline \(\d+ items\)$/ }).hover();
    const outline = page.getByRole("region", { name: "Outline", exact: true });
    await expect(outline).toBeVisible();
    await expect(outline.getByText("Outline", { exact: true })).toBeVisible();
    // 見出しが空なら種別名がそのまま出るので、ここが日本語のままだと「カードの枠だけ英語」を見逃す。
    await expect(outline.getByRole("button", { name: "Heading" })).toBeVisible();
    await expect(outline.getByRole("button", { name: "Problem 1" })).toBeVisible();
  });

  test("writes the placeholder of a column section and a problem area in English", async ({ page }) => {
    // 段組セクションと問題エリアは `TextFlowEditor` に placeholder を**明示的に**渡すので、
    // トップレベル段落が英語になっただけでは英語にならない (実際にそうなっていた)。
    await openEditor(page);
    const placeholders = await page.locator(".text-flow-editor [data-placeholder]")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-placeholder")));
    expect(placeholders.length).toBeGreaterThan(1);
    expect(placeholders.filter((value) => value && /[\u3040-\u30ff\u4e00-\u9fff]/u.test(value))).toEqual([]);
  });

  test("writes the comment cards in English", async ({ page }) => {
    await openEditor(page, [COMMENT]);
    const cards = page.getByRole("region", { name: "Comment cards", exact: true });
    await expect(cards).toContainText("Please check");
    await expect(cards.getByRole("button", { name: "Reply", exact: true })).toBeVisible();
    await expect(cards.getByRole("button", { name: "Comment actions" })).toHaveCount(1);
    expect(await cards.innerText()).not.toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/u);
  });
});

test.describe("body editing stays in Japanese", () => {
  test("keeps the placeholder, the slash menu and the comment cards in Japanese", async ({ page }) => {
    await openEditor(page, [COMMENT]);

    expect(await placeholderOf(page)).toBe("本文を入力");
    await expect(page.locator("[data-sigma-doc-id='p_empty'] .text-formatting-mark")).toHaveCount(0);

    await openSlashMenu(page);
    const popover = page.locator(".slash-command-popover");
    await expect(popover.locator(".slash-command-title")).toHaveText("挿入");
    await expect(popover).toContainText("本文を段幅いっぱいの枠で囲む");
    await page.keyboard.press("Escape");

    const cards = page.getByRole("region", { name: "コメントのカード", exact: true });
    await expect(cards.getByRole("button", { name: "返信する", exact: true })).toBeVisible();
    await expect(cards.getByRole("button", { name: "コメント操作" })).toHaveCount(1);

    await page.getByRole("button", { name: "設定", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "アウトラインを表示" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /^アウトライン \(\d+件\)$/ }).hover();
    const outline = page.getByRole("region", { name: "アウトライン", exact: true });
    await expect(outline.getByRole("button", { name: "見出し" })).toBeVisible();
    await expect(outline.getByRole("button", { name: "問題 1" })).toBeVisible();
  });
});
