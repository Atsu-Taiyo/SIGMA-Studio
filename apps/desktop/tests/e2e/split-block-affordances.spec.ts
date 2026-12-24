import { expect, test, type Locator, type Page } from "@playwright/test";

import type { SigmaBlock, SigmaDocument } from "@/features/document";
import { createBoxBlock } from "@/lib/box-blocks";

import { installDesktopRuntimeMock } from "./desktop-runtime-mock";
import { nextFrame } from "./frames";
import { selectUiOptionInPage } from "./ui-select";

/**
 * ページ・段をまたぐブロックの操作部品 (＋ の挿入線・ドロップ先の線・選択の枠)。
 *
 * またぐブロックは帯に分けて描かれる。帯の切れ目はブロックの端ではないので、そこには何も足せない。
 * 位置の期待値は、操作部品ではなく実際に描かれている帯 (切り取り枠) の矩形から取る。
 */

const LINE = ".page-block-insert-line";

function paragraph(id: string, lines: number): SigmaBlock {
  return {
    type: "paragraph",
    id,
    children: [{ type: "text", text: Array.from({ length: lines }, (_, index) => `${id} の ${index + 1} 行目`).join("\n") }],
  } as SigmaBlock;
}

function box(id: string, blocks: SigmaBlock[]): SigmaBlock {
  return { ...createBoxBlock("fancybox", "", { id, bodyId: "unused" }), blocks } as SigmaBlock;
}

const splitBox = () => box("box", [paragraph("b1", 8), paragraph("b2", 8), paragraph("b3", 4)]);

function documentOf(content: SigmaBlock[], columnCount: number): SigmaDocument {
  return {
    version: "2.0",
    docId: "doc_e2e_split_affordances",
    metadata: { title: "またぐブロックの操作" },
    content,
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

async function open(page: Page, document: SigmaDocument, zoom = "100"): Promise<void> {
  await page.setViewportSize({ width: 1500, height: 1000 });
  await page.addInitScript(() => window.localStorage.clear());
  await installDesktopRuntimeMock(page, document);
  await page.goto("/");
  await expect(page.locator(".startup-splash")).toBeHidden();
  await page.evaluate(() => globalThis.document.fonts.ready);
  await expect(page.locator(".editor-box-fragment-viewport").first()).toBeAttached();
  if (zoom !== "100") {
    await selectUiOptionInPage(page, "ズーム", zoom);
    await expect.poll(() => page.locator(".page-canvas").evaluate((canvas: HTMLElement) => (
      Math.round((canvas.getBoundingClientRect().width / canvas.offsetWidth) * 100)
    ))).toBe(Number(zoom));
  }
  await page.waitForTimeout(400);
}

interface Band { left: number; right: number; top: number; bottom: number }

/** 実際に描かれている帯 (最初の帯は切り取られた正本、続きは表示枠)。読む順。 */
async function bands(page: Page, id: string): Promise<Band[]> {
  return page.evaluate((blockId) => {
    const source = document.querySelector<HTMLElement>(`.page-flow [data-box-fragment-source-id="${blockId}"]`)!;
    const rect = source.getBoundingClientRect();
    const scale = rect.height / source.offsetHeight;
    const visible = Number.parseFloat(getComputedStyle(source).getPropertyValue("--text-flow-box-fragment-visible-height"));
    const viewports = Array.from(document.querySelectorAll<HTMLElement>(`.editor-box-fragment-viewport[data-box-source-id="${blockId}"]`))
      .sort((a, b) => Number(a.dataset.boxFragmentIndex) - Number(b.dataset.boxFragmentIndex))
      .map((viewport) => viewport.getBoundingClientRect());
    return [{ left: rect.left, right: rect.right, top: rect.top, bottom: rect.top + visible * scale }, ...viewports]
      .map(({ left, right, top, bottom }) => ({ left, right, top, bottom }));
  }, id);
}

/** 帯の辺が画面の中ほどに来るまで紙面を送り、送った後の帯を返す。 */
async function reveal(page: Page, id: string, index: number, edge: "top" | "bottom"): Promise<Band> {
  const y = (await bands(page, id)).at(index)![edge];
  await page.locator(".editor-canvas").first().evaluate((scroller, target) => {
    const rect = scroller.getBoundingClientRect();
    scroller.scrollTop += target - (rect.top + rect.height / 2);
  }, y);
  await page.waitForTimeout(120);
  return (await bands(page, id)).at(index)!;
}

async function approach(page: Page, x: number, y: number): Promise<void> {
  await page.mouse.move(x, y - 12);
  await page.waitForTimeout(50);
  await page.mouse.move(x, y);
  await page.waitForTimeout(120);
}

async function savedContent(page: Page): Promise<Array<SigmaBlock & { blocks?: SigmaBlock[] }>> {
  return page.evaluate(() => JSON.parse(localStorage.getItem("sigma-studio:e2e-document") ?? "{\"content\":[]}").content);
}

async function expectLineAt(page: Page, band: Band, edge: "top" | "bottom"): Promise<void> {
  await expect(page.locator(LINE)).toHaveCount(1);
  const line = (await page.locator(LINE).boundingBox())!;
  expect(Math.abs(line.y - band[edge])).toBeLessThanOrEqual(3);
  expect(Math.abs(line.x - band.left)).toBeLessThanOrEqual(3);
  expect(Math.abs(line.x + line.width - band.right)).toBeLessThanOrEqual(3);
}

for (const columnCount of [1, 2]) {
  for (const zoom of ["100", "150"]) {
    test(`the plus of a split box sits only on its real edges (${columnCount} column, ${zoom}%)`, async ({ page }) => {
      await open(page, documentOf([paragraph("before", 4), splitBox(), paragraph("after", 2)], columnCount), zoom);
      const count = (await bands(page, "box")).length;
      expect(count).toBeGreaterThanOrEqual(3);

      // 切れ目: 最初の帯の下、途中の帯の上下、最後の帯の上。どれも文書の境目ではない。
      for (let index = 0; index < count; index += 1) {
        for (const edge of ["top", "bottom"] as const) {
          if ((index === 0 && edge === "top") || (index === count - 1 && edge === "bottom")) continue;
          const band = await reveal(page, "box", index, edge);
          await approach(page, band.left + 60, band[edge] + (edge === "top" ? 3 : -3));
          await expect(page.locator(LINE), `band ${index} ${edge}`).toHaveCount(0);
        }
      }

      const first = await reveal(page, "box", 0, "top");
      await approach(page, first.left + 60, first.top + 2);
      await expectLineAt(page, first, "top");

      const last = await reveal(page, "box", -1, "bottom");
      await approach(page, last.left + 60, last.bottom - 3);
      await expectLineAt(page, last, "bottom");
      await page.locator(".page-block-insert-button").click();
      await page.keyboard.type("ここに追加");
      await expect.poll(async () => (await savedContent(page)).map((block) => block.id).filter((id) => ["before", "box", "after"].includes(id)))
        .toEqual(["before", "box", "after"]);
      await expect.poll(async () => JSON.stringify((await savedContent(page))[2])).toContain("ここに追加");
    });
  }
}

test("pressing the plus above the first band adds before the box", async ({ page }) => {
  await open(page, documentOf([paragraph("before", 4), splitBox(), paragraph("after", 2)], 1));
  const first = await reveal(page, "box", 0, "top");
  await approach(page, first.left + 60, first.top + 2);
  await page.locator(".page-block-insert-button").click();
  await page.keyboard.type("枠の前");
  await expect.poll(async () => JSON.stringify((await savedContent(page))[1])).toContain("枠の前");
  expect((await savedContent(page))[2].id).toBe("box");
});

test("a split box that ends the document can be followed from its last band", async ({ page }) => {
  await open(page, documentOf([paragraph("before", 4), splitBox()], 1));
  const last = await reveal(page, "box", -1, "bottom");
  await approach(page, last.left + 60, last.bottom - 3);
  await expectLineAt(page, last, "bottom");
  await page.locator(".page-block-insert-button").click();
  await expect.poll(async () => (await savedContent(page)).length).toBe(3);
  expect((await savedContent(page))[1].id).toBe("box");
});

test("an inner box that ends in the last band adds inside the outer box", async ({ page }) => {
  const outer = box("outer", [paragraph("o1", 2), box("inner", [paragraph("i1", 8), paragraph("i2", 10)]), paragraph("o2", 2)]);
  await open(page, documentOf([paragraph("before", 2), outer, paragraph("after", 2)], 2));

  const cut = await reveal(page, "outer", 0, "bottom");
  await approach(page, cut.left + 80, cut.bottom - 3);
  await expect(page.locator(LINE)).toHaveCount(0);

  await reveal(page, "outer", -1, "top");
  const inner = (await page.locator('.editor-box-fragment-viewport [data-sigma-doc-id="inner"]').last().boundingBox())!;
  await approach(page, inner.x + 80, inner.y + inner.height - 3);
  await expect(page.locator(LINE)).toHaveCount(1);
  expect(Math.abs((await page.locator(LINE).boundingBox())!.y - (inner.y + inner.height))).toBeLessThanOrEqual(3);
  await page.locator(".page-block-insert-button").click();
  await expect.poll(async () => (await savedContent(page))[1].blocks?.length).toBe(4);
  expect((await savedContent(page))[1].blocks!.map((block) => block.type)).toEqual(["paragraph", "boxBlock", "paragraph", "paragraph"]);
  expect((await savedContent(page))[1].blocks![3].id).toBe("o2");
});

function splitProblem(): SigmaBlock {
  return {
    type: "problem", id: "problem", tags: [], lead: [],
    prompt: [paragraph("q1", 2), box("box", [paragraph("b1", 8), paragraph("b2", 10)])],
    hints: [], solution: [paragraph("s1", 3)],
    frame: { enabled: true, styleId: "doublebox" },
  } as unknown as SigmaBlock;
}

for (const columnCount of [1, 2]) {
  test(`a problem holding a split box never draws the plus away from the pointer (${columnCount} column)`, async ({ page }) => {
    await open(page, documentOf([paragraph("before", 2), splitProblem(), paragraph("after", 2)], columnCount));
    await page.setViewportSize({ width: 1500, height: 1700 });
    await page.waitForTimeout(400);
    const canvas = (await page.locator(".page-canvas").boundingBox())!;
    const xs = [...new Set((await bands(page, "box")).map((band) => Math.round(band.left + 60)))];
    const strays: string[] = [];
    // 領域の間は 2px ほどしか空かないので、等間隔の走査に領域の端のすぐ外を足す。
    const areaEdges = await page.locator("[data-problem-area]").evaluateAll((areas) => areas.flatMap((area) => {
      const { top, bottom } = area.getBoundingClientRect();
      return [top - 1, bottom + 1];
    }));
    const limit = Math.min(canvas.y + canvas.height, 1690);
    const ys = [...areaEdges.filter((y) => y < limit)];
    for (let y = canvas.y + 40; y < limit; y += 6) ys.push(y);
    for (const x of xs) {
      for (const y of ys.sort((a, b) => a - b)) {
        await page.mouse.move(x, y);
        // 当たり判定は同期で決まり、次の描画で線が出る。
        const line = await page.evaluate((selector) => new Promise<{ top: number; left: number; right: number } | null>((resolve) => {
          requestAnimationFrame(() => {
            const rect = document.querySelector(selector)?.getBoundingClientRect();
            resolve(rect ? { top: rect.top, left: rect.left, right: rect.right } : null);
          });
        }), LINE);
        if (line && (Math.abs(line.top - y) > 24 || x < line.left || x > line.right)) strays.push(`${x},${Math.round(y)} -> ${Math.round(line.top)}`);
      }
    }
    expect(strays).toEqual([]);

    // 問題文の要素は切り取られず、最後のブロックより下の何も無い所まで伸びている。そこは問題の端ではない。
    const after = (await page.locator('.page-flow [data-sigma-doc-id="after"]').boundingBox())!;
    for (let y = after.y + after.height + 24; y < limit - 40; y += 6) {
      await page.mouse.move(after.x + 60, y);
      await nextFrame(page, 2);
      expect(await page.locator(LINE).count(), `empty paper at ${Math.round(y)}`).toBe(0);
    }
  });
}

async function grab(page: Page, target: Locator, id: string): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  const handle = page.locator(`.page-block-handle[data-block-id="${id}"]`);
  let wiggle = 0;
  await expect.poll(async () => {
    const rect = (await target.boundingBox())!;
    await page.mouse.move(rect.x + 60 + (wiggle++ % 3), rect.y + rect.height / 2);
    return handle.isVisible();
  }).toBe(true);
  const grip = (await handle.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
}

test("a drop line is never drawn on a cut, and lands where it is drawn", async ({ page }) => {
  await open(page, documentOf([paragraph("mover", 1), paragraph("before", 3), splitBox(), paragraph("after", 2)], 2));
  await grab(page, page.locator('.page-flow [data-sigma-doc-id="mover"]'), "mover");
  const all = await bands(page, "box");
  const dropLine = page.locator('.page-block-drop-line');

  for (const band of all.slice(0, -1)) {
    await page.mouse.move(band.left + 130, band.bottom - 20, { steps: 4 });
    await page.mouse.move(band.left + 130, band.bottom - 3, { steps: 3 });
    await page.waitForTimeout(80);
    if (await dropLine.count() > 0) {
      const line = (await dropLine.boundingBox())!;
      expect(Math.abs(line.y - band.bottom)).toBeGreaterThan(6);
    }
  }
  const last = all.at(-1)!;
  await page.mouse.move(last.left + 130, last.bottom - 20, { steps: 4 });
  await page.mouse.move(last.left + 130, last.bottom - 2, { steps: 3 });
  await expect(dropLine).toHaveCount(1);
  await expect.poll(async () => Math.abs((await dropLine.boundingBox())!.y - last.bottom)).toBeLessThanOrEqual(3);
  await page.mouse.up();
  await expect.poll(async () => (await savedContent(page)).map((block) => block.id)).toEqual(["before", "box", "mover", "after"]);
});

test("selecting a split problem outlines each band, not the space between pages", async ({ page }) => {
  await open(page, documentOf([paragraph("before", 2), splitProblem(), paragraph("after", 2)], 2));
  const number = page.locator('[data-problem-id="problem"][data-problem-area="lead"]').first();
  const rect = (await number.boundingBox())!;
  await page.mouse.move(rect.x + 60, rect.y + 2);
  const handle = page.locator('.page-block-handle[data-block-id="problem"]');
  await expect(handle).toBeVisible();
  await handle.click();
  const outlines = page.locator(".page-block-selection-outline");
  await expect(outlines).toHaveCount(3);
  const boxes = await Promise.all((await outlines.all()).map(async (outline) => (await outline.boundingBox())!));
  const all = await bands(page, "box");
  // 2 段目の帯は 2 段目の幅だけ、どの帯もページの境目を越えない。
  expect(Math.abs(boxes[1].x - all[1].left)).toBeLessThanOrEqual(24);
  for (const [index, outline] of boxes.entries()) {
    expect(outline.width).toBeLessThan(320);
    expect(outline.y + outline.height).toBeGreaterThanOrEqual(all[index].bottom - 4);
  }
  const sheets = await page.locator(".a4-page-sheet").evaluateAll((items) => items.map((item) => item.getBoundingClientRect().bottom));
  expect(boxes[0].y + boxes[0].height).toBeLessThan(sheets[0]);
});
