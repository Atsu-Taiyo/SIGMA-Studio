import { expect, test, type Page } from "@playwright/test";
import { openAgain, openInApp } from "./fixtures";
import { palm, pull, touch, zoomed } from "./fingers";
import { action, kept, looks, material, note as noteIn, type Kept } from "./material";
import { button, line, LONG, onScreen, pick, settled, stored, stylus, text, writeAt, type At } from "./notebook";
import { area, asked, choose, idle, ORIGIN, PARTS, press, put, take, type Hand, type Part } from "./placing";

/**
 * A part of "挿入" goes to the paper in steps, by a finger as well as by the pencil: its area is pulled, and a graph is
 * asked for its origin. What a hand on the glass can do meanwhile, and what the bar and the app hear of it. That the
 * result is the one of the editor of the material is in `same-placing.spec.ts`.
 */
const BODY = ["p_a", "p_b", "p_c"].map(id => text(id, LONG));
const note = () => material([], {}, BODY);
const board = () => { const doc = note(); return { ...doc, content: [], pageLayout: { ...doc.pageLayout, preset: "whiteboard", canvas: { type: "whiteboard" }, background: "dots" } }; };
/** An area of the paper which is in sight, and a place in it. */
const FROM: At = [200, 300], TO: At = [500, 500], IN: At = [260, 440];
type Graph = Kept & { props: { w: number; h: number; spec: { viewBox: Record<"xMin" | "xMax" | "yMin" | "yMax", string> } } };
const graphs = async (page: Page) => (await kept(page)).filter(s => s.type === "graph2dShape") as Graph[];
/** Where the origin of a graph is on the paper. */
const originOf = ({ x, y, props: { w, h, spec: { viewBox } } }: Graph): At => {
  const [left, right, bottom, top] = [viewBox.xMin, viewBox.xMax, viewBox.yMin, viewBox.yMax].map(Number);
  return [x - left * w / (right - left), y + top * h / (top - bottom)];
};
const MIDDLE: At = [350, 400];
async function originAt(page: Page, [x, y]: At, n = 0) {
  const [at, to] = originOf((await graphs(page))[n]);
  expect(Math.hypot(at - x, to - y), `the origin at ${x}, ${y}, and not at ${at}, ${to}`).toBeLessThan(2);
}
const frame = (page: Page) => page.locator(".overlay-insert-preview-frame"), sign = (page: Page) => page.locator(".graph-origin-preview-marker");
const chosen = (page: Page, count = 1) => expect(page.locator(".notebook-selection")).toHaveCount(count);
const held = (page: Page) => page.locator(".notebook-primary-tools [aria-pressed=true]").evaluateAll(all => all.map(el => el.getAttribute("aria-label")));
const paper = (page: Page) => page.locator(".editor-canvas .page-canvas").first().evaluate(el => { const { x, y } = el.getBoundingClientRect(); return [Math.round(x), Math.round(y)]; });
/** The button beside the words over the paper. */
const answer = (page: Page) => page.locator("[data-toast]").getByRole("button");
/** What the app was told of the finger last: whether it draws, so that the app scrolls with two. */
const draws = (page: Page) => page.evaluate(() => window.tablet.sent.filter(message => message.action === "tool").at(-1)?.finger);
/** A finger right after the pencil is the hand which writes. */
const lifted = (page: Page) => page.waitForTimeout(600);
/** Nothing is on the paper, and there is no step to take back. */
const nothing = async (page: Page) => { await idle(page); expect(await kept(page)).toEqual([]); await expect(button(page, "取り消す")).toHaveAccessibleName("直前の操作を戻す"); };
/** Until a graph waits for its origin. */
const asks = async (page: Page, by: Hand = "finger") => { await take(page, "グラフ"); await area(page, FROM, TO, by); await expect(asked(page, ORIGIN)).toBeVisible(); };

test.describe("グラフは、範囲を引いてから原点を決める", () => {
  for (const [by, who] of [["finger", "指"], ["pencil", "ペン"]] as const) test(`${who}で。紙は動かず、取り消し1回で消え、やり直すと原点も戻り、開き直しても残る`, async ({ page }) => {
    await openInApp(page, note());
    const at = await paper(page);
    expect(await draws(page)).toBe(false);
    await take(page, "グラフ");
    // The bar holds "挿入", and no tool of its own with settings below it.
    expect(await held(page)).toEqual([]);
    await expect(button(page, "挿入")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("[data-island=tool]")).toHaveCount(0);
    // The app leaves one finger to the page, which is not the setting "指で書く".
    expect(await draws(page)).toBe(true);
    await expect(page.getByRole("button", { name: "指で書く" })).toHaveCount(0);
    await area(page, FROM, TO, by);
    await expect(asked(page, ORIGIN)).toBeVisible();
    // One finger moves the paper again.
    expect(await draws(page)).toBe(false);
    await chosen(page, 0);
    await originAt(page, MIDDLE);
    await press(page, IN, by);
    await idle(page);
    await originAt(page, IN);
    expect(await paper(page)).toEqual(at);
    // Nothing of it is in the body.
    expect(await page.locator(".editor-canvas .ProseMirror .graph2d-container").count()).toBe(0);
    await chosen(page);
    await expect(action(page, "グラフの設定")).toBeVisible();
    await expect(page.getByRole("dialog", { name: "グラフの設定" })).toHaveCount(0);
    expect(await held(page)).toEqual(["書く"]);

    const [graph] = await graphs(page);
    await button(page, "取り消す").tap();
    await nothing(page);
    await button(page, "やり直す").tap();
    await expect.poll(() => graphs(page)).toEqual([graph]);
    await expect(button(page, "やり直す")).toHaveAccessibleName("戻した操作をやり直す");
    await idle(page);
    const seen = await looks(page);
    expect(seen[graph.id]).toBeTruthy();
    await openAgain(page, await noteIn(page), "again");
    expect(await looks(page)).toEqual(seen);
  });

  test("押すと軸が出て、指に付いていく。グラフの外で離すと決まらず、中で離すとそこになる", async ({ page }) => {
    await openInApp(page, note());
    await asks(page);
    await expect(frame(page)).toBeVisible();
    await expect(sign(page)).toHaveCount(0);
    const [first, second, out] = await onScreen(page, [IN, [420, 350], [620, 700]]);
    const middle = async () => { const box = (await sign(page).locator("circle").boundingBox())!; return [box.x + box.width / 2, box.y + box.height / 2]; };
    const near = async ([x, y]: At) => { const [a, b] = await middle(); expect(Math.hypot(a - x, b - y)).toBeLessThan(2); };
    await touch(page, "touchStart", first);
    await expect(sign(page)).toBeVisible();
    await near(first);
    await touch(page, "touchMove", second);
    await settled(page);
    await near(second);
    await touch(page, "touchMove", out);
    await expect(sign(page)).toHaveCount(0);
    await touch(page, "touchEnd", out);
    await settled(page);
    await expect(asked(page, ORIGIN)).toBeVisible();
    await originAt(page, MIDDLE);
    await touch(page, "touchStart", second);
    await touch(page, "touchMove", first);
    await touch(page, "touchEnd", first);
    await idle(page);
    await originAt(page, IN);
    await expect(frame(page)).toHaveCount(0);
  });

  test("原点を待つ間も、グラフの脇からは1本指で紙が動き、動いた先で原点を決められる", async ({ page }) => {
    await openInApp(page, note());
    await asks(page);
    const [, before] = await paper(page), [beside] = await onScreen(page, [[600, 900]]);
    await pull(page, beside, [0, -120]);
    await settled(page);
    expect(before - (await paper(page))[1]).toBeGreaterThan(80);
    await expect(asked(page, ORIGIN)).toBeVisible();
    await press(page, IN);
    await idle(page);
    await originAt(page, IN);
  });

  test("2本目の指が付くと、範囲も原点もその回は決まらず、もう一度できる", async ({ page }) => {
    await openInApp(page, note());
    await take(page, "グラフ");
    const [a, b, second] = await onScreen(page, [FROM, TO, [600, 700]]);
    await touch(page, "touchStart", a);
    await touch(page, "touchMove", b);
    await expect(frame(page)).toBeVisible();
    await touch(page, "touchStart", b, second);
    await expect(frame(page)).toHaveCount(0);
    await touch(page, "touchEnd", b, second);
    await settled(page);
    expect(await kept(page)).toEqual([]);
    await expect(asked(page, PARTS.グラフ)).toBeVisible();
    await area(page, FROM, TO);
    await expect(asked(page, ORIGIN)).toBeVisible();

    const [one, two] = await onScreen(page, [IN, [420, 350]]);
    await touch(page, "touchStart", one);
    await expect(sign(page)).toBeVisible();
    await touch(page, "touchStart", one, two);
    await expect(sign(page)).toHaveCount(0);
    await touch(page, "touchEnd", one, two);
    await settled(page);
    await expect(asked(page, ORIGIN)).toBeVisible();
    await originAt(page, MIDDLE);
    await press(page, IN);
    await idle(page);
    await originAt(page, IN);
  });

  test("ペンで引いた直後に付いた手のひらは、原点にならない", async ({ page }) => {
    await openInApp(page, note());
    await take(page, "グラフ");
    const [a, b, hand] = await onScreen(page, [FROM, TO, [420, 350]]);
    await stylus(page, line(...a, ...b), { lift: false });
    await touch(page, "touchStart", hand);
    await stylus(page, [b], { down: false });
    await touch(page, "touchEnd", hand);
    await expect(asked(page, ORIGIN)).toBeVisible();
    await palm(page, hand);
    await settled(page);
    await expect(asked(page, ORIGIN)).toBeVisible();
    await originAt(page, MIDDLE);
    await press(page, IN, "pencil");
    await idle(page);
    await originAt(page, IN);
  });
});

/** Every tool of the bar, as it is called there. */
const HELD = [["ボールペン", "書く"], ["蛍光ペン", "書く"], ["マスキングテープ", "書く"], ["消しゴム", "消しゴム"], ["なげなわ", "なげなわ"], ["図形", "図形"], ["テキスト・数式", "テキスト・数式"], ["赤のポインタ", "赤のポインタ"]] as const;
test("置いた後も、やめた後も、前に持っていた道具に戻る", async ({ page }) => {
  await openInApp(page, note());
  for (const [tool, name] of HELD) {
    await pick(page, tool);
    const settings = await page.locator("[data-island=tool]").innerHTML().catch(() => "");
    await take(page, "グラフ");
    expect(await held(page), tool).toEqual([]);
    await answer(page).tap();
    await idle(page);
    expect(await held(page), tool).toEqual([name]);
    await put(page, "グラフ", FROM, TO, IN);
    expect(await held(page), tool).toEqual([name]);
    await button(page, "取り消す").tap();
    await expect.poll(() => graphs(page)).toEqual([]);
    if (settings) await expect.poll(() => page.locator("[data-island=tool]").innerHTML()).toBe(settings);
  }
});

test.describe("途中でやめる", () => {
  test("範囲を引く前と引いている間は、紙に何も残らない", async ({ page }) => {
    await openInApp(page, note());
    const ways: [string, () => Promise<unknown>][] = [
      ["「キャンセル」", () => answer(page).tap()], ["別の道具", () => button(page, "消しゴム").tap()], ["Escape", () => page.keyboard.press("Escape")],
      ["押すだけ", () => press(page, FROM)], ["ペンで押すだけ", async () => { await press(page, FROM, "pencil"); await lifted(page); }],
    ];
    for (const part of ["グラフ", "3D教材"] as Part[]) for (const [way, stop] of ways) {
      await take(page, part);
      await stop();
      await test.step(`${part}を${way}`, () => nothing(page));
    }
    // Another part takes its place, and the tool before is still the one which comes back.
    await pick(page, "なげなわ");
    await take(page, "グラフ");
    await take(page, "表");
    await expect(asked(page, PARTS.グラフ)).toHaveCount(0);
    await answer(page).tap();
    await nothing(page);
    expect(await held(page)).toEqual(["なげなわ"]);
  });

  test("原点を待つ間にやめると、原点が中央のグラフが残る", async ({ page }) => {
    await openInApp(page, note());
    for (const [way, stop, selected, tool] of [
      ["「中央のまま」", () => answer(page).tap(), 1, "書く"], ["グラフの脇を押す", () => press(page, [620, 700]), 0, "書く"],
      ["別の道具", () => button(page, "消しゴム").tap(), 0, "消しゴム"],
    ] as [string, () => Promise<unknown>, number, string][]) await test.step(way, async () => {
      await asks(page);
      await stop();
      await idle(page);
      expect(await graphs(page)).toHaveLength(1);
      await originAt(page, MIDDLE);
      await chosen(page, selected);
      expect(await held(page)).toEqual([tool]);
      await button(page, "取り消す").tap();
      await nothing(page);
    });
  });

  test("原点を待つ間に別の物を挿入すると、グラフは原点が中央のまま残る", async ({ page }) => {
    await openInApp(page, note());
    await asks(page);
    await take(page, "表");
    expect(await graphs(page)).toHaveLength(1);
    await originAt(page, MIDDLE);
    await press(page, [200, 600]);
    await expect.poll(async () => (await kept(page)).map(s => s.type).sort()).toEqual(["graph2dShape", "tableShape"]);
  });

  for (const [waits, left, step] of [["範囲", 0, page => take(page, "グラフ")], ["原点", 1, asks]] as [string, number, (page: Page) => Promise<void>][])
    test(`${waits}を待つ間に、写真や数式など範囲を引かない物を選ぶと、そこで終わる。その後の指1本は、また紙を動かす`, async ({ page }) => {
      await openInApp(page, note());
      const dialog = page.getByRole("dialog");
      for (const [entry, opens] of [["写真から選ぶ", 0], ["数式", 0], ["構造式", 1], ["実験装置", 1], ["素材", 1], ["動画", 1]] as const) await test.step(entry, async () => {
        await step(page);
        await choose(page, entry);
        await idle(page);
        await expect.poll(() => draws(page)).toBe(false);
        expect(await graphs(page)).toHaveLength(left);
        if (left) await originAt(page, MIDDLE);
        await expect(dialog).toHaveCount(opens);
        if (opens) await dialog.getByRole("button", { name: "閉じる", exact: true }).tap();
        await expect(dialog).toHaveCount(0);
        while ((await kept(page)).length) { await button(page, "取り消す").tap(); await settled(page); }
        await nothing(page);
      });
      const [, before] = await paper(page);
      await pull(page, [400, 700], [0, -120]);
      await expect.poll(async () => before - (await paper(page))[1]).toBeGreaterThan(80);
      expect(await kept(page)).toEqual([]);
    });

  test("原点を待つ間に取り消すと、範囲を引く前に戻る", async ({ page }) => {
    await openInApp(page, note());
    await asks(page);
    await button(page, "取り消す").tap();
    await expect(asked(page, PARTS.グラフ)).toBeVisible();
    expect(await kept(page)).toEqual([]);
    await area(page, FROM, TO);
    await press(page, IN);
    await idle(page);
    await originAt(page, IN);
    await button(page, "取り消す").tap();
    await nothing(page);
  });
});

test("ほかのノートを前に出すと終わる。戻っても続かず、グラフは原点が中央のまま残る", async ({ page }) => {
  await openInApp(page, note());
  const front = async (session: string) => {
    await page.evaluate(front => window.dispatchEvent(new CustomEvent("sigma-tabs", { detail: { front, live: ["app", "other"],
      tabs: [{ id: "A", name: "速さ", session: "app" }, { id: "B", name: "英語", session: "other" }] } })), session);
    await expect(page.locator(".tablet-editor:not([hidden])")).toHaveAttribute("data-note-session", session);
    await expect.poll(() => held(page)).toEqual(["書く"]);
    await idle(page);
    expect(await draws(page)).toBe(false);
  };
  await page.evaluate(json => window.dispatchEvent(new CustomEvent("sigma-open", { detail: { json, session: "other", name: "英語", keep: "app" } })),
    JSON.stringify(stored({ ...note(), docId: "doc_other" })));
  for (const [left, step] of [[0, () => take(page, "グラフ")], [1, () => asks(page)]] as [number, () => Promise<void>][]) {
    await front("app");
    await settled(page);
    await step();
    await front("other");
    await front("app");
    expect(await graphs(page)).toHaveLength(left);
  }
  await originAt(page, MIDDLE);
});

test("紙の外から引いても何も置かれず、続けて紙の上に引ける", async ({ page }) => {
  await openInApp(page, note());
  await take(page, "グラフ");
  const [corner] = await onScreen(page, [[0, 700]]), at = await paper(page);
  expect(corner[0]).toBeGreaterThan(8);
  await pull(page, [corner[0] - 6, corner[1]], [200, 120]);
  await settled(page);
  expect(await kept(page)).toEqual([]);
  expect(await paper(page)).toEqual(at);
  await expect(asked(page, PARTS.グラフ)).toBeVisible();
  await area(page, FROM, TO);
  await press(page, IN);
  await originAt(page, IN);
});

test("「指で書く」が入っていても同じで、置いた後も指は書く", async ({ page }) => {
  await openInApp(page, note());
  await button(page, "その他").click();
  await page.getByRole("switch", { name: "指で書く" }).click();
  await button(page, "その他").click();
  await asks(page);
  expect(await draws(page)).toBe(true);
  // A finger beside the graph would write, and nothing is written while the origin is asked for.
  await press(page, IN);
  await idle(page);
  await originAt(page, IN);
  expect(await draws(page)).toBe(true);
  await button(page, "取り消す").tap();
  await nothing(page);
  const [a] = await onScreen(page, [[200, 700]]);
  await pull(page, a, [120, 30], { rest: 0 });
  await expect.poll(async () => (await kept(page)).map(s => s.type)).toEqual(["line"]);
});

test.describe("ほかの部品", () => {
  for (const [part, title] of [["3D教材", "3D教材の設定"]] as const) test(`${part}は、範囲を引くとそこに置かれ、設定がすぐ開く。取り消し1回で消える`, async ({ page }) => {
    await openInApp(page, note());
    await put(page, part, FROM, TO);
    await expect(page.getByRole("dialog", { name: title })).toBeVisible();
    await expect.poll(async () => (await kept(page)).map(({ type, props: { w, h } }) => [type, Math.round(w as number), Math.round(h as number)])).toEqual([["graph3dShape", 300, 200]]);
    await page.getByRole("dialog", { name: title }).getByRole("button", { name: "閉じる" }).first().tap();
    await chosen(page);
    await button(page, "取り消す").tap();
    await nothing(page);
  });
  // How large a table is where it is only pressed, and where an area is pulled for it.
  for (const [part, cells, tapped, pulled, drawn] of [["表", 4, [128, 72], 30, [320, 216]], ["増減表", 12, [260, 124], 12, [300, 200]]] as [Part, number, At, number, At][])
    for (const by of ["finger", "pencil"] as Hand[]) test(`${part}は、${by === "finger" ? "指" : "ペン"}で押した所と引いた範囲に置かれ、そのままセルに書ける`, async ({ page }) => {
      await openInApp(page, note());
      for (const [size, count, step] of [[tapped, cells, () => press(page, FROM, by)], [drawn, pulled, () => area(page, FROM, TO, by)]] as [At, number, () => Promise<unknown>][]) {
        await take(page, part);
        await step();
        await idle(page);
        const td = page.locator(".notebook-shape-editor td");
        await expect(td).toHaveCount(count);
        const [{ type, x, y, props: { w, h } }] = await kept(page);
        expect(type).toBe("tableShape");
        for (const [i, value] of [x, y, w, h].entries()) expect(Math.abs(value as number - [...FROM, ...size][i])).toBeLessThan(1.5);
        if (by === "pencil") await lifted(page);
        await td.nth(1).tap();
        await expect(td.nth(1).locator("[contenteditable=true]")).toBeFocused();
        await page.keyboard.insertText("極大");
        await expect(td.nth(1)).toContainText("極大");
        await page.locator(".overlay-table-floating-toolbar").getByRole("button", { name: "閉じる" }).tap();
        await button(page, "取り消す").tap();
        await expect(page.locator(".editor-canvas td").nth(1)).not.toContainText("極大");
        await button(page, "取り消す").tap();
        await nothing(page);
      }
    });
});

test.describe("書いている途中から入れる", () => {
  test("文字の箱", async ({ page }) => {
    await openInApp(page, note());
    await pick(page, "テキスト・数式");
    const [at] = await onScreen(page, [[200, 700]]);
    await writeAt(page, ...at, "図1");
    await put(page, "グラフ", FROM, TO, IN);
    const [box, graph] = await kept(page);
    expect([box.type, graph.type]).toEqual(["text", "graph2dShape"]);
    expect(JSON.stringify(box.props.blocks)).toContain("図1");
    expect(await held(page)).toEqual(["テキスト・数式"]);
  });
  test("本文。ペンは前の道具のまま", async ({ page }) => {
    await openInApp(page, note());
    await pick(page, "消しゴム");
    const [at] = await onScreen(page, [[200, 80]]);
    await page.touchscreen.tap(...at);
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest(".editor-canvas [contenteditable=true]"))).toBe(true);
    await put(page, "グラフ", FROM, TO, IN);
    await originAt(page, IN);
    expect(await held(page)).toEqual(["消しゴム"]);
    expect(await page.evaluate(() => !!document.activeElement?.closest(".editor-canvas [contenteditable=true]"))).toBe(false);
  });
});

test.describe("図形の「グラフ」も、引いた後に原点を決める", () => {
  test("図形の道具は持ったままで、続けて次を引ける", async ({ page }) => {
    await openInApp(page, note());
    await pick(page, "図形");
    await button(page, "グラフ").tap();
    for (const [n, down] of [0, 260].entries()) {
      await area(page, FROM.map((v, i) => v + i * down) as unknown as At, TO.map((v, i) => v + i * down) as unknown as At, "pencil");
      await expect(asked(page, ORIGIN)).toBeVisible();
      expect(await held(page)).toEqual(["図形"]);
      await expect(page.locator("[data-island=tool]")).toBeVisible();
      await press(page, [IN[0], IN[1] + down], "pencil");
      await idle(page);
      expect(await graphs(page)).toHaveLength(n + 1);
      await originAt(page, [IN[0], IN[1] + down], n);
      await chosen(page, 0);
    }
    for (const left of [1, 0]) { await button(page, "取り消す").tap(); await expect.poll(async () => (await graphs(page)).length).toBe(left); }
  });

  test("原点を待つ間に別の図形を選ぶと、グラフは原点が中央のまま残り、すぐにその図形を引ける", async ({ page }) => {
    await openInApp(page, note());
    await pick(page, "図形");
    const list = page.getByRole("menu", { name: "ほかの図形" });
    for (const [name, geo, take] of [
      ["四角形", "rectangle", () => button(page, "四角形").tap()],
      ["正五角形", "regularPolygon", async () => { await button(page, "ほかの図形").tap(); await list.getByRole("menuitem", { name: "正五角形", exact: true }).tap(); }],
    ] as const) await test.step(name, async () => {
      await button(page, "グラフ").tap();
      await area(page, FROM, TO, "pencil");
      await expect(asked(page, ORIGIN)).toBeVisible();
      await take();
      await idle(page); await expect(list).toHaveCount(0); await expect(frame(page)).toHaveCount(0);
      expect(await kept(page)).toHaveLength(1);
      await originAt(page, MIDDLE);
      // The pencil draws the other figure at once, and does not pick the origin inside the graph any more.
      await area(page, IN, [IN[0] + 90, IN[1] + 200], "pencil");
      await expect.poll(async () => (await kept(page)).map(shape => shape.props.geo)).toEqual([undefined, geo]);
      await originAt(page, MIDDLE);
      for (const left of [1, 0]) { await button(page, "取り消す").tap(); await expect.poll(async () => (await kept(page)).length).toBe(left); }
    });
  });
});

test("ホワイトボードでも、拡大していても同じ", async ({ page }) => {
  await openInApp(page, board());
  for (const [by, scale] of [["finger", 1], ["pencil", 1.5]] as [Hand, number][]) {
    if (scale > 1) { await zoomed(page, scale); await settled(page); }
    await put(page, "グラフ", FROM, TO, IN, by);
    await originAt(page, IN);
    await chosen(page);
    if (by === "pencil") await lifted(page);
    await button(page, "取り消す").tap();
    await nothing(page);
  }
});
