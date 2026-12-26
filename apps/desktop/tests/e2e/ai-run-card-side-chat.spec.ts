import { expect, test, type Locator, type Page } from "@playwright/test";

import { installDesktopRuntimeMock } from "./desktop-runtime-mock";
import { waitForSelectionCard } from "./selection-card";
import type { ParagraphNode, SigmaDocument } from "@/types/sigma-doc";

// The run card's "サイドチャットで開く" moves the conversation to the side chat, as the ⌘K field's
// button does. The card must not stay pinned on the page over the other runs' marks.

test.describe.configure({ timeout: 90_000 });

function paragraph(id: string, text: string): ParagraphNode {
  return { id, type: "paragraph", children: [{ type: "text", text }] };
}

function createDocument(): SigmaDocument {
  return {
    version: "2.0",
    docId: "ai_run_card_side_chat_doc",
    metadata: { title: "AI実行のカード" },
    content: [
      paragraph("para_a", "一次関数のグラフは直線であり、傾きと切片で形が決まります。"),
      paragraph("para_filler", "この単元では、変化の割合の意味を確認しながら進めます。"),
      paragraph("para_b", "二次関数のグラフは放物線であり、頂点の座標が重要になります。"),
    ],
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
  };
}

async function setup(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1500, height: 950 });
  await installDesktopRuntimeMock(page, createDocument(), { ai: { enabled: true } });
  // The stand-in runtime offers ChatGPT, not the default SIGMA AI. Keep a choice that is already there.
  await page.addInitScript(() => {
    const key = "sigma-studio:ai-edit-model-preferences";
    if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify({ provider: "chatgpt" }));
  });
  await page.goto("/");
  await expect(page.locator(".text-flow-editor").first()).toBeVisible();
  await expect(page.locator(".startup-splash")).toBeHidden();
}

async function startInlineRun(page: Page, blockId: string, instruction: string): Promise<void> {
  await page.evaluate((targetBlockId) => {
    const target = document.querySelector<HTMLElement>(`.text-flow-editor [data-sigma-doc-id="${targetBlockId}"]`);
    if (!target) throw new Error(`paragraph missing: ${targetBlockId}`);
    target.scrollIntoView({ block: "center" });
    target.closest<HTMLElement>('[contenteditable="true"]')?.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(target);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  }, blockId);
  await waitForSelectionCard(page);
  await page.locator('.selection-action-popover button[aria-label="AIに追加"]').click();
  const composer = page.locator(".ai-chat-composer--inline");
  await composer.locator("textarea").fill(instruction);
  await composer.locator(".ai-chat-send-button").click();
  // Clicking away closes the ⌘K field; the run keeps going.
  const catcher = page.locator(".ai-inline-catcher");
  await catcher.first().click({ position: { x: 6, y: 500 }, force: true });
  await expect(catcher).toBeHidden();
}

async function badgeForBlock(page: Page, blockId: string): Promise<Locator> {
  const blockBox = await page.locator(`.text-flow-editor [data-sigma-doc-id="${blockId}"]`).first().boundingBox();
  expect(blockBox).not.toBeNull();
  const badges = page.locator(".ai-run-anchor-badge");
  let best: { index: number; distance: number } | null = null;
  for (let index = 0; index < await badges.count(); index += 1) {
    const box = await badges.nth(index).boundingBox();
    const distance = box ? Math.abs(box.y - blockBox!.y) : Number.POSITIVE_INFINITY;
    if (!best || distance < best.distance) best = { index, distance };
  }
  return badges.nth(best!.index).locator(".ai-run-anchor-badge-logo");
}

/** What a pointer at the centre of the element would hit. */
async function isTopmostAtCenter(target: Locator): Promise<boolean> {
  return target.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit !== null && element.contains(hit);
  });
}

test("サイドチャットで開くと、固定したカードは閉じて別の実行の印を隠さない", async ({ page }) => {
  await setup(page);
  await startInlineRun(page, "para_a", "SLOW 一次関数の説明を詳しくして");
  await startInlineRun(page, "para_b", "SLOW 二次関数の頂点の説明を追加して");
  await expect(page.locator(".ai-run-anchor-badge")).toHaveCount(2);

  const badgeA = await badgeForBlock(page, "para_a");
  const badgeB = await badgeForBlock(page, "para_b");
  await badgeA.click();
  const cardA = page.locator(".ai-run-anchor-card", { hasText: "一次関数" });
  await expect(cardA).toBeVisible();
  await expect(cardA).toHaveAttribute("data-pinned", "true");
  // The pinned card opens below run A and covers run B's mark two lines down.
  expect(await isTopmostAtCenter(badgeB)).toBe(false);

  await cardA.getByRole("button", { name: "サイドチャットで開く", exact: true }).click();
  const sidebar = page.locator(".ai-sidebar-panel");
  await expect(sidebar.locator(".ai-chat-turn.user")).toContainText("一次関数");
  await expect(page.locator(".ai-run-anchor-card")).toHaveCount(0);
  await expect(badgeA).toHaveAttribute("aria-expanded", "false");
  expect(await isTopmostAtCenter(badgeB)).toBe(true);

  // Run B's mark takes an ordinary click, and its card moves room B to the open side chat the same way.
  await badgeB.click();
  const cardB = page.locator(".ai-run-anchor-card", { hasText: "二次関数" });
  await expect(cardB).toBeVisible();
  await cardB.getByRole("button", { name: "サイドチャットで開く", exact: true }).click();
  await expect(sidebar.locator(".ai-chat-turn.user")).toContainText("二次関数");
  await expect(page.locator(".ai-run-anchor-card")).toHaveCount(0);

  // The mark still opens the card again afterwards.
  await badgeA.click();
  await expect(cardA).toBeVisible();
});
