import { expect, test, type Page } from "@playwright/test";
import "../../../desktop/tests/electron/node-mathlive";
import { InkRoom } from "../../../desktop/tests/helpers/ink-room";
import { ShareService } from "../../../desktop/tests/helpers/share-service";
import type { SigmaDocument } from "../../../desktop/src/features/document";
import { openInApp } from "./fixtures";
import { pull, touch } from "./fingers";
import { button, glyph, line, LONG, pick, ready, sample, settled, stored, stylus, text } from "./notebook";
import { TabletApp, type Account } from "./tablet-app";
import { BESIDE, CHOSEN, everything, find, PLACES, stops, TOOLS, type At, type Place } from "./one-finger";

const surface = ".tablet-editor:not([hidden]) .editor-canvas";
declare global { interface Window { scrolledAt?: number } }
// A finger pulls the paper from every place, up to 28 times in one test: a slow machine needs all of the usual 40 seconds for that.
test.describe.configure({ timeout: 150_000 });
test.beforeEach(({ page }) => page.addInitScript(() => addEventListener("scroll", () => { window.scrolledAt = performance.now(); }, true)));
/** The page has answered what was done to it. */
const drawn = (page: Page) => page.evaluate(async () => { for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame); });
/** Where the paper is, where each figure is on it, and what is chosen or written in. */
const look = (page: Page) => page.evaluate(surface => {
  const paper = document.querySelector(surface)!, canvas = paper.querySelector<HTMLElement>(".whiteboard-canvas") ?? paper.querySelector<HTMLElement>(".page-canvas")!;
  const sheet = canvas.getBoundingClientRect(), scale = sheet.width / canvas.offsetWidth;
  const figures = Object.fromEntries(Array.from(paper.querySelectorAll<HTMLElement>(".overlay-shape[data-overlay-shape-id]:not(.notebook-preview *, .notebook-reshaped *)"), el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return [el.dataset.overlayShapeId!, [x - sheet.x, y - sheet.y, width, height].map(way => way / scale)];
  }));
  return { x: sheet.x, y: sheet.y, figures, chosen: document.querySelectorAll(".notebook-selection").length,
    writes: !!document.activeElement?.closest(".editor-canvas [contenteditable=true]"), tool: document.querySelector(".notebook-primary-tools [aria-pressed=true]")?.getAttribute("aria-label") };
}, surface);
/** Pulls by one finger from there, and says what went along. A pull changes nothing else: what is chosen, what is written in, the tool. */
async function pulled(page: Page, at: At, by: At = [6, -240]) {
  const before = await look(page);
  await pull(page, at, by, { steps: 6 });
  await drawn(page);
  const after = await look(page), far = Math.hypot(after.x - before.x, after.y - before.y);
  return [far > 150 && "紙", far > 4 && far <= 150 && "紙が少し", Object.entries(after.figures).some(([id, box]) => box.some((way, i) => Math.abs(way - before.figures[id]?.[i]) > 2)) && "物", after.chosen !== before.chosen && "選択",
    after.writes !== before.writes && "文字の入力", after.tool !== before.tool && "道具"].filter(Boolean).join("と") || "動かない";
}
/** Where that place is, brought to the middle of the window as far as the paper goes, unless it lies well inside of it. */
async function at(page: Page, place: Place) {
  const there = await page.evaluate(find, place);
  const moved = await page.evaluate(([surface, [x, y]]) => {
    const scroller = document.querySelector(surface)!, from = [scroller.scrollLeft, scroller.scrollTop];
    if (scroller.querySelector(".whiteboard-canvas") || (x > 40 && x < innerWidth - 40 && y > 420 && y < innerHeight - 220)) return false;
    scroller.scrollBy({ left: x - innerWidth / 2, top: y - 560, behavior: "instant" });
    return from[0] !== scroller.scrollLeft || from[1] !== scroller.scrollTop;
  }, [surface, there] as const);
  if (!moved) return there;
  await drawn(page);
  return page.evaluate(find, place);
}
/** Until the page rests. A finger on one which has just moved stops it, and means nothing else. */
const rests = (page: Page) => page.evaluate(async () => { while (performance.now() - (window.scrolledAt ?? 0) < 250) await new Promise(requestAnimationFrame); });
/** What goes with a finger from each of these places. */
async function from(page: Page, places: readonly Place[], by: (i: number) => At = () => [6, -240]) {
  const went: Partial<Record<Place, string>> = {};
  for (const [i, place] of places.entries()) went[place] = await pulled(page, await at(page, place), by(i));
  await settled(page);
  return went;
}
const all = (places: readonly Place[], what = "紙") => Object.fromEntries(places.map(place => [place, what]));
const without = (...some: Place[]) => PLACES.filter(place => !some.includes(place));
const tap = async (page: Page, place: Place) => { const [x, y] = await at(page, place); await rests(page); await page.touchscreen.tap(x, y); await settled(page); };
const now = async (page: Page) => { const { chosen, writes, tool } = await look(page); return { chosen, writes, tool }; };

/** A finger right after the pencil is the hand which writes. */
const lifted = (page: Page) => page.waitForTimeout(600);
const caret = (page: Page) => expect.poll(async () => (await look(page)).writes).toBe(true);
const frame = (page: Page, shown = 1) => expect(page.locator(".notebook-selection")).toHaveCount(shown);
/** The pencil goes around that place. */
const around = async (page: Page, place: Place) => {
  const [x, y] = await at(page, place);
  await stylus(page, [[x - 90, y - 40], [x + 90, y - 40], [x + 90, y + 40], [x - 90, y + 40], [x - 90, y - 38]]);
};
/** The keyboard takes the lower part of the screen. The browser of the tests has none. */
const keyboard = (page: Page) => page.evaluate(() => {
  Object.defineProperty(window.visualViewport!, "height", { configurable: true, get: () => innerHeight - 380 });
  window.visualViewport!.dispatchEvent(new Event("resize"));
});

/** What was done before, and with which tool. `but`: what does not move the paper then. */
const BEFORE: { state: string; tools: string[]; first(page: Page): Promise<unknown>; places?: readonly Place[]; but?: Partial<Record<Place, string>> }[] = [
  { state: "本文を直しているとき", tools: ["ボールペン", "なげなわ", "図形", "テキスト・数式"], first: async page => { await tap(page, "本文の文字"); await caret(page); } },
  { state: "本文を直していて、キーボードが出ているとき", tools: ["消しゴム", "テキスト・数式"], first: async page => { await tap(page, "本文の文字"); await caret(page); await keyboard(page); } },
  { state: "文字の箱に書いているとき", tools: ["テキスト・数式"], first: async page => { await tap(page, "文字の箱"); await caret(page); } },
  { state: "文字の箱に書き終えた後", tools: ["テキスト・数式"], first: async page => { await tap(page, "文字の箱"); await caret(page); await tap(page, "空いた紙"); await expect.poll(async () => (await look(page)).writes).toBe(false); } },
  { state: "図形の上に箱を作ったとき", tools: ["テキスト・数式"], first: async page => { await tap(page, "塗った図形"); await caret(page); } },
  { state: "グラフを選んだとき", tools: ["テキスト・数式", "マスキングテープ"], first: async page => { await tap(page, "グラフ"); await frame(page); }, places: [...without("グラフ"), ...CHOSEN], but: { 選んでいる物: "物", つまみ: "物" } },
  { state: "図形を選んだとき", tools: ["ボールペン", "消しゴム", "なげなわ", "図形"], first: async page => { await tap(page, "塗った図形"); await frame(page); }, places: [...without("塗った図形"), ...CHOSEN], but: { 選んでいる物: "物", つまみ: "物" } },
  { state: "固定した図形を選んだとき", tools: ["なげなわ", "蛍光ペン"], first: async page => { await tap(page, "固定した図形"); await frame(page); }, places: [...PLACES, "選んでいる物"] },
  { state: "何も入らないなげなわで囲んだとき", tools: ["なげなわ"], first: async page => {
    await around(page, "空いた紙"); await frame(page); await lifted(page);
  }, places: [...PLACES, "選んでいる物"] },
  { state: "なげなわで手書きを囲んだとき", tools: ["なげなわ"], first: async page => {
    await around(page, "手書き"); await frame(page); await lifted(page);
  }, places: [...without("手書き"), "選んでいる物"], but: { 選んでいる物: "物" } },
  { state: "ペンで書いた後", tools: ["ボールペン", "蛍光ペン", "消しゴム"], first: async page => { const [x, y] = await at(page, "空いた紙"); await stylus(page, line(x, y, x + 60, y + 10)); await lifted(page); } },
];

test.describe("指1本で紙が動く", () => {
  for (const tool of TOOLS) test(`${tool}で、どこから引いても`, async ({ page }) => {
    await openInApp(page, everything());
    await pick(page, tool);
    expect(await page.evaluate(stops)).toEqual([]);
    expect(await from(page, PLACES)).toEqual(all(PLACES));
  });
  for (const { state, tools, first, places = PLACES, but } of BEFORE) for (const tool of tools) test(`${tool}で、${state}`, async ({ page }) => {
    await openInApp(page, everything());
    await pick(page, tool);
    await first(page);
    const before = await now(page);
    expect(await from(page, places)).toEqual({ ...all(places), ...but });
    // It is still so, after all these pulls.
    expect(await now(page)).toEqual(before);
  });
});

/** Two fingers of the app zoom the page there. */
const zoomed = async (page: Page, scale: number) => {
  await page.evaluate(async scale => {
    const send = (detail: object) => { window.dispatchEvent(new CustomEvent("sigma-pinch", { detail })); return new Promise(requestAnimationFrame); }, [x, y] = [innerWidth / 2, innerHeight / 2];
    for (const phase of [{ phase: "began", scale: 1, x, y }, { phase: "changed", scale, x, y }, { phase: "ended" }]) await send(phase);
  }, scale);
  await settled(page);
};
test.describe("指1本で紙が動く", () => {
  for (const tool of ["ボールペン", "なげなわ", "テキスト・数式"]) test(`${tool}で、拡大しているとき。横へも動く`, async ({ page }) => {
    await openInApp(page, everything());
    await pick(page, tool);
    await zoomed(page, 2);
    expect(await page.evaluate(stops)).toEqual([]);
    expect(await from(page, PLACES, () => [-120, -240])).toEqual(all(PLACES));
    const start = await at(page, "塗った図形"), before = await look(page);
    await pull(page, start, [-140, 200]);
    const after = await look(page);
    // It follows once the finger has gone a little way.
    expect(Math.abs(after.x - before.x + 140)).toBeLessThan(25);
    expect(Math.abs(after.y - before.y - 200)).toBeLessThan(25);
  });

  test("紙に重ねてページ一覧を開いているとき。一覧は、紙を押したときと同じにしまわれる", async ({ page }) => {
    await openInApp(page, everything());
    await pick(page, "ボールペン");
    const list = page.getByRole("complementary", { name: "ページ一覧" });
    for (const place of ["固定した図形", "画像", "手書き", "線"] as const) {
      const start = await at(page, place);
      await button(page, "ページ一覧").click();
      await expect(list).toBeVisible();
      await settled(page);
      expect(await page.evaluate(stops)).toEqual([]);
      expect(await pulled(page, start), place).toBe("紙");
      await expect(list).toHaveCount(0);
    }
  });
  test.describe("横向き", () => {
    test.use({ viewport: { width: 1194, height: 834 } });
    test("ページ一覧を横に開いているとき", async ({ page }) => {
      await openInApp(page, everything());
      await pick(page, "テキスト・数式");
      await button(page, "ページ一覧").click();
      await settled(page);
      await page.screenshot({ path: test.info().outputPath("list.png") });
      expect(await page.evaluate(stops)).toEqual([]);
      expect(await from(page, without("紙の外"))).toEqual(all(without("紙の外")));
      await expect(page.getByRole("complementary", { name: "ページ一覧" })).toBeVisible();
    });
  });

  test("メニューを開いているとき", async ({ page }) => {
    await openInApp(page, everything());
    for (const tool of ["ボールペン", "テキスト・数式"]) for (const menu of ["その他", "挿入"]) {
      await pick(page, tool);
      const start = await at(page, "塗った図形");
      await button(page, menu).click();
      await expect(page.locator(".notebook-pop")).toBeVisible();
      await settled(page);
      expect(await pulled(page, start), tool + menu).toBe("紙");
      if (await page.locator(".notebook-pop").count()) await button(page, menu).click();
    }
  });

  // What opens a menu as a button does (`body-parts.spec.ts`) is only pressed.
  test("問題の名前と「…」の上から引いても。メニューは開かない", async ({ page }) => {
    const paragraphs = (count: number, more: object = {}) => Array.from({ length: count }, (_, i) => ({ ...text(`p_${count}_${i}`, LONG), ...more }));
    await openInApp(page, sample([...paragraphs(5), { type: "problem", id: "q", tags: [], lead: [], prompt: [text("q_1", "次の極限を求めよ。")], hints: [], solution: [] }, ...paragraphs(4, { pagination: { break: true } })]));
    const middle = async (of: string): Promise<At> => { const { x, y, width, height } = (await page.locator(of).first().boundingBox())!; return [x + width / 2, y + height / 2]; };
    const away = async (of: string) => {
      for (const by of [[6, -240], [-6, 240]] as const) expect(await pulled(page, await middle(of), by), of).toBe("紙");
      await expect(page.getByRole("menu")).toHaveCount(0);
    };
    for (const tool of TOOLS) { await pick(page, tool); await away(".problem-area-side-note > span"); }
    await rests(page);
    const { x, y, height } = await glyph(page, "次の極限");
    await page.touchscreen.tap(x + 2, y + height / 2);
    await caret(page);
    await away(".problem-area-side-note > span");
    await away(".problem-area-flow-unit:focus-within > .problem-action-button");
    expect(await now(page)).toMatchObject({ writes: true });
  });
});

const BOARD = PLACES.filter(place => !["本文の文字", "本文の脇", "紙の外", "ページの境目"].includes(place));
/** The board has no end. It goes back again, so that all stays in sight. */
const andBack = (i: number): At => i % 2 ? [-6, 200] : [6, -200];
test.describe("ホワイトボードでも、指1本で紙が動く", () => {
  for (const tool of TOOLS) test(`${tool}で、どこから引いても`, async ({ page }) => {
    await openInApp(page, everything({ board: true }));
    await pick(page, tool);
    expect(await from(page, BOARD, andBack)).toEqual(all(BOARD));
  });
  for (const [tool, place, places, but] of [
    ["ボールペン", "塗った図形", [...BOARD.filter(place => place !== "塗った図形"), ...CHOSEN], { 選んでいる物: "物", つまみ: "物" }],
    ["なげなわ", "固定した図形", [...BOARD, "選んでいる物"], {}],
    // The bar of the graph lies over what is above it.
    ["テキスト・数式", "グラフ", [...BOARD.filter(place => !["グラフ", "図形の中", "図形の線", "塗った図形"].includes(place)), ...CHOSEN], { 選んでいる物: "物", つまみ: "物" }],
  ] as [string, Place, Place[], object][]) test(`${tool}で、${place}を選んだとき`, async ({ page }) => {
    await openInApp(page, everything({ board: true }));
    await pick(page, tool);
    await tap(page, place);
    await frame(page);
    const before = await now(page);
    expect(await from(page, places, andBack)).toEqual({ ...all(places), ...but });
    expect(await now(page)).toEqual(before);
  });
  test("テキスト・数式で、文字の箱に書いているとき", async ({ page }) => {
    await openInApp(page, everything({ board: true }));
    await pick(page, "テキスト・数式");
    await tap(page, "文字の箱");
    await caret(page);
    const places = BOARD.filter(place => place !== "文字の箱");
    expect(await from(page, places, andBack)).toEqual(all(places));
    expect(await now(page)).toMatchObject({ writes: true });
  });
});

/** The app around the page, with two notes, and a shared material of somebody else in which one is a `role`. */
async function inTabs(page: Page, role = "editor") {
  const service = new ShareService([alice.actorId, bob]), tablet = new TabletApp(page, service, alice), note = (title: string, ink = true) => ({ ...stored(everything({ ink })), docId: "doc_" + title, metadata: { title } }) as SigmaDocument;
  for (const title of ["数学", "英語"]) tablet.put(note(title));
  const id = crypto.randomUUID();
  service.materials.push({ id, node: crypto.randomUUID(), operationId: "theirs", owner: bob, state: "active", // The service of the tests begins without handwriting.
    room: new InkRoom(note("共有の数学", false), id, service.actors, service.people) });
  service.members.set(id, [{ userId: alice.actorId, role }]);
  await tablet.start();
  return tablet;
}
const alice: Account = { actorId: "00000000-0000-4000-8000-0000000000a1", email: "alice@example.test", displayName: "alice" }, bob = "00000000-0000-4000-8000-0000000000b2";
const SOME = ["空いた紙", "本文の文字", "塗った図形", "グラフ", "文字の箱", "紙の外", "ページの境目"] as const;
test.describe("開き方が違っても、指1本で紙が動く", () => {
  test("共有の教材を編集できるとき", async ({ page }) => {
    await inTabs(page, "editor");
    await button(page, "共有アイテム").click();
    await page.getByRole("button", { name: /^共有の数学(?! の操作)/ }).click();
    await ready(page);
    for (const tool of ["ボールペン", "なげなわ", "テキスト・数式"]) {
      await pick(page, tool);
      expect(await page.evaluate(stops)).toEqual([]);
      expect(await from(page, SOME), tool).toEqual(all(SOME));
    }
    await tap(page, "塗った図形");
  });
  test("共有の教材を見るだけのとき", async ({ page }) => {
    await inTabs(page, "viewer");
    await button(page, "共有アイテム").click();
    await page.getByRole("button", { name: /^共有の数学(?! の操作)/ }).click();
    await ready(page);
    await page.screenshot({ path: test.info().outputPath("viewer.png") });
    expect(await page.evaluate(stops)).toEqual([]);
    expect(await from(page, without("手書き"))).toEqual(all(without("手書き")));
  });
  test("タブを行き来した後", async ({ page }) => {
    const tablet = await inTabs(page);
    await tablet.open("数学"); await ready(page);
    await pick(page, "テキスト・数式");
    await tap(page, "文字の箱"); await caret(page);
    expect(await from(page, SOME)).toEqual(all(SOME));
    await tablet.open("英語"); await ready(page);
    expect(await from(page, SOME)).toEqual(all(SOME));
    for (const name of ["数学", "英語"]) {
      await page.locator(".note-tabs").getByRole("tab", { name }).click();
      await expect(page.locator(".note-tabs").getByRole("tab", { name })).toHaveAttribute("aria-selected", "true");
      await settled(page);
      expect(await from(page, SOME), name).toEqual(all(SOME));
    }
  });
});

/** What the text tool finds in a body with every kind of block. */
const body = () => sample([
  { ...text("h", "数列の復習"), type: "heading", level: 1 }, text("p1", LONG),
  { type: "boxBlock", id: "b", styleId: "splitbox", title: [{ type: "text", text: "二つの欄" }], subtitle: [{ type: "text", text: "例題" }], blocks: [text("b1", "上に有界なら収束する")] },
  { type: "problem", id: "q", tags: [], lead: [], prompt: [text("q1", "次の極限を求めよ。")], hints: [], solution: [text("q2", "答えは1")] },
  { type: "layoutSection", id: "s", layout: { columnCount: 2, columnGapMm: 8 }, children: [text("s1", LONG), text("s2", LONG), text("s3", LONG)] },
  { type: "list", listType: "bullet", id: "l", items: [["l1", "箇条書きの一つめ"], ["l2", "箇条書きの二つめ"]].map(([id, value]) => ({ type: "listItem", id, children: [text("p_" + id, value).children[0]] })) },
  ...Array.from({ length: 40 }, (_, i) => text("t" + i, LONG)),
], [], "2.1");
const middle = (page: Page, name: string) => page.evaluate(([surface, name]) => {
  const { x, y, width, height } = document.querySelector(`${surface} ${name}`)!.getBoundingClientRect();
  return [Math.round(x + width / 2), Math.round(y + height / 2)] as const;
}, [surface, name] as const);
test.describe("本文のどの部品からでも、指1本で紙が動く", () => {
  for (const tool of ["ボールペン", "テキスト・数式"]) for (const [what, name] of [["段の間", ".layout-section-column-resize-handle"], ["見出しの境目", ".sigma-doc-box-split-handle"]]) test(`${tool}で、${what}から`, async ({ page }) => {
    await openInApp(page, body());
    await pick(page, tool);
    expect(await page.evaluate(stops)).toEqual([]);
    expect(await pulled(page, await middle(page, name))).toBe("紙");
  });
  for (const [what, words] of [["段落", "単調性"], ["箱の中", "上に有界"], ["問題", "次の極限"], ["段組", "数列の極限を"]]) test(`${what}を直しているとき`, async ({ page }) => {
    await openInApp(page, body());
    await pick(page, "ボールペン");
    const { x, y } = await glyph(page, words);
    await page.touchscreen.tap(x + 4, y + 8);
    await caret(page);
    await settled(page);
    expect(await page.evaluate(stops)).toEqual([]);
    expect(await pulled(page, [x + 4, y + 8])).toBe("紙");
    expect(await look(page)).toMatchObject({ writes: true });
  });
});

test.describe("「指で書く」", () => {
  const turnOn = async (page: Page) => {
    await button(page, "その他").click();
    await page.getByRole("switch", { name: "指で書く" }).click();
    await button(page, "その他").click();
  };
  const sign = (page: Page) => page.locator("[data-island=history]").getByRole("button", { name: "指で書く" });
  test("入れると指は道具として働き、紙は動かない。取り消しの隣に印が出て、押すと切れて紙が動く", async ({ page }) => {
    await openInApp(page, everything());
    await expect(sign(page)).toHaveCount(0);
    await turnOn(page);
    await expect(sign(page)).toHaveAttribute("aria-pressed", "true");
    await page.screenshot({ path: test.info().outputPath("sign.png") });
    for (const tool of TOOLS) {
      await pick(page, tool);
      const start = await at(page, "空いた紙"), before = await look(page);
      await pull(page, start, [6, -240]);
      await settled(page);
      const after = await look(page);
      expect([after.x, after.y], tool).toEqual([before.x, before.y]);
      if (tool === "ボールペン") await expect(page.locator(surface + " [data-ink-brush=pen]")).toHaveCount(2);
    }
    await pick(page, "ボールペン");
    await sign(page).click();
    await expect(sign(page)).toHaveCount(0);
    expect(await from(page, SOME)).toEqual(all(SOME));
  });
  test("紙を引いたときの案内からは入らない。案内の上から引いても紙が動く", async ({ page }) => {
    await openInApp(page, everything());
    await pick(page, "ボールペン");
    expect(await pulled(page, await at(page, "空いた紙"))).toBe("紙");
    const toast = page.locator("[data-toast=info]"), words = toast.locator("[data-toast-message]");
    await expect(toast).toContainText("指では紙が動きます");
    // All of it is read, and only the way out is pressed.
    expect(await words.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(toast.getByRole("button")).toHaveCount(1);
    const { x, y, width, height } = (await words.boundingBox())!;
    expect(await pulled(page, [x + width / 2, y + height / 2])).toBe("紙");
    await toast.getByRole("button").click();
    await expect(toast).toHaveCount(0);
    await expect(sign(page)).toHaveCount(0);
  });
});

/** A finger lands there, lifts without having moved, and `does` that. A tap beside it ends that again, and begins nothing. */
async function taps(page: Page, place: Place, does: string, typing: boolean) {
  const [x, y] = await at(page, place);
  await rests(page);
  const before = await look(page);
  await page.touchscreen.tap(x, y);
  // A box opens in its own time. Where nothing is to come of it, the page has that time as well.
  if (does === "何もしない") await settled(page);
  await expect.poll(async () => {
    const after = await look(page), added = Object.keys(after.figures).length - Object.keys(before.figures).length;
    return [Math.hypot(after.x - before.x, after.y - before.y) > 2 && "紙が動く", after.chosen && "選ぶ", after.writes && (added ? "箱を作る" : "文字を直す")].filter(Boolean).join("と") || "何もしない";
  }, place).toBe(does);
  if (does === "何もしない") return;
  // Only from the text of the body the text tool goes on into a box at once.
  if (place === "空いた紙" || (typing && place === "本文の文字")) await tap(page, BESIDE);
  if (place !== "空いた紙") await tap(page, "空いた紙");
  await expect.poll(async () => { const { chosen, writes } = await look(page); return [chosen, writes]; }, `beside ${place}, ${does}`).toEqual([0, false]);
}
/** Handwriting is chosen by the lasso only. */
const TAPPED: Record<(typeof PLACES)[number], [tools: string, text: string]> = {
  空いた紙: ["何もしない", "箱を作る"], 本文の文字: ["文字を直す", "文字を直す"], 図形の中: ["選ぶ", "箱を作る"], 図形の線: ["選ぶ", "箱を作る"], 塗った図形: ["選ぶ", "箱を作る"],
  線: ["選ぶ", "箱を作る"], 固定した図形: ["選ぶ", "箱を作る"], グラフ: ["選ぶ", "選ぶ"], 立体: ["選ぶ", "箱を作る"], 画像: ["選ぶ", "箱を作る"], 表: ["選ぶ", "箱を作る"],
  文字の箱: ["選ぶ", "文字を直す"], 手書き: ["何もしない", "箱を作る"], 本文の脇: ["何もしない", "箱を作る"], 紙の外: ["何もしない", "何もしない"], ページの境目: ["何もしない", "箱を作る"],
};
test.describe("動かさずに離すと、押したことになる", () => {
  for (const board of [false, true]) for (const tool of TOOLS) test(`${board ? "ホワイトボードの" : ""}${tool}で`, async ({ page }) => {
    await openInApp(page, everything({ board }));
    await pick(page, tool);
    const typing = tool === "テキスト・数式", figures = Object.keys((await look(page)).figures);
    for (const place of board ? BOARD : PLACES) {
      await taps(page, place, TAPPED[place as keyof typeof TAPPED][+typing], typing);
      // Nothing stays of a box which was left empty, on a board as in a note.
      await expect.poll(async () => Object.keys((await look(page)).figures), `after ${place}`).toEqual(figures);
    }
  });
});

/** How far the page is scrolled. */
const top = (page: Page) => page.evaluate(surface => document.querySelector(surface)!.scrollTop, surface);
test.describe("続けて触れても", () => {
  for (const tool of ["ボールペン", "テキスト・数式"]) test(`${tool}で、押した直後に引くと紙が動く`, async ({ page }) => {
    await openInApp(page, everything());
    await pick(page, tool);
    for (const [place, to] of [["空いた紙", "空いた紙"], ["本文の文字", "本文の文字"], ["塗った図形", "図形の中"], ["文字の箱", "紙の外"], ["紙の外", "塗った図形"]] as [Place, Place][]) {
      const [x, y] = await at(page, place), next = await page.evaluate(find, to), before = await top(page);
      await rests(page);
      await page.touchscreen.tap(x, y);
      await pull(page, next, [6, -240]);
      await settled(page);
      expect(await top(page) - before, `${place}の後に${to}`).toBeGreaterThan(200);
    }
  });
  test("引いて離し、また引くと、続けて動く", async ({ page }) => {
    await openInApp(page, everything());
    await pick(page, "ボールペン");
    const start = await at(page, "空いた紙"), before = await top(page);
    for (let i = 0; i < 5; i++) await pull(page, start, [0, -240], { rest: 80 });
    expect(await top(page) - before).toBeGreaterThan(5 * 200);
  });
  test("勢いをつけて離すと滑り、自然に止まる。滑っている紙は、触ると止まるだけで何も選ばない", async ({ page }) => {
    await openInApp(page, everything());
    await pick(page, "ボールペン");
    const start = await at(page, "空いた紙");
    await pull(page, start, [0, -240], { steps: 5, rest: 0 });
    const left = await top(page);
    await expect.poll(() => top(page)).toBeGreaterThan(left + 100);
    await rests(page);

    // Pulled the other way, a figure comes under the finger which stops the page.
    await tap(page, "空いた紙");
    await pull(page, start, [0, -240], { steps: 5, rest: 0 });
    await expect.poll(async () => await top(page) - left).toBeGreaterThan(100);
    await touch(page, "touchStart", [420, 700]);
    const held = await top(page);
    await page.waitForTimeout(200);
    expect(Math.abs(await top(page) - held)).toBeLessThan(2);
    await touch(page, "touchEnd", [420, 700]);
    await settled(page);
    expect(Math.abs(await top(page) - held)).toBeLessThan(2);
    expect(await now(page)).toEqual({ chosen: 0, writes: false, tool: "書く" });
  });
  test("ペンの直後と、ペンが付いている間は、手が引いても紙は動かない。離れた後は動く", async ({ page }) => {
    await openInApp(page, everything());
    await pick(page, "ボールペン");
    const [x, y] = await at(page, "空いた紙"), before = await top(page);
    await stylus(page, line(x, y, x + 60, y + 10), { lift: false });
    await pull(page, [x + 200, y + 100], [6, -240]);
    expect(await top(page)).toBe(before);
    await stylus(page, line(x + 60, y + 10, x + 90, y + 10), { down: false });
    await pull(page, [x + 200, y + 100], [6, -240]);
    expect(await top(page)).toBe(before);
    await expect(page.locator(surface + " [data-ink-brush=pen]")).toHaveCount(2);
    await lifted(page);
    expect(await pulled(page, [x + 200, y + 100])).toBe("紙");
  });
  test("引いている間にペンが触れると、紙は手を離れてそこで止まる", async ({ page }) => {
    await openInApp(page, everything());
    await pick(page, "ボールペン");
    const [x, y] = await at(page, "空いた紙");
    await touch(page, "touchStart", [x, y]);
    for (let i = 1; i <= 8; i++) { await touch(page, "touchMove", [x, y - i * 10]); await page.waitForTimeout(12); }
    const held = await top(page);
    await stylus(page, line(x - 200, y, x - 140, y + 10), { lift: false });
    await touch(page, "touchMove", [x, y - 200]);
    expect(await top(page)).toBe(held);
    await stylus(page, line(x - 140, y + 10, x - 100, y + 10), { down: false });
    await touch(page, "touchEnd", [x, y - 200]);
    await settled(page);
    expect(await top(page)).toBe(held);
    await expect(page.locator(surface + " [data-ink-brush=pen]")).toHaveCount(2);
  });
  test("2本目の指が付くと、紙は1本目に付いていかない（拡大はアプリが受け持つ）", async ({ page }) => {
    await openInApp(page, everything());
    await pick(page, "ボールペン");
    const [x, y] = await at(page, "空いた紙");
    await touch(page, "touchStart", [x, y]);
    for (let i = 1; i <= 8; i++) { await touch(page, "touchMove", [x, y - i * 10]); await page.waitForTimeout(12); }
    const held = await top(page);
    await touch(page, "touchStart", [x, y - 80], [x + 160, y]);
    await touch(page, "touchMove", [x, y - 200], [x + 160, y]);
    expect(await top(page)).toBe(held);
    await touch(page, "touchEnd", [x, y - 200], [x + 160, y]);
    await settled(page);
    expect(await top(page)).toBe(held);
    expect(await pulled(page, [x, y])).toBe("紙");
  });
  test("iPadOS が紙を動かし始めた指には、付いていかない", async ({ page }) => {
    await openInApp(page, everything());
    await pick(page, "ボールペン");
    const [x, y] = await at(page, "空いた紙"), before = await top(page);
    await touch(page, "touchStart", [x, y]);
    await touch(page, "touchMove", [x, y - 12]);
    await touch(page, "touchCancel", [x, y - 12]);
    await settled(page);
    expect(await top(page)).toBe(before);
  });
  test("直している文字を選んであるときは、指を iPadOS に任せる", async ({ page }) => {
    await openInApp(page, everything());
    await pick(page, "テキスト・数式");
    await tap(page, "本文の文字");
    await caret(page);
    for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowRight");
    await expect.poll(() => page.evaluate(() => getSelection()?.type)).toBe("Range");
    const before = await top(page);
    await pull(page, await page.evaluate(find, "本文の文字" as Place), [6, -240]);
    expect(await top(page)).toBe(before);
    expect(await page.evaluate(() => getSelection()?.type)).toBe("Range");
  });
});

test.describe("選んでいる物とつまみは、紙を動かさずに引ける", () => {
  for (const place of ["図形の中", "線", "グラフ", "立体", "画像", "表", "文字の箱"] as const) test(place, async ({ page }) => {
    await openInApp(page, everything());
    await pick(page, "ボールペン");
    await tap(page, place);
    await frame(page);
    const rooms = page.locator(".notebook-grips > [data-room]"), names = await rooms.evaluateAll(all => all.map(el => (el as HTMLElement).dataset.room!));
    expect(names.length).toBeGreaterThan(1);
    for (const name of names) {
      const { x, y, width, height } = (await page.locator(`.notebook-grips > [data-room="${name}"]`).boundingBox())!;
      expect(await pulled(page, [x + width / 2, y + height / 2], [30, 40]), name).toBe("物");
      await button(page, "取り消す").click();
      await settled(page);
      await frame(page);
    }
    expect(await pulled(page, await page.evaluate(find, "選んでいる物" as Place), [40, -60])).toBe("物");
  });
  test("テキスト・数式では、長押しで選んでから引く", async ({ page }) => {
    await openInApp(page, everything());
    await pick(page, "テキスト・数式");
    for (const place of ["塗った図形", "画像", "文字の箱"] as const) {
      const start = await at(page, place);
      await touch(page, "touchStart", start);
      await expect(page.getByRole("menu")).toBeVisible();
      await touch(page, "touchEnd", start);
      await frame(page);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
      expect(await pulled(page, await page.evaluate(find, "選んでいる物" as Place), [30, 60]), place).toBe("物");
      await tap(page, "空いた紙");
      await frame(page, 0);
    }
  });
});

test("切り抜いている間も、枠の外から引くと紙が動く", async ({ page }) => {
  await openInApp(page, everything());
  await pick(page, "なげなわ");
  for (const [place, name] of [["画像", "トリミング"], ["グラフ", "表示領域をトリミング"]] as [Place, string][]) {
    await tap(page, place);
    await frame(page);
    await page.locator(".notebook-actions").getByRole("button", { name, exact: true }).click();
    await settled(page);
    await page.screenshot({ path: test.info().outputPath(`crop-${place}.png`) });
    const places = ["空いた紙", "本文の文字", "文字の箱", "紙の外"] as const;
    expect(await from(page, places), place).toEqual(all(places));
    await page.keyboard.press("Escape");
    await tap(page, "空いた紙");
  }
});
