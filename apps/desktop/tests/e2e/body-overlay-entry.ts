import { expect, type Locator, type Page } from "@playwright/test";

import { waitForPointOnPage } from "./hit-testing";

/**
 * 本文モードから Ctrl/Cmd-click で図形を選ぶ。図形に当たれば、その押下だけで選択される。
 * 選択済みの文字や表をもう一度クリックすると、その中の編集に入る。
 *
 * **必ず座標で押す。** プレビュー面の図形は `pointer-events: none` なので、locator の click は
 * 「`.page-canvas` が pointer events を横取りしている」と判定されて永久にリトライする。座標は
 * locator から採ってよいが、押すのは `page.mouse`。
 */
export async function grabShapeFromBody(page: Page, target: Locator | { x: number; y: number }): Promise<void> {
  // `page.mouse` は locator と違って actionability を待たない。起動スプラッシュが残っていると
  // 押下がそこへ吸われるので、明示的に消えるまで待つ。
  await page.locator(".startup-splash").waitFor({ state: "hidden", timeout: 15_000 }).catch(() => undefined);
  const point = await waitForPointOnPage(page, target);

  // すでにオーバーレイ編集中なら透過は関係ない (`handlePagePointerDownCapture` は編集中を即 return
  // するので、Ctrl/Cmd を足しても何も起きない)。素のクリックだけで選択できる。
  if (await page.locator('[data-overlay-editing="true"]').count() === 0) {
    await page.keyboard.down("ControlOrMeta");
    await page.mouse.click(point.x, point.y);
    await page.keyboard.up("ControlOrMeta");
    // オーバーレイ編集は状態が先、DOM (動的 import) は後。状態で待ってから実体を待つ。
    await expect(page.locator('[data-overlay-editing="true"]')).toHaveCount(1);
    // 編集面のマウント後に選択が反映される。途中で未選択と判断して追加のクリックを送らない。
    // グループは自分では何も描かず `.selected` の図形が無いので、選択の枠で待つ。
    await expect(page.locator(".overlay-canvas-editor .overlay-selection-box")).not.toHaveCount(0);
    return;
  }
  // 選んであるのがほかの図形なら、改めて押してこちらを選ぶ。
  if (await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest(".overlay-shape.selected")), point)) {
    return;
  }

  // 同じ座標を連続で押すと Chromium は 2 回目を detail=2 (ダブルクリック) として数え、呼び出し側が
  // 足す 3 回目のクリックが 1 手早く編集へ入ってしまう。一度離してからカウンタを切る。
  await page.mouse.move(point.x + 120, point.y + 120);
  await page.mouse.click(point.x, point.y);
}
