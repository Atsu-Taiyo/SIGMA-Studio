import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { chance, scribble, written } from "../../../desktop/tests/fixtures/scribbles";
import { bodyOf, button, pick, givePen, glyph, line, LONG, open, reopen, sample, saved, strokes, stylus, text, writingSettings } from "./notebook";

type Spot = [number, number];
const X = 220, Y = 560;
const note = (shapes: object[] = []) => sample([text("p_a", LONG), text("p_b", LONG)], shapes, "2.1");
/** Letters 26 points high, written with the pencil. */
async function write(page: Page, value: string, x = X, y = Y) {
  for (const { x: left, y: top, props } of written(chance(1), value, x, y, 26)) {
    const [first, ...others] = props.points.map(p => [left + p.x, top + p.y] as Spot);
    await stylus(page, others.flatMap((p, i) => { const from = i ? others[i - 1] : first; return line(...from, ...p, 5).slice(i ? 1 : 0); }));
  }
  return (await strokes(page)).length;
}
/** Back and forth as fast as a hand does it. The time goes with the points, as the browser of the tests is slower than that. */
async function over(page: Page, x: number, y: number, width: number, height = 32) {
  const points = scribble(chance(3), [x - 4, y - 4, width, height], { passes: 14 }).map(p => [p.x, p.y, p.time!] as const);
  await givePen(page);
  await page.evaluate(list => {
    window.pen("pointerdown", [list[0][0], list[0][1]], {}, 1);
    for (const [px, py, time] of list) window.pen("pointermove", [px, py], {}, time + 2);
    const last = list[list.length - 1];
    window.pen("pointerup", [last[0], last[1]], {}, last[2] + 4);
  }, points);
  await page.waitForTimeout(200);
}
const menu = async (page: Page, name: string) => {
  await writingSettings(page);
  await page.getByRole("switch", { name }).click();
  await page.getByRole("dialog", { name: "設定" }).getByRole("button", { name: "閉じる" }).click();
};
const emit = (page: Page, name: string) => page.evaluate(n => { window.dispatchEvent(new CustomEvent(n, { detail: true })); }, name);

for (const kind of ["ボールペン", "万年筆", "鉛筆"]) {
  test(`${kind}でぐちゃぐちゃに書くと下の字が消え、2本指の1回のたたきで全部戻る`, async ({ page }) => {
    await open(page, note());
    const total = await write(page, "73+2");
    const before = await strokes(page);
    await pick(page, kind);
    // Only the first two letters.
    await over(page, X, Y, 54);
    const left = await strokes(page);
    expect(left).toEqual(before.slice(2));
    expect(left.length).toBeLessThan(total);
    await expect(page.locator(".notebook-live")).toHaveCount(0);
    await emit(page, "sigma-undo");
    await expect.poll(() => strokes(page)).toEqual(before);
    await emit(page, "sigma-redo");
    await expect.poll(() => strokes(page)).toEqual(left);
    await reopen(page);
    expect(await strokes(page)).toEqual(left);
  });
}

test("長い線は隠れた所だけが消え、マーカーとテープも消える", async ({ page }) => {
  await open(page, note());
  await stylus(page, line(120, Y + 13, 620, Y + 15, 60));
  await write(page, "73");
  for (const tool of ["蛍光ペン", "マスキングテープ"]) {
    await pick(page, tool);
    await stylus(page, line(X, Y + 12, X + 46, Y + 13));
  }
  await pick(page, "ボールペン");
  await over(page, X, Y, 56);
  const left = await strokes(page);
  expect(left).toHaveLength(2);
  const ends = left.map((s: { x: number; props: { points: { x: number }[]; ink: { brush: string } } }) => {
    expect(s.props.ink.brush).toBe("pen");
    return s.props.points.map(p => s.x + p.x);
  });
  expect(Math.max(...ends[0])).toBeLessThan(Math.min(...ends[1]) - 40);
});

test("本文の文字と図形は、ぐちゃぐちゃに書いても消えない", async ({ page }) => {
  const box = { type: "geo", id: "box", x: 180, y: 480, stackLayer: "foreground",
    props: { geo: "rectangle", w: 160, h: 60, color: "#1e263b", fill: "none", labelColor: "black", dash: "solid", size: "m" } };
  await open(page, note([box]));
  const before = await saved(page), at = await glyph(page, "数列");
  await over(page, at.x, at.y, 80, 24);
  await over(page, 190, 490, 90, 40);
  const after = await saved(page);
  expect(bodyOf(after)).toEqual(bodyOf(before));
  const all = await strokes(page);
  // Nothing written lies there, so both scribbles are strokes like any other.
  expect(all).toHaveLength(3);
  expect(all.some((s: { id: string }) => s.id === "box")).toBe(true);
});

test("消しゴムの「何を消すか」でペンを切っても、ぐちゃぐちゃに書けば消える", async ({ page }) => {
  await open(page, note());
  await write(page, "73+2");
  const before = await strokes(page);
  await pick(page, "消しゴム");
  await button(page, "ペンを消す").click();
  await expect(button(page, "ペンを消す")).toHaveAttribute("aria-pressed", "false");
  await pick(page, "ボールペン");
  await over(page, X, Y, 54);
  expect(await strokes(page)).toEqual(before.slice(2));
});

test("白い所のぐちゃぐちゃ、マーカーとテープ、設定を切ったときは、線のまま残る", async ({ page }) => {
  await open(page, note());
  const total = await write(page, "73");
  await over(page, 480, Y, 60);
  expect(await strokes(page)).toHaveLength(total + 1);
  for (const [i, tool] of ["蛍光ペン", "マスキングテープ"].entries()) {
    await pick(page, tool);
    await over(page, X, Y, 56);
    expect(await strokes(page)).toHaveLength(total + 2 + i);
  }
  await pick(page, "ボールペン");
  await menu(page, "ぐちゃぐちゃに書いて消す");
  await over(page, X, Y, 56);
  expect(await strokes(page)).toHaveLength(total + 4);
  // The choice is kept.
  await reopen(page);
  await over(page, X, Y, 56);
  expect(await strokes(page)).toHaveLength(total + 5);
});

test("斜線の塗りと字の書き直しは消さない", async ({ page }) => {
  await open(page, note());
  const total = await write(page, "8");
  // A region with a curve and an axis, shaded in one go.
  await stylus(page, line(200, 720, 480, 720, 40));
  await stylus(page, Array.from({ length: 41 }, (_, i): Spot => [240 + 4 * i, 690 - 30 * Math.sin(i / 40 * 3.14)]));
  await stylus(page, Array.from({ length: 25 }, (_, i): Spot => [246 + 6 * i, i % 2 ? 718 : 694 - 28 * Math.sin((6 * i + 6) / 160 * 3.14)])
    .flatMap((p, i, all) => i ? line(...all[i - 1], ...p, 6).slice(1) : [p]));
  await write(page, "3", X + 1, Y + 1);
  expect((await strokes(page)).length).toBe(total + 4);
});

test("書いた線の記録は入れた間だけ残り、書き出したファイルにはノートの名前も本文も入らない", async ({ page }) => {
  await open(page, note());
  await write(page, "7");
  await menu(page, "書いた線の記録");
  const before = (await strokes(page)).length, total = await write(page, "73");
  await over(page, X, Y, 56);
  await writingSettings(page);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "書き出す" }).click()]);
  expect(download.suggestedFilename()).toBe("ink-record.json");
  const file = JSON.parse(await readFile(await download.path(), "utf8"));
  expect(file.format).toBe("sigma-ink-record");
  // The strokes written after it was turned on, and the scribble which took the letters away.
  expect(file.strokes).toHaveLength(total - before + 1);
  expect(file.strokes.at(-1)).toMatchObject({ made: "scratch" });
  expect(file.strokes.at(-1).under.length).toBeGreaterThan(0);
  const text = JSON.stringify(file);
  expect(text).not.toContain(LONG.slice(0, 12));
  expect(text).not.toContain("docId");
  // Turned off, the record is gone, and the button with it.
  await page.getByRole("switch", { name: "書いた線の記録" }).click();
  await expect(page.getByRole("button", { name: "書き出す" })).toHaveCount(0);
  await page.getByRole("switch", { name: "書いた線の記録" }).click();
  const [empty] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "書き出す" }).click()]);
  expect(JSON.parse(await readFile(await empty.path(), "utf8")).strokes).toHaveLength(0);
});
