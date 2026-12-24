import { expect, test, type Page } from "@playwright/test";

import type { OverlayShape } from "@/features/document";
import { sampleDocument } from "@/lib/sample-document";
import type { SigmaDocument } from "@/types/sigma-doc";

import { grabShapeFromBody } from "./body-overlay-entry";
import { installDesktopRuntimeMock } from "./desktop-runtime-mock";

/**
 * 選んだものの操作の札は、紙面と一緒に動く。
 *
 * 札は画面の座標で置く。ポケットやサイドバーを開くと、窓の大きさもスクロールも変わらずに紙面だけが動く。
 * 以前は札が元の場所に残り、「ポケットに追加」を押すたびに、いま選んだものを隠していた。
 */

/** 書式や図形の操作の札と、丸ごと選んだブロックの小さな札。文字を選ぶと、先に小さな札が一瞬出てから入れ替わる。 */
const CARD = ".selection-action-popover--card";
const CHIP = ".selection-action-popover--trailing";
const LINE = '.page-flow .ProseMirror [data-sigma-doc-id="p_line"]';
const FIGURE = '[data-overlay-shape-id="figure"]';

function createDocument(): SigmaDocument {
  const document = structuredClone(sampleDocument);
  document.docId = "doc_e2e_selection_actions_follow";
  document.comments = [];
  document.content = ["p_first", "p_line", "p_last"].map((id) => (
    { type: "paragraph", id, children: [{ type: "text", text: "選ぶ文のある段落です。" }] }
  ));
  document.pageLayout = {
    ...document.pageLayout!,
    overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [{
      id: "figure", type: "geo", x: 260, y: 420, rotation: 0,
      props: { w: 140, h: 80, geo: "rectangle", fill: "solid", color: "#1133cc", labelColor: "#111111", dash: "solid", size: "m" },
    }] as OverlayShape[] } },
  };
  return document;
}

async function pickBlockWithHandle(page: Page): Promise<void> {
  const box = (await page.locator(LINE).first().boundingBox())!;
  const handle = page.locator('.page-block-handle[data-block-id="p_line"]');
  let wiggle = 0;
  await expect.poll(async () => {
    await page.mouse.move(box.x + box.width / 2 + (wiggle % 3), box.y + box.height / 2 + (wiggle % 2));
    wiggle += 1;
    return handle.isVisible();
  }, { intervals: [100, 200, 300] }).toBe(true);
  await handle.click();
  await expect(page.getByRole("menuitem", { name: "この段落を削除" })).toBeVisible();
  await page.keyboard.press("Escape");
}

const pressPocketInCard = (page: Page) => page.locator(CARD).getByRole("button", { name: "ポケットに追加" }).click();

const picks: Record<string, { card: string; target: string; pick: (page: Page) => Promise<void>; addToPocket: (page: Page) => Promise<void> }> = {
  "words in the body": { card: CARD, target: LINE, pick: (page) => page.locator(LINE).first().dblclick({ position: { x: 24, y: 12 } }), addToPocket: pressPocketInCard },
  "a figure": { card: CARD, target: FIGURE, pick: (page) => grabShapeFromBody(page, page.locator(FIGURE).first()), addToPocket: pressPocketInCard },
  // 小さな札には「ポケットに追加」が無い。
  "a whole block": { card: CHIP, target: LINE, pick: pickBlockWithHandle, addToPocket: (page) => page.keyboard.press("ControlOrMeta+Shift+KeyC") },
};

for (const [name, { card, target, pick, addToPocket }] of Object.entries(picks)) {
  test(`the card of ${name} stays with it when the pocket and the sidebar open`, async ({ page }) => {
    await page.addInitScript(() => window.localStorage.clear());
    await page.setViewportSize({ width: 1500, height: 950 });
    await installDesktopRuntimeMock(page, createDocument(), { ai: { enabled: true } });
    await page.goto("/");
    await expect(page.locator(".startup-splash")).toBeHidden();

    const places = async () => ({
      card: (await page.locator(card).boundingBox())!,
      picked: (await page.locator(target).first().boundingBox())!,
    });
    await pick(page);
    await expect(page.locator(card)).toBeVisible();
    let last = "";
    await expect.poll(async () => {
      const previous = last;
      last = JSON.stringify(await places());
      return last === previous;
    }, { message: "札が置かれて、紙面も動かなくなるまで待つ", intervals: [200] }).toBe(true);
    const before = await places();

    /** 選んだものから見た札の位置が、はじめからどれだけ離れたか。 */
    const strayed = async () => {
      const now = await places();
      return Math.hypot(
        now.card.x - now.picked.x - (before.card.x - before.picked.x),
        now.card.y - now.picked.y - (before.card.y - before.picked.y),
      );
    };
    await addToPocket(page);
    await expect.poll(async () => (await places()).picked.y - before.picked.y, "ポケットが開いて、紙面が下がる").toBeGreaterThan(40);
    await expect.poll(strayed, "札も同じだけ下がる").toBeLessThan(1.5);

    await page.getByRole("button", { name: "サイドバーを開く" }).click();
    await expect.poll(async () => before.picked.x - (await places()).picked.x, "サイドバーが開いて、紙面が左へ寄る").toBeGreaterThan(40);
    await expect.poll(strayed, "札も同じだけ寄る").toBeLessThan(1.5);
  });
}

test("the card of selected words stays under them when the zoom is changed from the keyboard", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.clear());
  await page.setViewportSize({ width: 1500, height: 950 });
  await installDesktopRuntimeMock(page, createDocument(), { ai: { enabled: true } });
  await page.goto("/");
  await expect(page.locator(".startup-splash")).toBeHidden();
  const line = page.locator(LINE).first();
  await picks["words in the body"].pick(page);
  await expect(page.locator(CARD)).toBeVisible();
  const gapBelowWords = async () => {
    const [card, words] = [(await page.locator(CARD).boundingBox())!, (await line.boundingBox())!];
    return card.y - (words.y + words.height);
  };
  await expect.poll(gapBelowWords, "札は選んだ文のすぐ下に出る").toBeGreaterThanOrEqual(0);
  const width = (await line.boundingBox())!.width;

  // 1 段だけなら紙面はスクロールしない。測り直すきっかけは、拡大率の変化しかない。
  await page.keyboard.press("ControlOrMeta+Equal");
  await expect.poll(async () => (await line.boundingBox())!.width, "拡大されて、行が広くなる").toBeGreaterThan(width * 1.05);
  await expect.poll(gapBelowWords, "札は選んだ文の下にあり、文を隠さない").toBeGreaterThanOrEqual(0);
});
