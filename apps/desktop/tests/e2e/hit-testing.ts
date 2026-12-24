import { expect, type Locator, type Page } from "@playwright/test";

import { nextFrame } from "./frames";

export interface PagePoint {
  x: number;
  y: number;
}

/** 選んだものの操作の札は、押したり離したりした次のコマでポインタの近くへ動く。動く前に空いて見えた点は、押す時には覆われている。 */
const CARD_MOVE_FRAMES = 2;

/** 要素の中心が画面の上で実際に押せる (ほかの要素に覆われていない)。 */
export async function expectHittable(target: Locator): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  const reached = await target.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return Boolean(hit && (hit === element || element.contains(hit)));
  });
  expect(reached).toBe(true);
}

/**
 * 押すと紙面に届くところまで待って、その点を返す。
 *
 * `page.mouse` は locator の click と違い、スクロールも遮蔽の確認もしない。タブを切り替えた直後は図形が見えても
 * 紙面が押下を受け取れるまでに間があり、図形を選ぶと操作の札がポインタの近くへ出て紙面を覆う。
 */
export async function waitForPointOnPage(page: Page, target: Locator | PagePoint): Promise<PagePoint> {
  const locator = "x" in target ? null : target;
  await locator?.scrollIntoViewIfNeeded();
  let readyPoint: PagePoint | undefined;
  await expect.poll(async () => {
    await nextFrame(page, CARD_MOVE_FRAMES);
    const box = await locator?.boundingBox();
    const point = "x" in target ? target : box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    if (!point) return "座標が未確定";
    const blocker = await page.evaluate(({ x, y }) => {
      const element = window.document.elementFromPoint(x, y);
      if (element?.closest(".page-stack")) return null;
      return element ? `${element.tagName}.${element.classList.item(0) ?? ""}` : "要素なし";
    }, point);
    if (blocker) return `(${Math.round(point.x)}, ${Math.round(point.y)}) の押下先: ${blocker}`;
    readyPoint = point;
    return null;
  }, { message: "紙面のその位置を押せるまで待つ" }).toBeNull();
  return readyPoint!;
}

/**
 * 図形の箱の中で、本文の文字に重ならず、ほかの部品にも、上に載ったほかの文字の箱 (グラフの軸の名前など) にも覆われていない点。
 * `near` は箱の中での割合。
 *
 * 塗りの無い枠とグラフは、本文の文字の上で押すと文字のほうへ渡る (`overlay-canvas/pick-shape-at-point.ts`)。
 * 人は空いているところを見て押すので、割合で決め打ちせず、`near` にいちばん近い空いた点を使う。
 */
export async function openSpotOnShape(page: Page, shape: Locator, near: PagePoint = { x: 0.5, y: 0.5 }): Promise<PagePoint> {
  let spot: PagePoint | null = null;
  await expect.poll(async () => {
    await nextFrame(page, CARD_MOVE_FRAMES);
    const box = await shape.boundingBox();
    if (!box) return false;
    const id = await shape.evaluate((element) => element.closest("[data-overlay-shape-id]")?.getAttribute("data-overlay-shape-id"));
    spot = await page.evaluate(({ box, near, id }) => {
      // 文字の箱は、まわり 8px まで押せる (`features/drawing/shape-hit-test.ts`)。
      const labels = Array.from(document.querySelectorAll(".overlay-shape-text[data-overlay-shape-id]"))
        .filter((label) => label.getAttribute("data-overlay-shape-id") !== id)
        .map((label) => label.getBoundingClientRect());
      const letters: DOMRect[] = [];
      for (const root of document.querySelectorAll('.page-flow [contenteditable="true"]')) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          range.selectNodeContents(node);
          letters.push(...range.getClientRects());
        }
      }
      const open = ({ x, y }: { x: number; y: number }) => {
        const hit = document.elementFromPoint(x, y);
        return Boolean(hit?.closest(".page-stack")) && !hit?.closest('button, [class*="handle"]')
          && !labels.some((rect) => x > rect.left - 9 && x < rect.right + 9 && y > rect.top - 9 && y < rect.bottom + 9)
          && !letters.some((rect) => x > rect.left - 4 && x < rect.right + 4 && y > rect.top - 8 && y < rect.bottom + 8);
      };
      const target = { x: box.x + box.width * near.x, y: box.y + box.height * near.y };
      const steps = Array.from({ length: 17 }, (_, index) => 0.1 + index * 0.05);
      return [target, ...steps.flatMap((fx) => steps.map((fy) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy })))]
        .sort((a, b) => Math.hypot(a.x - target.x, a.y - target.y) - Math.hypot(b.x - target.x, b.y - target.y))
        .find(open) ?? null;
    }, { box, near, id });
    return spot !== null;
  }, { message: "図形の中に、押せる空いたところができるまで待つ" }).toBe(true);
  return spot!;
}

/**
 * つまみの、見えているところ。図形を選ぶと出る操作の札がつまみの一部を覆うことがあり、人は見えている側を掴む。
 *
 * 前の操作の結果が描かれると、つまみは動く。続く2コマで位置が変わらなくなってから決める。
 */
export async function visibleSpotOf(handle: Locator): Promise<PagePoint> {
  let spot: PagePoint | null = null;
  await expect.poll(async () => {
    spot = await handle.evaluate(async (element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      for (let frame = 0; frame < 2; frame += 1) {
        await new Promise(requestAnimationFrame);
        const now = element.getBoundingClientRect();
        if (now.left !== left || now.top !== top || now.width !== width || now.height !== height) return null;
      }
      const center = { x: left + width / 2, y: top + height / 2 };
      const steps = Array.from({ length: 9 }, (_, index) => 0.1 + index * 0.1);
      return steps.flatMap((fx) => steps.map((fy) => ({ x: left + width * fx, y: top + height * fy })))
        .sort((a, b) => Math.hypot(a.x - center.x, a.y - center.y) - Math.hypot(b.x - center.x, b.y - center.y))
        .find(({ x, y }) => element.contains(document.elementFromPoint(x, y))) ?? null;
    });
    return spot !== null;
  }, { message: "つまみのどこかが見えて、動かなくなるまで待つ" }).toBe(true);
  return spot!;
}

/** 段落の文字の上で、いま紙面に届くところ。選んだものの操作の札が、段落の一部を覆うことがある。 */
export async function visibleSpotOnText(block: Locator): Promise<PagePoint> {
  await block.scrollIntoViewIfNeeded();
  let spot: PagePoint | null = null;
  await expect.poll(async () => {
    await nextFrame(block.page(), CARD_MOVE_FRAMES);
    spot = await block.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return Array.from(range.getClientRects())
        .flatMap(({ left, top, width, height }) => [0.1, 0.3, 0.5, 0.7, 0.9].map((ratio) => ({ x: left + width * ratio, y: top + height / 2 })))
        .find(({ x, y }) => {
          const hit = document.elementFromPoint(x, y);
          return Boolean(hit?.closest(".page-stack")) && !hit?.closest('button, [class*="handle"]');
        }) ?? null;
    });
    return spot !== null;
  }, { message: "段落の文字のどこかを押せるまで待つ" }).toBe(true);
  return spot!;
}

/** 表のセルを押す。編集の欄は押した後で作られるので、フォーカスが入るまで待つ。その前に打った字は失われる。 */
export async function clickCell(cell: Locator): Promise<void> {
  await cell.click();
  await expect(cell.locator('.ProseMirror[contenteditable="true"]')).toBeFocused();
}

/** 段落の最後の文字のすぐ後ろを押す。行の右端は、選んだ図形の操作の札が覆っていることがある。 */
export async function clickAfterLastLetter(page: Page, block: Locator): Promise<void> {
  await block.scrollIntoViewIfNeeded();
  const end = await block.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let last: DOMRect | null = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      range.selectNodeContents(node);
      last = Array.from(range.getClientRects()).at(-1) ?? last;
    }
    const rect = last ?? element.getBoundingClientRect();
    return { x: rect.right + 2, y: rect.top + rect.height / 2 };
  });
  const point = await waitForPointOnPage(page, end);
  await page.mouse.click(point.x, point.y);
}
