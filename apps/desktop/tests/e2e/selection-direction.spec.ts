import { expect, test, type Page } from "@playwright/test";

import type { SigmaDocument } from "@/types/sigma-doc";

import {
  clearSelection, COLUMN_CASES, createColumnMaterial, createMarginMaterial, createMixedMaterial, createSplitBoxMaterial, dragBetween,
  expectSameInBothDirections, findDirectionDifferences, FOLLOW_UP_CASES, FOLLOW_UPS, MIXED_CASES, PAGE_CASES, pointOf, readBody, readSelection,
  showBlock, SPLIT_BOX_CASES, waitForMaterial,
} from "../helpers/selection-direction";
import { installDesktopRuntimeMock } from "./desktop-runtime-mock";

async function open(page: Page, document: SigmaDocument, lastBlockId: string, size = { width: 1400, height: 1400 }): Promise<void> {
  await page.setViewportSize(size);
  await page.addInitScript(() => window.localStorage.clear());
  await installDesktopRuntimeMock(page, document);
  await page.goto("/");
  await waitForMaterial(page, lastBlockId);
}

test.describe("本文を選ぶ向きを変えても、選ばれる範囲と見た目が変わらない", () => {
  test.setTimeout(240_000);

  for (const [name, cases] of [
    ["段落と余白", MIXED_CASES.slice(0, 8)],
    ["数式・リスト・枠", MIXED_CASES.slice(8, 15)],
    ["枠の中と問題", MIXED_CASES.slice(15)],
  ] as const) {
    test(name, async ({ page }) => {
      await open(page, createMixedMaterial(), "tail_29");
      for (const selection of cases) await expectSameInBothDirections(page, selection);
    });
  }

  test("ページをまたぐ本文と、本文の下の余白", async ({ page }) => {
    await open(page, createMixedMaterial(), "tail_29");
    await showBlock(page, "tail_10");
    await expectSameInBothDirections(page, PAGE_CASES[0]!);
    await showBlock(page, "tail_27");
    await expectSameInBothDirections(page, PAGE_CASES[1]!);
  });

  test("ページをまたぐ枠の中と外", async ({ page }) => {
    await open(page, createSplitBoxMaterial(), "below_2");
    await showBlock(page, "boxed_5");
    for (const selection of SPLIT_BOX_CASES) await expectSameInBothDirections(page, selection);
  });

  test("段組み", async ({ page }) => {
    await open(page, createColumnMaterial(), "col_49");
    for (const selection of COLUMN_CASES) await expectSameInBothDirections(page, selection);
  });

  for (const selection of FOLLOW_UP_CASES) {
    test(`選んだ後の操作: ${selection.name}`, async ({ page }) => {
      await open(page, createMixedMaterial(), "tail_29");
      const original = await readBody(page);
      const from = await pointOf(page, selection.from);
      const to = await pointOf(page, selection.to);
      for (const { name, run } of FOLLOW_UPS) {
        const results: string[] = [];
        for (const [start, end] of [[from, to], [to, from]] as const) {
          await clearSelection(page);
          await dragBetween(page, start, end);
          await page.waitForTimeout(300);
          results.push(await run(page));
          if (name === "コピー") continue;
          for (let step = 0; step < 6 && await readBody(page) !== original; step += 1) await page.keyboard.press("ControlOrMeta+z");
          expect(await readBody(page), `${name}: 元に戻る`).toBe(original);
        }
        expect.soft(results[0], `${name}: 本文が変わる`).not.toBe(original);
        expect.soft(results[1], `${name}: 後ろから前へ選んだとき`).toBe(results[0]);
      }
    });
  }

  test("Shift+クリックと、選んだ後の Shift+矢印", async ({ page }) => {
    await open(page, createMixedMaterial(), "tail_29");
    const first = await pointOf(page, { block: "after_box", at: 66 });
    const last = await pointOf(page, { block: "prompt_1", at: 66 });
    const shiftClick = async (start: typeof first, end: typeof first) => {
      await clearSelection(page);
      await page.mouse.click(start.x, start.y);
      await page.keyboard.down("Shift");
      await page.mouse.click(end.x, end.y);
      await page.keyboard.up("Shift");
      await page.waitForTimeout(500);
      return readSelection(page);
    };
    const forward = await shiftClick(first, last);
    const backward = await shiftClick(last, first);
    expect(forward).toMatchObject({ text: "段落です。 + 問題文の", direction: ">" });
    expect(backward).toEqual({ ...forward, direction: "<" });

    // 動くのは、どちらの向きでもマウスを離した側の端。
    await clearSelection(page);
    await dragBetween(page, first, last);
    await page.keyboard.press("Shift+ArrowRight");
    expect((await readSelection(page)).text).toBe("段落です。 + 問題文の一");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    expect((await readSelection(page)).text).toBe("段落です。 + 問題文");
    await clearSelection(page);
    await dragBetween(page, last, first);
    await page.keyboard.press("Shift+ArrowLeft");
    expect((await readSelection(page)).text).toBe("の段落です。 + 問題文の");
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    expect((await readSelection(page)).text).toBe("落です。 + 問題文の");
  });

  for (const columnCount of [1, 2]) {
    for (const [kind, label] of [["box", "枠"], ["problem", "問題"], ["paragraph", "段落"]] as const) {
      test(`余白・用紙の間・段の間・枠の空きの総当たり: ${columnCount}段で切れ目をまたぐ${label}`, async ({ page }) => {
        test.setTimeout(420_000);
        // macOS の CI の窓の大きさ。
        await open(page, createMarginMaterial(kind, columnCount), "below_3", { width: 1024, height: 645 });
        const { checked, differences } = await findDirectionDifferences(page);
        expect(checked).toBeGreaterThan(80);
        expect(differences).toEqual([]);
      });
    }
  }
});
