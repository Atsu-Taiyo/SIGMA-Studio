import { expect, test, type Page } from "@playwright/test";
import { button, glyph, line, LONG, open, pencil, reopen, sample, saved, shape, strokes, stylus, stylusTap, text } from "./notebook";
import { openInApp } from "./fixtures";

/**
 * The figures of the bar, and what is done with a selection. A figure is drawn with one line of the pencil, taken by
 * a tap on its lines or by the lasso, and kept in the same form as one from the editor of the material.
 */
const note = (shapes: object[] = []) => sample([text("p_a", LONG), text("p_b", LONG)], shapes, "2.1");
const board = () => ({ ...sample([], [], "2.1"), pageLayout: { preset: "A4", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 },
  marginsMm: { top: 18, right: 17, bottom: 18, left: 17 }, canvas: { type: "whiteboard" } } });
type Kept = { id: string; type: string; x: number; y: number; anchor?: { type: string }; props: Record<string, unknown> };
const kept = async (page: Page): Promise<Kept[]> => strokes(page);
const figures = async (page: Page) => (await kept(page)).filter(s => !s.props.ink);
const actions = (page: Page) => page.locator(".notebook-actions");
const action = (page: Page, name: string) => actions(page).getByRole("button", { name, exact: true });
const more = async (page: Page, name: string) => { await action(page, "その他の操作").click(); await page.getByRole("menuitem", { name }).click(); };
const tool = async (page: Page, figure?: string) => {
  if (await button(page, "図形").getAttribute("aria-pressed") !== "true") await button(page, "図形").click();
  if (figure) await button(page, figure).click();
};
const lasso = async (page: Page, [l, t, r, b]: [number, number, number, number]) => {
  if (await button(page, "なげなわ").getAttribute("aria-pressed") !== "true") await button(page, "なげなわ").click();
  await stylus(page, [[l, t], [r, t], [r, b], [l, b], [l, t + 2]]);
};
/** The pencil on a grip. A grip is part of the page of the browser, and is not told by the gestures of the paper. */
const drag = async (page: Page, grip: string, by: [number, number]) => {
  const { x, y, width, height } = (await page.locator(`[data-grip="${grip}"]`).boundingBox())!, from = [x + width / 2, y + height / 2] as const;
  await page.mouse.move(...from); await page.mouse.down();
  await page.mouse.move(from[0] + by[0], from[1] + by[1], { steps: 6 }); await page.mouse.up();
  await page.waitForTimeout(150);
};

test("図形を1本の線で引ける。取り消し1回で消え、開き直しても残る", async ({ page }) => {
  await open(page, note());
  await tool(page);
  await stylus(page, line(200, 420, 420, 560));
  await tool(page, "四角形"); await stylus(page, line(480, 420, 640, 520));
  await tool(page, "座標軸"); await stylus(page, line(200, 640, 460, 860));
  expect((await kept(page)).map(s => s.type)).toEqual(["line", "geo", "graph2dShape"]);
  await button(page, "取り消す").click();
  await expect.poll(async () => (await kept(page)).length).toBe(2);
  await button(page, "やり直す").click();
  await expect.poll(async () => (await kept(page)).length).toBe(3);
  const before = await Promise.all((await kept(page)).map(s => shape(page, s.id)));
  await reopen(page);
  const after = await Promise.all((await kept(page)).map(s => shape(page, s.id)));
  after.forEach((box, i) => { expect(box.x).toBeCloseTo(before[i].x, 0); expect(box.y).toBeCloseTo(before[i].y, 0); expect(box.width).toBeCloseTo(before[i].width, 0); });
});

test("引いている間も、離した後と同じ所に見える", async ({ page }) => {
  await open(page, note());
  await tool(page, "三角形");
  await stylus(page, line(300, 420, 500, 600), { lift: false });
  const seen = (await page.locator(".notebook-preview [data-overlay-shape-id]").boundingBox())!;
  await stylus(page, [[500, 600]], { down: false });
  await expect(page.locator(".notebook-preview [data-overlay-shape-id]")).toHaveCount(0);
  const drawn = await shape(page, (await kept(page))[0].id);
  expect(drawn.x).toBeCloseTo(seen.x, 0); expect(drawn.y).toBeCloseTo(seen.y, 0); expect(drawn.width).toBeCloseTo(seen.width, 0);
});

test("図形・なげなわ・消しゴムの間は、止めても線は形に整わない", async ({ page }) => {
  await open(page, note());
  await tool(page, "四角形");
  // A round line which rests: with the pen it would become a circle.
  const round = Array.from({ length: 40 }, (_, i): [number, number] => [400 + 80 * Math.cos(i / 6), 560 + 80 * Math.sin(i / 6)]);
  await stylus(page, round, { hold: 1100 });
  expect((await kept(page)).map(s => [s.type, s.props.geo ?? s.props.kind])).toEqual([["geo", "rectangle"]]);
  await button(page, "なげなわ").click();
  await stylus(page, round, { hold: 1100 });
  await button(page, "消しゴム").click();
  await stylus(page, round.map(([x, y]): [number, number] => [x + 230, y + 200]), { hold: 1100 });
  expect(await kept(page)).toHaveLength(1);
});

test("引いた線の端から、続けて次の線を引ける", async ({ page }) => {
  await open(page, note());
  await tool(page);
  await stylus(page, line(250, 600, 450, 420)); await stylus(page, line(450, 420, 520, 640)); await stylus(page, line(520, 640, 250, 600));
  expect((await kept(page)).map(s => s.type)).toEqual(["line", "line", "line"]);
  await expect(actions(page)).toHaveCount(0);
});

test("図形をタップすると、つまみとメニューが出て、動かす・大きさを変える・色と太さを変える・消すができる", async ({ page }) => {
  await open(page, note());
  await tool(page, "四角形");
  await stylus(page, line(300, 420, 500, 560));
  const id = (await kept(page))[0].id, first = await shape(page, id);
  await stylus(page, [[300, 480]]);
  await expect(action(page, "色")).toBeVisible();
  await expect(action(page, "SIGMA AI に質問")).toBeVisible();
  await stylus(page, line(400, 490, 460, 600));
  const moved = await shape(page, id);
  expect(moved.x - first.x).toBeCloseTo(60, 0); expect(moved.y - first.y).toBeCloseTo(110, 0);
  await drag(page, "se", [50, 30]);
  const wide = await shape(page, id);
  expect(wide.width - moved.width).toBeCloseTo(50, 0); expect(wide.height - moved.height).toBeCloseTo(30, 0);
  await stylusTap(page, action(page, "色"));
  await actions(page).getByRole("button", { name: "色 3" }).click();
  await actions(page).getByRole("button", { name: /^太さ 9/ }).click();
  expect((await kept(page))[0].props).toMatchObject({ color: "#ce4751", size: "xl" });
  // Each of these was one change.
  for (let i = 0; i < 4; i++) await button(page, "取り消す").click();
  await expect.poll(async () => (await shape(page, id)).x).toBeCloseTo(first.x, 0);
  expect((await kept(page))[0].props).toMatchObject({ color: "#1e263b", size: "m" });
  await stylus(page, [[300, 480]]);
  await action(page, "削除").click();
  expect(await kept(page)).toHaveLength(0);
});

test("線の端のつまみで、片方の端だけが動く", async ({ page }) => {
  await open(page, note());
  await tool(page);
  await stylus(page, line(250, 450, 450, 550));
  await stylus(page, [[350, 500]]);
  const [{ id }] = await kept(page), before = await shape(page, id);
  await drag(page, "point-1", [40, 60]);
  const after = await shape(page, id);
  expect(after.x).toBeCloseTo(before.x, 0); expect(after.y).toBeCloseTo(before.y, 0);
  expect(after.width - before.width).toBeCloseTo(40, 0); expect(after.height - before.height).toBeCloseTo(60, 0);
});

test("折れ線は点を打って引き、最後の点か「完了」で終わり、始めの点で閉じる", async ({ page }) => {
  await open(page, note());
  await tool(page, "ほかの図形"); await page.getByRole("button", { name: "折れ線" }).click();
  await stylus(page, line(200, 500, 300, 430)); await stylus(page, [[400, 520]]); await stylus(page, [[480, 440]]);
  // Undo takes the last point away, and not the note's last change.
  await button(page, "取り消す").click();
  await stylus(page, [[500, 460]]); await stylus(page, [[500, 460]]);
  expect((await kept(page)).map(s => [s.type, (s.props.points as unknown[]).length, !!s.props.closed])).toEqual([["line", 4, false]]);
  await stylus(page, [[200, 700]]); await stylus(page, [[320, 700]]); await stylus(page, [[260, 620]]); await stylus(page, [[200, 700]]);
  expect((await kept(page)).map(s => [(s.props.points as unknown[]).length, !!s.props.closed])).toEqual([[4, false], [3, true]]);
  await stylus(page, [[450, 700]]); await stylus(page, [[560, 640]]);
  await action(page, "完了").click();
  expect(await kept(page)).toHaveLength(3);
  // Another tool takes what is there so far.
  await stylus(page, [[450, 800]]); await stylus(page, [[560, 840]]);
  await button(page, "ペン").click();
  expect(await kept(page)).toHaveLength(4);
});

test("ペンで書いた線と図形を、なげなわで一緒に選んで動かし、消して戻せる", async ({ page }) => {
  await open(page, note());
  await pencil(page, line(260, 470, 360, 500));
  await tool(page, "四角形"); await stylus(page, line(240, 440, 420, 540));
  await tool(page, "円"); await stylus(page, line(600, 700, 640, 740));
  const ids = (await kept(page)).map(s => s.id), before = await Promise.all(ids.map(id => shape(page, id)));
  await lasso(page, [220, 420, 440, 560]);
  await stylus(page, line(320, 520, 380, 640));
  const after = await Promise.all(ids.map(id => shape(page, id)));
  for (const i of [0, 1]) { expect(after[i].x - before[i].x).toBeCloseTo(60, 0); expect(after[i].y - before[i].y).toBeCloseTo(120, 0); }
  expect(after[2]).toEqual(before[2]);
  await action(page, "削除").click();
  expect((await kept(page)).map(s => s.id)).toEqual([ids[2]]);
  await button(page, "取り消す").click();
  await expect.poll(async () => (await kept(page)).length).toBe(3);
  await button(page, "取り消す").click();
  await expect.poll(async () => (await shape(page, ids[1])).y).toBeCloseTo(before[1].y, 0);
});

test("上で改行して動いた図形も、見えている所から動く", async ({ page }) => {
  await open(page, note());
  await tool(page, "四角形"); await stylus(page, line(300, 420, 420, 500));
  await button(page, "テキスト・数式").click();
  const first = await glyph(page, "数列");
  await page.mouse.click(first.x + 1, first.y + 8);
  await page.keyboard.press("Home"); await page.keyboard.press("Enter"); await page.keyboard.press("Enter");
  await page.waitForTimeout(700);
  const [{ id }] = await kept(page), pushed = await shape(page, id);
  expect(pushed.y).toBeGreaterThan(440);
  await tool(page);
  await stylus(page, [[pushed.x + 1, pushed.y + 40]]);
  const frame = (await page.locator(".notebook-selection").boundingBox())!;
  expect(Math.abs(frame.y + frame.height / 2 - pushed.y - pushed.height / 2)).toBeLessThan(3);
  await stylus(page, line(pushed.x + 60, pushed.y + 40, pushed.x + 90, pushed.y + 100));
  await page.waitForTimeout(700);
  const moved = await shape(page, id);
  expect(moved.x - pushed.x).toBeCloseTo(30, 0); expect(moved.y - pushed.y).toBeCloseTo(60, 0);
  await reopen(page);
  expect((await shape(page, id)).y).toBeCloseTo(moved.y, 0);
});

test("線ごと消す消しゴムは図形も消し、なぞった所だけ消す消しゴムと、広い面のある図は消さない", async ({ page }) => {
  await open(page, note());
  await tool(page, "四角形"); await stylus(page, line(300, 420, 420, 500));
  await tool(page, "座標軸"); await stylus(page, line(500, 420, 700, 600));
  await button(page, "消しゴム").click(); await button(page, "なぞった所だけ消す").click();
  await stylus(page, line(260, 460, 340, 460));
  expect(await kept(page)).toHaveLength(2);
  await button(page, "線ごと消す").click();
  // Inside, where nothing is drawn, there is nothing to take.
  await stylus(page, line(340, 460, 380, 460));
  expect(await kept(page)).toHaveLength(2);
  await stylus(page, line(260, 460, 320, 460), { lift: false });
  await expect(page.locator(`[data-overlay-shape-id="${(await kept(page))[0]?.id}"]`)).toBeHidden();
  await stylus(page, [[320, 460]], { down: false });
  await stylus(page, line(520, 500, 660, 560));
  expect((await kept(page)).map(s => s.type)).toEqual(["graph2dShape"]);
  await button(page, "取り消す").click();
  await expect(page.locator('.editor-canvas [data-overlay-shape-id]').first()).toBeVisible();
  expect(await kept(page)).toHaveLength(2);
});

test("コピーした線と図形を、タップした所に貼れる", async ({ page }) => {
  await open(page, note());
  await pencil(page, line(260, 470, 360, 500));
  await tool(page, "四角形"); await stylus(page, line(240, 440, 420, 540));
  await lasso(page, [220, 420, 440, 560]);
  await action(page, "コピー").click();
  await stylus(page, [[700, 420]]);
  await expect(actions(page)).toHaveCount(0);
  await stylus(page, [[600, 800]]);
  await stylusTap(page, action(page, "ペースト"));
  const all = await kept(page);
  expect(all.map(s => s.type)).toEqual(["line", "geo", "line", "geo"]);
  expect(new Set(all.map(s => s.id)).size).toBe(4);
  const copy = await shape(page, all[3].id);
  expect(copy.x + copy.width / 2).toBeCloseTo(600, -1); expect(copy.y + copy.height / 2).toBeCloseTo(800, -1);
  await button(page, "取り消す").click();
  await expect.poll(async () => (await kept(page)).length).toBe(2);
});

test("複製は、元の少し右下に置かれて選ばれている", async ({ page }) => {
  await open(page, note());
  await tool(page, "円"); await stylus(page, line(400, 500, 450, 540));
  await stylus(page, [[400, 460]]);
  await action(page, "複製").click();
  const [a, b] = await Promise.all((await kept(page)).map(s => shape(page, s.id)));
  expect(b.x - a.x).toBeGreaterThan(15); expect(b.y - a.y).toBeGreaterThan(15);
  await action(page, "削除").click();
  expect(await kept(page)).toHaveLength(1);
});

test("メニューは囲んだものに重ならず、囲んだ所のすぐ近くに出る", async ({ page }) => {
  await open(page, note());
  await pencil(page, line(100, 230, 160, 260)); await pencil(page, line(600, 800, 760, 830)); await pencil(page, line(300, 420, 640, 960));
  for (const area of [[80, 215, 180, 275], [580, 780, 780, 850], [280, 400, 660, 980]] as [number, number, number, number][]) {
    await lasso(page, area);
    const bar = (await actions(page).boundingBox())!, box = (await page.locator(".notebook-outline > *").boundingBox())!;
    const apart = Math.max(box.x - bar.x - bar.width, bar.x - box.x - box.width, box.y - bar.y - bar.height, bar.y - box.y - box.height);
    expect(apart, String(area)).toBeGreaterThan(0); expect(apart, String(area)).toBeLessThan(24);
    const palette = page.locator(".notebook-palette:not([hidden])");
    if (await palette.count()) { const p = (await palette.boundingBox())!; expect(bar.y >= p.y + p.height || bar.y + bar.height <= p.y || bar.x >= p.x + p.width || bar.x + bar.width <= p.x).toBe(true); }
    const seen = page.viewportSize()!;
    expect(bar.x).toBeGreaterThan(0); expect(bar.x + bar.width).toBeLessThan(seen.width); expect(bar.y + bar.height).toBeLessThan(seen.height);
    await stylus(page, [[760, 1100]]);
    await expect(actions(page), String(area)).toHaveCount(0);
  }
});

test("なげなわの後は1列だけで、残りは「…」に入っている", async ({ page }) => {
  await open(page, note());
  await pencil(page, line(260, 325, 360, 340));
  await lasso(page, [220, 312, 440, 380]);
  expect(await actions(page).getByRole("button").evaluateAll(all => all.map(b => b.textContent))).toEqual(["SIGMA AI に質問", "色", "コピー", "複製", "削除", "その他"]);
  await action(page, "その他の操作").click();
  expect(await page.getByRole("menuitem").evaluateAll(all => all.map(b => b.textContent))).toEqual(["小さくする", "大きくする", "紙面に固定", "本文に挿入", "参照先", "この場所をコピー", "選択範囲にコメント"]);
  await page.getByRole("menuitem", { name: "大きくする" }).click();
  const [ink] = await kept(page);
  expect((ink.props.ink as { width: number }).width).toBeCloseTo(3.5 / .85, 1);
  await more(page, "紙面に固定");
  expect(((await kept(page))[0].props.ink as { pin: { type: string } }).pin.type).toBe("sheet");
});

test("「その他」は、囲んだものと反対の側に開く", async ({ page }) => {
  await open(page, note());
  await pencil(page, line(260, 700, 360, 720));
  await lasso(page, [220, 660, 440, 760]);
  await action(page, "その他の操作").click();
  const list = (await page.getByRole("menu").boundingBox())!;
  expect(list.y + list.height).toBeLessThan((await page.locator(".notebook-outline > *").boundingBox())!.y);
});

test("本文だけを囲むと、質問とコメントだけが出る", async ({ page }) => {
  await open(page, note());
  await lasso(page, [150, 180, 560, 240]);
  expect(await actions(page).getByRole("button").evaluateAll(all => all.map(b => b.textContent))).toEqual(["SIGMA AI に質問", "その他"]);
});

test("最後のページの下に図形を引くと、ページが増えてそこに残る", async ({ page }) => {
  await open(page, note());
  await page.evaluate(() => { document.querySelector(".editor-canvas")!.scrollTop = 900; });
  await page.waitForTimeout(300);
  const next = (await page.locator(".notebook-next-sheet").boundingBox())!;
  await tool(page, "四角形");
  await stylus(page, line(300, next.y + 200, 460, next.y + 300));
  await expect(page.locator(".editor-canvas .page-canvas")).toHaveAttribute("data-page-count", "2");
  await page.waitForTimeout(700);
  const [{ id }] = await kept(page);
  const place = () => page.evaluate(name => { const c = document.querySelector<HTMLElement>(".editor-canvas .page-canvas")!, el = c.querySelector(`[data-overlay-shape-id="${name}"]`)!;
    return Math.round(el.getBoundingClientRect().top - c.getBoundingClientRect().top); }, id);
  const at = await place();
  expect(at).toBeGreaterThan(1147);
  await reopen(page);
  expect(Math.abs(await place() - at)).toBeLessThan(3);
});

test("ホワイトボードでも、図形を引いて動かせる", async ({ page }) => {
  await openInApp(page, board());
  await tool(page, "四角形");
  await stylus(page, line(300, 420, 500, 560));
  await stylus(page, [[300, 480]]);
  const own = page.locator(".editor-canvas [data-overlay-shape-id]").first(), before = (await own.boundingBox())!;
  await stylus(page, line(400, 490, 460, 600));
  const after = (await own.boundingBox())!;
  expect(after.x - before.x).toBeCloseTo(60, 0); expect(after.y - before.y).toBeCloseTo(110, 0);
  await expect(actions(page)).toBeVisible();
});

test("ペンのときは、図形の上にも書ける", async ({ page }) => {
  await open(page, note());
  await tool(page, "四角形"); await stylus(page, line(300, 420, 500, 560));
  await button(page, "ペン").click();
  await stylus(page, line(280, 480, 520, 500));
  expect((await figures(page)).length).toBe(1);
  expect(await kept(page)).toHaveLength(2);
  expect((await saved(page)).version).toBe("2.1");
});
