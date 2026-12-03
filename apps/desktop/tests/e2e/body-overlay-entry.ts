import { expect, type Locator, type Page } from "@playwright/test";

/**
 * 本文モードから図形を掴む唯一の明示操作。
 *
 * 未選択の図形は本文を透過するので、素のクリックはオーバーレイに入らず本文へ届く
 * (`body-pointer-passthrough.spec.ts` が両方向を固定している)。Ctrl/Cmd-click はオーバーレイ編集を
 * 立ち上げるところまでを担い、図形そのものの選択はその後の素のクリックが行う ——
 * `PageCanvasEditor` の Ctrl/Cmd 経路は marquee 起点なので、押した点の図形を直接は選ばない。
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
    await expect(page.locator(".overlay-canvas-editor")).toBeVisible();
  }
  // Ctrl/Cmd クリックはその場で図形を掴む。掴めていれば追加の押下は要らない — 選択済みの
  // 図形への素のクリックはテキスト/表の編集に入ってしまい、呼び出し側の「掴んでから
  // ダブルクリックで編集」が 1 手ずれる。
  if (await page.locator(".overlay-shape.selected").count() > 0) {
    return;
  }

  // 同じ座標を連続で押すと Chromium は 2 回目を detail=2 (ダブルクリック) として数え、呼び出し側が
  // 足す 3 回目のクリックが 1 手早く編集へ入ってしまう。一度離してからカウンタを切る。
  await page.mouse.move(point.x + 120, point.y + 120);
  await page.mouse.click(point.x, point.y);
}

/** タブを切り替えた直後は、図形が表示されても紙面が押下を受け取れるまでに間がある。 */
async function waitForPointOnPage(page: Page, target: Locator | { x: number; y: number }) {
  const locator = "x" in target ? null : target;
  // page.mouse はクリック前のスクロールや遮蔽の確認を行わない。
  await locator?.scrollIntoViewIfNeeded();
  let readyPoint: { x: number; y: number } | undefined;
  await expect.poll(async () => {
    const box = await locator?.boundingBox();
    const point = "x" in target ? target : box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    if (!point) return "図形の座標が未確定";
    const blocker = await page.evaluate(({ x, y }) => {
      const element = window.document.elementFromPoint(x, y);
      if (element?.closest(".page-stack")) return null;
      return element ? `${element.tagName}.${element.classList.item(0) ?? ""}` : "要素なし";
    }, point);
    if (blocker) return `(${Math.round(point.x)}, ${Math.round(point.y)}) の押下先: ${blocker}`;
    readyPoint = point;
    return null;
  }, { message: "図形の位置をクリックできるまで待つ" }).toBeNull();
  return readyPoint!;
}
