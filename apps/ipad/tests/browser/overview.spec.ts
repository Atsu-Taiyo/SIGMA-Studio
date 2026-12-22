import { loadavg } from "node:os";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { filledNote, openInApp } from "./fixtures";
import { button, line, LONG, open, pencil, sample, text } from "./notebook";

export const shot = async (page: Page, name: string) => {
  if (!process.env.SIGMA_OVERVIEW_SHOTS) return;
  await page.waitForFunction(() => [...document.querySelectorAll(".notebook-thumbs > button")].every(cell => {
    const box = cell.getBoundingClientRect();
    return box.bottom < 60 || box.top > innerHeight - 60 || cell.querySelector(".notebook-thumb");
  }));
  await page.screenshot({ path: resolve(process.env.SIGMA_OVERVIEW_SHOTS, name + ".png"), scale: "css" });
};

function pages(count: number, strokes: number) {
  const doc = filledNote(count, strokes);
  // A sheet pin stores a local offset, whereas the shape's fallback y is in the whole note.
  for (const s of doc.pageLayout.overlay.overlaySnapshot.shapes) s.props.ink.pin.dy = s.y % 1147;
  return doc;
}

test("50ページ・5千画で最初の紙面が出るまで", async ({ page }) => {
  await openInApp(page, pages(50, 100));
  await expect(page.locator(".notebook-count")).toHaveText("1 / 50");
  for (const run of ["cold", "warm"]) {
    const load = loadavg();
    const elapsed = await page.evaluate(async () => {
      const start = performance.now();
      document.querySelector<HTMLButtonElement>(".notebook-count")!.click();
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      while (document.querySelectorAll(".notebook-thumbs [aria-current] [data-ink-brush]").length < 100) await frame();
      await frame();
      await frame();
      return performance.now() - start;
    });
    console.log({ run, load, elapsed });
    await expect(page.locator(".notebook-thumb").first().locator("[data-ink-brush]")).toHaveCount(100);
    expect(await page.locator(".notebook-thumb").count()).toBeLessThan(50);
    await button(page, "ページ一覧を閉じる").click();
  }
});

test("全画面の一覧と拡大、移動、何も変えずに閉じる", async ({ page }) => {
  const doc = pages(24, 4);
  doc.pageLayout.background = "lines";
  doc.pageLayout.sections.forEach((section, i) => Object.assign(section, { background: ["lines","cornell","grid","none"][i % 4] }));
  doc.content = doc.content.map((block, i) => ({ ...block, ...text("p_" + i, (i + 1) + "　" + LONG.repeat(1 + i % 4)) }));
  await open(page, doc);
  await pencil(page, line(150, 400, 350, 460));
  await button(page, "ページ一覧").click();
  await expect(button(page, "1 ページ").locator("[data-ink-brush]")).toHaveCount(5);
  await button(page, "22 ページ").click();
  await expect(page.locator(".notebook-count")).toHaveText("22 / 24");
  const location = () => page.locator(".editor-canvas").evaluate(el =>
    [el.scrollLeft, el.scrollTop, el.querySelector(".page-canvas")!.getBoundingClientRect().width]);
  await expect.poll(async () => (await location())[1]).toBeGreaterThan(24000);
  await page.evaluate(async () => {
    const el = document.querySelector(".editor-canvas")!;
    let top;
    do {
      top = el.scrollTop;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    } while (top !== el.scrollTop);
  });
  const before = await location();
  await button(page, "ページ一覧").click();
  const current = button(page, "22 ページ");
  await expect(current).toBeInViewport();
  await expect(current).toHaveAttribute("aria-current", "page");
  await expect(current).toContainText("数列");
  await expect(current.locator("[data-ink-brush]")).toHaveCount(4);
  await button(page, "大きくする").click();
  await expect(current).toBeInViewport();
  await button(page, "ページ一覧を閉じる").click();
  expect(await location()).toEqual(before);
  for (const [name, width, height] of [["landscape",1194,834],["portrait",834,1194],["narrow",375,800]] as const) {
    await page.setViewportSize({ width, height });
    if (width < 600) await button(page, "その他").click();
    await button(page, "ページ一覧").click();
    const list = page.getByRole("dialog", { name: "ページ一覧" });
    await expect(list).toBeVisible();
    await expect(list.locator("[aria-current]")).toBeInViewport();
    await expect(list.locator("[aria-current] [data-ink-brush]")).toHaveCount(4);
    expect(await list.evaluate(el => [el.clientWidth, el.clientHeight, el.scrollWidth])).toEqual([width, height, width]);
    await shot(page, name);
    await button(page, "ページ一覧を閉じる").click();
  }
});

test("区間のない教材も、自動で次の紙に流れる教材も、閲覧と移動だけ", async ({ page }) => {
  const doc = sample(Array.from({ length: 32 }, (_, i) => text("p_"+i, LONG.repeat(2))));
  await open(page, doc);
  await button(page, "ページ一覧").click();
  await expect(button(page, "削除")).toHaveCount(0);
  await expect(button(page, "複製")).toHaveCount(0);
  await button(page, "2 ページ").click();
  await expect(page.locator(".notebook-count")).toHaveText(/^2 /);
});
