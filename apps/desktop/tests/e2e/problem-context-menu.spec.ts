import { expect, test, type Page } from "@playwright/test";

import { installDesktopRuntimeMock } from "./desktop-runtime-mock";
import type { ParagraphNode, ProblemNode, SigmaBlock, SigmaDocument } from "@/types/sigma-doc";

test("pastes a copied problem before or after the right-clicked problem", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, createDocument([
    problem("problem_source", "コピー元の問題"),
    problem("problem_target", "貼り付け基準の問題"),
  ]));

  await page.goto("/");

  await openProblemContextMenu(page, "problem_source");
  const sourceMenu = page.getByRole("menu", { name: "問題操作" });
  await expect(sourceMenu).toBeVisible();
  await expect(sourceMenu.getByRole("menuitem", { name: "問題を前に貼り付け" })).toHaveCount(0);
  await expect(sourceMenu.getByRole("menuitem", { name: "問題を後に貼り付け" })).toHaveCount(0);
  await sourceMenu.getByRole("menuitem", { name: "問題をコピー" }).click();

  await openProblemContextMenu(page, "problem_target");
  const targetMenu = page.getByRole("menu", { name: "問題操作" });
  await expect(targetMenu).toBeVisible();
  await targetMenu.getByRole("menuitem", { name: "問題を前に貼り付け" }).click();

  await openProblemContextMenu(page, "problem_target");
  const reopenedTargetMenu = page.getByRole("menu", { name: "問題操作" });
  await expect(reopenedTargetMenu).toBeVisible();
  await reopenedTargetMenu.getByRole("menuitem", { name: "問題を後に貼り付け" }).click();

  await expect(page.locator('[data-problem-id][data-problem-area="prompt"]')).toHaveCount(4);
  await expect.poll(async () => (await topLevelProblemSummary(page)).length).toBe(4);
  const summary = await topLevelProblemSummary(page);
  expect(summary).toHaveLength(4);
  expect(summary[0]).toMatchObject({ id: "problem_source", promptText: "コピー元の問題" });
  expect(summary[1]?.id).not.toBe("problem_source");
  expect(summary[1]).toMatchObject({ promptText: "コピー元の問題" });
  expect(summary[1]?.promptBlockIds).not.toContain("problem_source_prompt");
  expect(summary[2]).toMatchObject({ id: "problem_target", promptText: "貼り付け基準の問題" });
  expect(summary[3]?.id).not.toBe("problem_source");
  expect(summary[3]?.id).not.toBe(summary[1]?.id);
  expect(summary[3]).toMatchObject({ promptText: "コピー元の問題" });
  expect(summary[3]?.promptBlockIds).not.toContain("problem_source_prompt");
});

test("shows the 改ページを挿入 item when right-clicking a paragraph in the 問題文 (prompt) area", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, createDocument([
    problem("problem_1", "問題文の段落"),
  ]));

  await page.goto("/");

  await openProblemContextMenu(page, "problem_1");
  const menu = page.getByRole("menu", { name: "問題操作" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "ここを段組にする", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "段組を変更", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "改ページを挿入" })).toBeVisible();
  // Problem-level actions must still be reachable from the same menu — inserting the
  // break capability must not push out the pre-existing 問題操作 items (issue #315 Phase 2).
  await expect(menu.getByRole("menuitem", { name: "問題をコピー" })).toBeVisible();
});

test("does not offer column selection actions from selected text in the 問題文", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, createDocument([
    problem("problem_1", "問題文の選択範囲"),
  ]));

  await page.goto("/");
  const prompt = page.locator('[data-problem-id="problem_1"][data-problem-area="prompt"] [data-sigma-doc-id="problem_1_prompt"]');
  await expect(prompt).toBeVisible();
  await prompt.evaluate((element) => {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(element);
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await prompt.dispatchEvent("contextmenu", { clientX: 160, clientY: 160 });

  const menu = page.getByRole("menu", { name: "問題操作" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /段組/u })).toHaveCount(0);
});

test("moves through the problem menu with the keyboard, runs the focused item, and gives focus back on Escape", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, createDocument([
    problem("problem_1", "問題文の段落"),
  ]));

  await page.goto("/");
  const promptText = page.locator('[data-problem-id="problem_1"][data-problem-area="prompt"] [data-sigma-doc-id="problem_1_prompt"]').first();
  await promptText.click();

  await openProblemContextMenu(page, "problem_1");
  const menu = page.getByRole("menu", { name: "問題操作" });
  await expect(menu).toBeVisible();
  // 開くと焦点がメニューへ移り、矢印キーは本文ではなくメニューの中を動く。
  await expect(menu).toBeFocused();
  const items = menu.getByRole("menuitem");
  const copyIndex = (await items.allInnerTexts()).indexOf("問題をコピー");
  expect(copyIndex).toBeGreaterThan(0);
  for (let index = 0; index <= copyIndex; index += 1) {
    await page.keyboard.press("ArrowDown");
    await expect(items.nth(index)).toBeFocused();
  }
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);

  // Enter は選んだ項目だけに効き、本文へ改行として届かない。
  await openProblemContextMenu(page, "problem_1");
  await expect(menu.getByRole("menuitem", { name: "問題を後に貼り付け" })).toBeVisible();
  expect((await topLevelProblemSummary(page))[0]).toMatchObject({ promptText: "問題文の段落", promptBlockIds: ["problem_1_prompt"] });

  // Esc はメニューだけを閉じ、開く前の本文へ焦点を戻す。
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest(".ProseMirror")))).toBe(true);
});

test("releasing the right button that opened the problem menu over an item does not run it", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, createDocument([
    problem("problem_1", "問題文の段落"),
  ]));

  await page.goto("/");
  const promptArea = page.locator('[data-problem-id="problem_1"][data-problem-area="prompt"]').first();
  await expect(promptArea).toBeVisible();
  // 押す位置を座標で決めるので、起動画面が消えて紙面が押せるようになるのを待つ。
  await expect(page.locator(".startup-splash")).toBeHidden();
  const solutionArea = page.locator('[data-problem-id="problem_1"][data-problem-area="solution"]');
  await expect(solutionArea).toHaveCount(0);
  const areaBox = await promptArea.boundingBox();
  expect(areaBox).not.toBeNull();
  const start = { x: areaBox!.x + areaBox!.width / 2, y: areaBox!.y + areaBox!.height / 2 };

  // 右ボタンを押してメニューを開き、押したまま約7pxずつ「解答を追加」の上まで動かして離す。
  await page.mouse.move(start.x, start.y);
  await page.mouse.down({ button: "right" });
  const menu = page.getByRole("menu", { name: "問題操作" });
  await expect(menu).toBeVisible();
  const addSolution = menu.getByRole("menuitem", { name: "解答を追加" });
  const itemBox = await addSolution.boundingBox();
  expect(itemBox).not.toBeNull();
  const target = { x: itemBox!.x + 28, y: itemBox!.y + itemBox!.height / 2 };
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(target.x - start.x), Math.abs(target.y - start.y)) / 7));
  await page.mouse.move(target.x, target.y, { steps });
  await page.mouse.up({ button: "right" });

  // 開いた操作から続く解放では実行しない。メニューは開いたまま。
  await expect(menu).toBeVisible();
  await expect(solutionArea).toHaveCount(0);

  // その後の通常のクリックでは実行する。
  await addSolution.click();
  await expect(menu).toHaveCount(0);
  await expect(solutionArea.first()).toBeVisible();
});

async function openProblemContextMenu(page: Page, problemId: string): Promise<void> {
  const promptArea = page.locator(`[data-problem-id="${problemId}"][data-problem-area="prompt"]`).first();
  await expect(promptArea).toBeVisible();
  await promptArea.click({ button: "right" });
}

async function topLevelProblemSummary(page: Page): Promise<Array<{
  id: string;
  promptText: string;
  promptBlockIds: string[];
}>> {
  return page.evaluate(() => {
    const raw = window.localStorage.getItem("sigma-studio:e2e-document");
    if (!raw) {
      return [];
    }

    const document = JSON.parse(raw) as SigmaDocument;
    return document.content
      .filter((block): block is ProblemNode => block.type === "problem")
      .map((block) => ({
        id: block.id,
        promptText: block.prompt.map((promptBlock) =>
          promptBlock.type === "paragraph" || promptBlock.type === "heading"
            ? promptBlock.children.map((child) => child.type === "text" ? child.text : "").join("")
            : "",
        ).join("\n"),
        promptBlockIds: block.prompt.map((promptBlock) => promptBlock.id),
      }));
  });
}

function problem(id: string, promptText: string): ProblemNode {
  return {
    id,
    type: "problem",
    tags: [],
    lead: [],
    prompt: [paragraph(`${id}_prompt`, promptText)],
    solution: [],
    hints: [],
  };
}

function paragraph(id: string, text: string): ParagraphNode {
  return {
    id,
    type: "paragraph",
    children: text ? [{ type: "text", text }] : [],
  };
}

function createDocument(content: SigmaBlock[]): SigmaDocument {
  return {
    version: "2.0",
    docId: "problem_context_menu_e2e_doc",
    metadata: { title: "問題右クリック E2E" },
    content,
    outputProfiles: {
      student: {},
      teacher: {},
      answerBook: {},
    },
  };
}
