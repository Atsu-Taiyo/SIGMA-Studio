import type { Page } from "@playwright/test";

/**
 * アプリが次のコマへ送った仕事が済むまで待つ。
 *
 * 落とし先の計算、フォーカスの移動、選択の配送は、操作の次のコマで済む。コマが来るまでの時間は機械の速さで変わるので、
 * 秒数ではなくコマを待つ。コマの仕事は頼んだ順に呼ばれるので、操作の後に頼めば、アプリの仕事より後になる。
 */
export async function nextFrame(page: Page, count = 1): Promise<void> {
  await page.evaluate(async (frames) => {
    for (let frame = 0; frame < frames; frame += 1) await new Promise(requestAnimationFrame);
  }, count);
}

/**
 * `action` の間、アプリに次のコマを渡さない。遅い機械で、次のコマより先に続きの操作が届くのと同じ状態にする。
 * 機械の速さで結果が変わらないように、時間を延ばすのではなくコマを止める。止めた仕事は、後のコマで順に流す。
 */
export async function withFramesHeld(page: Page, action: () => Promise<void>): Promise<void> {
  await page.evaluate(() => {
    const { requestAnimationFrame: request, cancelAnimationFrame: cancel } = window;
    const held = new Map<number, FrameRequestCallback>();
    let next = -1;
    window.requestAnimationFrame = (callback) => { held.set(next, callback); return next--; };
    window.cancelAnimationFrame = (id) => { if (!held.delete(id)) cancel.call(window, id); };
    Object.assign(window, { releaseFrames: () => {
      Object.assign(window, { requestAnimationFrame: request, cancelAnimationFrame: cancel });
      held.forEach((callback) => request.call(window, callback));
    } });
  });
  await action();
  await page.evaluate(() => (window as unknown as { releaseFrames: () => void }).releaseFrames());
}
