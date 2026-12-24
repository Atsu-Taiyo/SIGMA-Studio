import { expect, test, type Page } from "@playwright/test";
import { atRest, button, glyph, line, LONG, named, open, pencil, reopen, sample, saved, setEraser, settled, shape, strokes, stylus, stylusTap, text } from "./notebook";
import { openInApp } from "./fixtures";
import { asked, idle, ORIGIN } from "./placing";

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
/** The frame which is seen around all that is chosen. */
const frame = (page: Page) => page.locator(".notebook-chrome .overlay-selection-box").last();
const action = (page: Page, name: string) => actions(page).getByRole("button", { name, exact: true });
const more = async (page: Page, name: string) => { await action(page, "その他").click(); await page.getByRole("menuitem", { name }).click(); };
const tool = async (page: Page, figure?: string) => {
  if (await button(page, "図形").getAttribute("aria-pressed") !== "true") await button(page, "図形").click();
  if (figure) await button(page, figure).click();
};
/** A graph which was just pulled asks for its origin. The pencil picks it at that place of the screen. */
const pickAt = async (page: Page, at: [number, number]) => { await expect(asked(page, ORIGIN)).toBeVisible(); await stylus(page, [at]); await idle(page); };
const lasso = async (page: Page, [l, t, r, b]: [number, number, number, number]) => {
  if (await button(page, "なげなわ").getAttribute("aria-pressed") !== "true") await button(page, "なげなわ").click();
  await stylus(page, [[l, t], [r, t], [r, b], [l, b], [l, t + 2]]);
};
/** The pencil on a grip. A grip is part of the page of the browser, and is not told by the gestures of the paper. */
const drag = async (page: Page, grip: string, by: [number, number]) => {
  const { x, y, width, height } = (await page.locator(`[data-grip="${grip}"]`).boundingBox())!, from = [x + width / 2, y + height / 2] as const;
  await page.mouse.move(...from); await page.mouse.down();
  await page.mouse.move(from[0] + by[0], from[1] + by[1], { steps: 6 }); await page.mouse.up();
  await settled(page);
};

test("図形を1本の線で引ける。取り消し1回で消え、開き直しても残る", async ({ page }) => {
  await open(page, note());
  await tool(page);
  await stylus(page, line(200, 420, 420, 560));
  await tool(page, "四角形"); await stylus(page, line(480, 420, 640, 520));
  await tool(page, "グラフ"); await stylus(page, line(200, 640, 460, 860)); await pickAt(page, [330, 750]);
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

test("線の種類は、選んである太さをもう一度押すと選べる。点線で引け、開き直しても残る", async ({ page }) => {
  await open(page, note());
  await tool(page, "四角形");
  await button(page, "太さ 3.5").click();
  const DOTS = /^1(px)?, 6(px)?$/, box = page.locator(".notebook-pop"), kinds = () => box.locator(".whiteboard-segments button").evaluateAll(all => all.map(el => (el as HTMLElement).title + (el.getAttribute("aria-pressed") === "true" ? "*" : "")));
  expect(await kinds()).toEqual(["実線*", "破線", "点線"]);
  for (const kind of await box.locator(".whiteboard-segments button").all()) { const { width, height } = (await kind.boundingBox())!; expect(Math.min(width, height)).toBeGreaterThanOrEqual(44); }
  await box.getByRole("button", { name: "点線", exact: true }).click();
  expect(await kinds()).toEqual(["実線", "破線", "点線*"]);
  await page.keyboard.press("Escape");
  await stylus(page, line(300, 420, 500, 560), { lift: false });
  await expect(page.locator(".notebook-preview [data-overlay-shape-id] > svg")).toHaveCSS("stroke-dasharray", DOTS);
  await stylus(page, [[500, 560]], { down: false });
  await reopen(page);
  await expect(page.locator(".editor-canvas .page-canvas [data-overlay-shape-id] > svg")).toHaveCSS("stroke-dasharray", DOTS);
  // The tool keeps it for the next figures, and the other tools have no such thing.
  await tool(page, "円"); await stylus(page, line(400, 760, 460, 800));
  expect((await kept(page)).map(s => s.props.dash)).toEqual(["dotted", "dotted"]);
  await button(page, "書く").click(); await button(page, "太さ 3.5").click();
  await expect(box.getByRole("slider")).toBeVisible();
  expect(await kinds()).toEqual([]);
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
  await expect(action(page, "枠線")).toBeVisible();
  await expect(action(page, "SIGMA AI に質問")).toBeVisible();
  await stylus(page, line(400, 490, 460, 600));
  const moved = await shape(page, id);
  expect(moved.x - first.x).toBeCloseTo(60, 0); expect(moved.y - first.y).toBeCloseTo(110, 0);
  await drag(page, "se", [50, 30]);
  const wide = await shape(page, id);
  expect(wide.width - moved.width).toBeCloseTo(50, 0); expect(wide.height - moved.height).toBeCloseTo(30, 0);
  await stylusTap(page, action(page, "枠線"));
  await page.locator(".color-popover").getByRole("option", { name: "#3b6ef7" }).click();
  await stylusTap(page, actions(page).getByRole("button", { name: "線幅" }));
  await page.getByRole("menuitemradio", { name: "極太", exact: true }).click();
  expect((await kept(page))[0].props).toMatchObject({ color: "#3b6ef7", size: "xl" });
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

test("円弧を引いている間は、半径と角度がペンの上に出て、離すと消える", async ({ page }) => {
  await open(page, note());
  await tool(page, "ほかの図形"); await page.getByRole("menuitem", { name: "円弧", exact: true }).click();
  const said = page.locator(".overlay-drag-readout");
  await stylus(page, line(300, 560, 420, 470), { lift: false });
  // As wide and as high as it was drawn, and a quarter of a turn.
  await expect(said).toHaveText(/^1[12]\d×[89]\d\s+90°$/);
  const { x, y, width, height } = (await said.boundingBox())!;
  // Above the tip, where the hand does not lie over it.
  expect(x + width / 2).toBeCloseTo(420, 0); expect(y + height).toBeLessThan(470 - 40);
  await stylus(page, [[420, 470]], { down: false });
  await expect(said).toHaveCount(0);
  expect((await kept(page)).map(s => s.type)).toEqual(["arc"]);
});

test("折れ線は点を打って引き、最後の点か「完了」で終わり、始めの点で閉じる", async ({ page }) => {
  await open(page, note());
  await tool(page, "ほかの図形"); await page.getByRole("menuitem", { name: "折れ線", exact: true }).click();
  await stylus(page, line(200, 500, 300, 430)); await stylus(page, [[400, 520]]); await stylus(page, [[480, 440]]);
  // Undo takes the last point away, and not the note's last change.
  await button(page, "取り消す").click();
  await stylus(page, [[500, 460]]); await stylus(page, [[500, 460]]);
  expect((await kept(page)).map(s => [s.type, (s.props.points as unknown[]).length, !!s.props.closed])).toEqual([["line", 4, false]]);
  // From three points on the first one shows that a tap there closes the figure.
  const closing = page.locator(".overlay-drawing-vertex-marker.close-target");
  await stylus(page, [[200, 700]]); await stylus(page, [[320, 700]]);
  await expect(closing).toHaveCount(0);
  await stylus(page, [[260, 620]]);
  const { x, y, width, height } = (await closing.boundingBox())!;
  expect([x + width / 2, y + height / 2]).toEqual([expect.closeTo(200, 0), expect.closeTo(700, 0)]);
  await stylus(page, [[200, 700]]);
  await expect(closing).toHaveCount(0);
  expect((await kept(page)).map(s => [(s.props.points as unknown[]).length, !!s.props.closed])).toEqual([[4, false], [3, true]]);
  await stylus(page, [[450, 700]]); await stylus(page, [[560, 640]]);
  await action(page, "完了").click();
  expect(await kept(page)).toHaveLength(3);
  // Another tool takes what is there so far.
  await stylus(page, [[450, 800]]); await stylus(page, [[560, 840]]);
  await button(page, "書く").click();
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

test("囲んだ手書きも、上のつまみで回せる。書いた線は回した向きで残り、取り消し1回で戻る", async ({ page }) => {
  await open(page, note());
  await pencil(page, line(300, 500, 460, 500)); await pencil(page, line(460, 500, 460, 540));
  const lines = async () => (await kept(page)).map(({ x, y, props }) => (props.points as { x: number; y: number }[]).map(p => [x + p.x, y + p.y]));
  const before = await lines(), flat = async () => { const { width, height } = (await frame(page).boundingBox())!; return width - height; };
  await lasso(page, [270, 470, 490, 570]);
  await expect.poll(flat).toBeGreaterThan(80);
  const around = (await frame(page).boundingBox())!, middle = [around.x + around.width / 2, around.y + around.height / 2];
  const knob = (await page.locator('[data-grip="turn"]').boundingBox())!, from = [knob.x + knob.width / 2, knob.y + knob.height / 2] as const, far = middle[1] - from[1];
  await page.mouse.move(...from); await page.mouse.down();
  await page.keyboard.down("Shift"); await page.mouse.move(middle[0] + far, middle[1], { steps: 8 });
  // The frame goes around what is seen, which is turned already. The note has it when it is let go.
  await expect(page.locator(".overlay-drag-readout")).toHaveText("90°");
  await expect.poll(flat).toBeLessThan(-80);
  expect(await lines()).toEqual(before);
  await page.mouse.up(); await page.keyboard.up("Shift");
  await expect.poll(lines).not.toEqual(before);
  const after = await lines(), turned = ([[x, y]]: number[][], last: number[]) => [last[0] - x, last[1] - y];
  before.forEach((own, i) => { const [dx, dy] = turned(own, own.at(-1)!), [ex, ey] = turned(after[i], after[i].at(-1)!); expect(ex).toBeCloseTo(-dy, 0); expect(ey).toBeCloseTo(dx, 0); });
  await expect.poll(flat).toBeLessThan(-80);
  await button(page, "取り消す").click(); await expect.poll(lines).toEqual(before);
  await button(page, "やり直す").click(); await expect.poll(lines).toEqual(after);
  await reopen(page);
  expect(await lines()).toEqual(after.map(own => own.map(p => p.map(n => expect.closeTo(n, 1)))));
});

test("上で改行して動いた図形も、見えている所から動く", async ({ page }) => {
  await open(page, note());
  await tool(page, "四角形"); await stylus(page, line(300, 420, 420, 500));
  await button(page, "テキスト・数式").click();
  const first = await glyph(page, "数列");
  await page.mouse.click(first.x + 1, first.y + 8);
  await page.keyboard.press("Enter"); await page.keyboard.press("Enter");
  const [{ id }] = await kept(page);
  await expect.poll(async () => (await shape(page, id)).y).toBeGreaterThan(440);
  const pushed = await atRest(page, () => shape(page, id));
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

test("線ごとの消しゴムは図形も消し、広い面のある図は消さない", async ({ page }) => {
  await open(page, note());
  await tool(page, "四角形"); await stylus(page, line(300, 420, 420, 500));
  await tool(page, "グラフ"); await stylus(page, line(500, 420, 700, 600)); await pickAt(page, [600, 510]);
  await setEraser(page, { mode: "線ごと" });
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
  await action(page, "その他").click();
  await page.getByRole("menuitem", { name: "コピー", exact: true }).click();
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
    const bar = (await actions(page).boundingBox())!, box = (await frame(page).boundingBox())!, top = (await page.locator('[data-room="turn"]').boundingBox())!.y;
    const apart = Math.max(box.x - bar.x - bar.width, bar.x - box.x - box.width, top - bar.y - bar.height, bar.y - box.y - box.height);
    // Above the frame is the grip which turns it. Those of a small one reach further out, and the menu leaves them all free.
    expect(apart, String(area)).toBeGreaterThan(0); expect(apart, String(area)).toBeLessThan(area[3] - area[1] < 88 ? 44 : 24);
    for (const one of await page.locator(".notebook-island").all()) { const p = (await one.boundingBox())!; expect(bar.y >= p.y + p.height || bar.y + bar.height <= p.y || bar.x >= p.x + p.width || bar.x + bar.width <= p.x).toBe(true); }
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
  await expect.poll(() => named(actions(page))).toEqual(["SIGMA AI に質問", "色", "コピー", "複製", "削除", "その他"]);
  await action(page, "その他").click();
  expect(await page.getByRole("menuitem").evaluateAll(all => all.map(b => b.textContent))).toEqual(["SIGMA AI に質問", "色", "コピー", "小さくする", "大きくする", "紙面に固定", "本文に挿入", "参照先", "場所をコピー", "コメントを追加", "素材に追加", "複製", "削除"]);
  await page.getByRole("menuitem", { name: "大きくする" }).click();
  const [ink] = await kept(page);
  expect((ink.props.ink as { width: number }).width).toBeCloseTo(3.5 / .85, 1);
  await more(page, "紙面に固定");
  expect(((await kept(page))[0].props.ink as { pin: { type: string } }).pin.type).toBe("sheet");
});

test("「その他」は、囲んだものに重ならずに開く", async ({ page }) => {
  await open(page, note());
  await pencil(page, line(260, 700, 360, 720));
  await lasso(page, [220, 660, 440, 760]);
  await action(page, "その他").click();
  const list = (await page.getByRole("menu").boundingBox())!, chosen = (await frame(page).boundingBox())!;
  expect(list.x).toBeGreaterThan(chosen.x + chosen.width);
});

test("本文だけを囲むと、質問とコメントだけが出る", async ({ page }) => {
  await open(page, note());
  await lasso(page, [150, 180, 560, 240]);
  await expect.poll(() => named(actions(page))).toEqual(["SIGMA AI に質問", "その他"]);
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
  await button(page, "書く").click();
  await stylus(page, line(280, 480, 520, 500));
  expect((await figures(page)).length).toBe(1);
  expect(await kept(page)).toHaveLength(2);
  expect((await saved(page)).version).toBe("2.1");
});
