import { expect, test } from "@playwright/test";

import { createBoxBlock } from "@/lib/box-blocks";
import { sampleDocument } from "@/lib/sample-document";
import type { SigmaDocument } from "@/types/sigma-doc";

import { installDesktopRuntimeMock } from "./desktop-runtime-mock";

/**
 * 教材を開いただけでは、まだ何も選んでいない。「AIに依頼」「コメント」のチップは、選ぶまで出さない。
 *
 * 囲み・コード・区切り線で始まる教材では、触っていない編集面の選択が題や区切り線そのものにあり、
 * アプリが入れた「最初の本文」とずれる。以前はこのずれを「ブロックを丸ごと選んだ」と読んでいた。
 */
const openings: Record<string, SigmaDocument["content"][number]> = {
  "a box": {
    ...createBoxBlock("itembox"),
    id: "first",
    title: [{ type: "text", text: "枠の題" }],
    blocks: [{ type: "paragraph", id: "in_box", children: [{ type: "text", text: "枠の中の段落です。" }] }],
  },
  "a code block": { type: "codeBlock", id: "first", children: [{ type: "text", text: "print(1)" }] },
  "a divider": { type: "divider", id: "first" },
};

for (const [name, first] of Object.entries(openings)) {
  test(`a material that starts with ${name} opens with nothing floating until a block is picked`, async ({ page }) => {
    const document = structuredClone(sampleDocument);
    document.docId = "doc_e2e_selection_actions_on_open";
    document.comments = [];
    document.content = [first, { type: "paragraph", id: "p_tail", children: [{ type: "text", text: "あとの段落です。" }] }];
    await page.addInitScript(() => window.localStorage.clear());
    await page.setViewportSize({ width: 1500, height: 950 });
    await installDesktopRuntimeMock(page, document, { ai: { enabled: true } });
    await page.goto("/");
    await expect(page.locator(".startup-splash")).toBeHidden();

    // つまみが出れば、本文は編集できる状態まで進んでいる。チップが出るとしたら、もう出ている。
    const target = page.locator('.page-flow .ProseMirror [data-sigma-doc-id="p_tail"]').first();
    await expect(target).toBeVisible();
    const box = (await target.boundingBox())!;
    const handle = page.locator('.page-block-handle[data-block-id="p_tail"]');
    let wiggle = 0;
    await expect.poll(async () => {
      await page.mouse.move(box.x + box.width / 2 + (wiggle % 3), box.y + box.height / 2 + (wiggle % 2));
      wiggle += 1;
      return handle.isVisible();
    }, { intervals: [100, 200, 300] }).toBe(true);
    await expect(page.locator(".selection-action-popover")).toHaveCount(0);

    await handle.click();
    await expect(page.getByRole("menuitem", { name: "この段落を削除" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".selection-action-popover--trailing")).toBeVisible();
  });
}
