import { expect, test, type Page } from "@playwright/test";
import { chance, scribble, written } from "../../../desktop/tests/fixtures/scribbles";
import { addPage, button, givePen, line, LONG, open, reopen, sample, saved, shape, strokes, stylus, text } from "./notebook";

/**
 * Strokes stay on the page for a moment before they become part of the note. Whatever comes right after them
 * has to find them all the same, in the order they were written.
 */
type Spot = readonly [number, number, number?];
const X = 220, Y = 560;
const note = (shapes: object[] = []) => sample([text("p_a", LONG), text("p_b", LONG)], shapes, "2.1");
const sheets = (shapes: object[] = []) => {
  const doc = sample([text("p_a", LONG), { ...text("p_b", LONG), pagination: { break: true } }], shapes.length ? shapes : [box("none", 0, 0)], "2.1");
  if (!shapes.length) doc.pageLayout!.overlay.overlaySnapshot.shapes = [];
  return { ...doc, pageLayout: { ...doc.pageLayout, sections: [{ id: "s_1", startBlockId: "p_a" }, { id: "s_2", startBlockId: "p_b" }] } };
};
const box = (id: string, x: number, y: number) => ({ type: "geo", id, x, y, stackLayer: "foreground",
  props: { geo: "rectangle", w: 120, h: 60, color: "#1e263b", fill: "none", labelColor: "black", dash: "solid", size: "m" } });
const pages = async (page: Page) => (await page.locator(".notebook-count").innerText()).replaceAll(" ", "");

/** Strokes one right after the other. It comes back while they still wait, and says how many of them the file has. */
async function dash(page: Page, list: readonly (readonly Spot[])[]) {
  await givePen(page);
  const kept = await page.evaluate(async lines => {
    const app = (detail: boolean) => window.dispatchEvent(new CustomEvent("sigma-writing", { detail }));
    for (const points of lines) {
      const at = ([x, y]: readonly (number | undefined)[]) => [x!, y!] as const, time = (i: number) => points[i][2];
      app(true);
      window.pen("pointerdown", at(points[0]), {}, time(0));
      points.forEach((p, i) => window.pen("pointermove", at(p), {}, time(i)));
      window.pen("pointerup", at(points[points.length - 1]), {}, time(points.length - 1));
      app(false);
      await new Promise(r => setTimeout(r, 40));
    }
    const doc = JSON.parse(localStorage.getItem("sigma-ipad")!);
    return (doc.ink?.chunks ?? []).reduce((n: number, chunk: { strokes: unknown[] }) => n + chunk.strokes.length, 0) + (doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).filter((s: { type: string }) => s.type !== "inkLayer").length;
  }, list);
  return kept as number;
}
/** Letters 26 points high. */
const letters = (value: string, x = X, y = Y) => written(chance(1), value, x, y, 26)
  .map(({ x: left, y: top, props }) => props.points.flatMap((p, i, all): Spot[] => {
    const from = all[i - 1];
    return from ? line(left + from.x, top + from.y, left + p.x, top + p.y, 5).slice(1) : [[left + p.x, top + p.y]];
  }));
const three = [0, 1, 2].map(i => line(X + 60 * i, Y, X + 60 * i + 40, Y + 6));

test("書いた直後にぐちゃぐちゃに書くと、書いたばかりの字が消え、取り消し1回で戻る", async ({ page }) => {
  await open(page, note());
  const ink = letters("73");
  const rubbed = scribble(chance(3), [X - 4, Y - 4, 54, 32], { passes: 14 }).map((p): Spot => [p.x, p.y, p.time! + 1]);
  expect(await dash(page, [...ink, rubbed])).toBe(0);
  await page.waitForTimeout(500);
  expect(await strokes(page)).toHaveLength(0);
  await expect(page.locator(".notebook-live")).toHaveCount(0);
  await page.evaluate(() => { window.dispatchEvent(new CustomEvent("sigma-undo", { detail: true })); });
  await expect.poll(async () => (await strokes(page)).length).toBe(ink.length);
  // One more step takes the last stroke away, not all of them.
  await page.evaluate(() => { window.dispatchEvent(new CustomEvent("sigma-undo", { detail: true })); });
  await expect.poll(async () => (await strokes(page)).length).toBe(ink.length - 1);
});

test("書いた直後の消しゴムは、書いたばかりの線に効く", async ({ page }) => {
  await open(page, note());
  expect(await dash(page, three)).toBe(0);
  await button(page, "消しゴム").click();
  await stylus(page, line(X + 80, Y - 20, X + 80, Y + 30));
  const left = await strokes(page);
  expect(left).toHaveLength(2);
  await button(page, "取り消す").click();
  await expect.poll(async () => (await strokes(page)).length).toBe(3);
  await button(page, "取り消す").click();
  await expect.poll(async () => (await strokes(page)).length).toBe(2);
});

test("書いた直後のなげなわは、書いたばかりの線を囲んで動かす", async ({ page }) => {
  await open(page, note());
  expect(await dash(page, three)).toBe(0);
  await button(page, "なげなわ").click();
  await stylus(page, [...line(X - 20, Y - 20, X + 105, Y - 20), ...line(X + 105, Y - 20, X + 105, Y + 40), ...line(X + 105, Y + 40, X - 20, Y + 40), ...line(X - 20, Y + 40, X - 20, Y - 15)]);
  await stylus(page, line(X + 20, Y + 20, X + 20, Y + 120));
  const all: { id: string }[] = await strokes(page);
  expect(all).toHaveLength(3);
  // Where a stroke lies is said by what it is fixed to, not by its points.
  const tops = await Promise.all(all.map(async s => (await shape(page, s.id)).y));
  const top = tops.map(y => Math.round(y - Math.min(...tops)));
  expect(top.filter(y => y > 90 && y < 110)).toHaveLength(2);
});

test("書いた直後にほかのページへ移っても、線は書いた所に残る", async ({ page }) => {
  await open(page, sheets());
  expect(await dash(page, three)).toBe(0);
  await button(page, "ページ一覧").click();
  await expect(page.locator(".notebook-thumb").first().locator("[data-ink-brush]")).toHaveCount(3);
  await button(page, "2 ページ").click();
  await expect.poll(() => pages(page)).toBe("2/2");
  const pins = (await strokes(page)).map((s: { props: { ink: { pin?: { type: string } } } }) => s.props.ink.pin?.type);
  expect(pins).toHaveLength(3);
  expect(pins.every(Boolean)).toBe(true);
  await reopen(page);
  expect(await strokes(page)).toHaveLength(3);
});

test("書いた直後に途中へページを足しても、次のページの図は自分の紙と一緒に動く", async ({ page }) => {
  // It lies on the second sheet and is fixed to the paper, as the pages of a PDF are.
  await open(page, sheets([{ ...box("figure", 300, 1147 + 700), anchor: { type: "page" }, locked: true }]));
  // A note begins with its blank edge under the islands. The place is measured from the very top.
  await page.evaluate(() => { document.querySelector(".editor-canvas")!.scrollTop = 0; });
  const before = (await shape(page, "figure")).y;
  const sheet = await page.locator(".editor-canvas .page-canvas").evaluate((el: HTMLElement) =>
    Number(el.dataset.pageStride) * el.getBoundingClientRect().width / el.offsetWidth);
  expect(await dash(page, three)).toBe(1);
  await expect(page.locator(".notebook-live")).toHaveCount(3, { timeout: 100 });
  await addPage(page);
  await expect.poll(async () => (await pages(page)).split("/")[1]).toBe("3");
  await expect.poll(async () => (await strokes(page)).length).toBe(4);
  // The view glides to the new page: it is put back until it stays there.
  await expect.poll(async () => {
    await page.evaluate(() => { document.querySelector(".editor-canvas")!.scrollTop = 0; });
    return Math.abs((await shape(page, "figure")).y - before - sheet);
  }).toBeLessThan(2);
});

test("書いた直後にPDFの画面を開いても、書いたばかりの線がある", async ({ page }) => {
  await open(page, note());
  expect(await dash(page, three)).toBe(0);
  await button(page, "その他").click();
  await page.locator(".notebook-pop").getByRole("button", { name: "PDFにする" }).click();
  await expect(page.locator(".preview-drawer .paged-surface-pages [data-ink-brush]")).toHaveCount(3);
});

test("書いた直後に題名を変えても、線も題名も残る", async ({ page }) => {
  await open(page, note());
  expect(await dash(page, three)).toBe(0);
  await button(page, "その他").click();
  await button(page, "名前を変える").click();
  await page.getByRole("textbox", { name: "名前" }).fill("極限の演習");
  await page.getByRole("dialog", { name: "名前を変える" }).getByRole("button", { name: "閉じる" }).click();
  await expect.poll(async () => (await saved(page)).metadata.title).toBe("極限の演習");
  expect(await strokes(page)).toHaveLength(3);
  await reopen(page);
  expect(await strokes(page)).toHaveLength(3);
});

for (const leaving of ["sigma-flush", "pagehide", "visibilitychange"]) {
  test(`書いた直後に閉じても、線はすべてファイルに入る（${leaving}）`, async ({ page }) => {
    await open(page, note());
    expect(await dash(page, three)).toBe(0);
    const kept = await page.evaluate(async name => {
      if (name === "visibilitychange") {
        Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
        document.dispatchEvent(new Event(name));
      } else window.dispatchEvent(new CustomEvent(name, { detail: true }));
      // The app writes the file as soon as the page has answered.
      await new Promise(r => setTimeout(r));
      const doc = JSON.parse(localStorage.getItem("sigma-ipad")!);
      return (doc.ink?.chunks ?? []).reduce((n: number, chunk: { strokes: unknown[] }) => n + chunk.strokes.length, 0) + (doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).filter((s: { type: string }) => s.type !== "inkLayer").length;
    }, leaving);
    expect(kept).toBe(3);
  });
}
