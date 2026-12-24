import { expect, test, type Page } from "@playwright/test";
import { pull, touch } from "./fingers";
import { openInApp, savedInApp } from "./fixtures";
import { library } from "./material";
import { addPage, atRest, button, geo, line, LONG, open, pencil, pick, reopen, sample, saved, settled, shapesOf, sheetsOf, strokes, stylus, text, writeAt, type At } from "./notebook";
import { everything } from "./one-finger";

/*
 * Past the end of the last page the next sheet comes up from below. It is pale as long as it would go back again, and paper
 * once it stays. The note has it from when something is on it.
 */
const surface = ".tablet-editor:not([hidden]) .editor-canvas";
/** So far past the end it stays (`READY_PX`). */
const READY = 96;
const MIDDLE: At = [400, 900];
/** So many pages with ruled paper and some text on each. `blank`: the last one is empty. */
const note = (count = 1, { blank = false } = {}) => sample(Array.from({ length: count }, (_, i) => [{ type: "pageSection", id: "section_" + i, background: "lines" },
  text("p_" + i, blank && i === count - 1 ? "" : LONG)]).flat(), [], "2.1");

/** The pages on the paper, where it is, and what comes up below them. */
const look = (page: Page) => page.evaluate(surface => {
  const scroller = document.querySelector<HTMLElement>(surface)!, canvas = scroller.querySelector<HTMLElement>(".page-canvas")!, coming = scroller.querySelector<HTMLElement>(".notebook-coming");
  const sheet = coming?.getBoundingClientRect();
  const seen = !!coming && !!sheet!.height && sheet!.top < scroller.getBoundingClientRect().bottom && Number(getComputedStyle(coming).opacity) > 0;
  return { pages: Number(canvas.dataset.pageCount), top: Math.round(scroller.scrollTop), next: !seen ? "none" : coming.hasAttribute("data-ready") ? "paper" : "pale" };
}, surface);
/** Once nothing moves any more, and the pages are laid out. */
const rested = async (page: Page) => { const now = await atRest(page, () => look(page)); await settled(page); return now; };
/** The same as before. The scroller rounds where it is put. */
const same = (now: Awaited<ReturnType<typeof look>>, before: typeof now) => {
  expect({ ...now, top: 0 }).toEqual({ ...before, top: 0 });
  expect(Math.abs(now.top - before.top)).toBeLessThanOrEqual(1);
};
/** The sheets of paper on the screen: their size, and what is ruled on them. */
const papers = (page: Page) => page.locator(surface + " .page-backdrop .a4-page-sheet").evaluateAll(all => all.map(el => {
  const { width, height } = el.getBoundingClientRect();
  return { ruled: getComputedStyle(el).backgroundImage, width: Math.round(width * 10) / 10, height: Math.round(height * 10) / 10 };
}));
/** The menu 「…」 is open meanwhile. */
const inMore = async (page: Page, act: () => Promise<unknown>) => { await button(page, "その他").click(); await act(); await button(page, "その他").click(); };
/** The paper at its end, where the last page is all in sight. */
const toEnd = async (page: Page) => {
  await page.locator(surface).evaluate(el => { el.scrollTop = el.scrollHeight; });
  return rested(page);
};
const toTop = async (page: Page) => {
  await page.locator(surface).evaluate(el => { el.scrollTop = 0; });
  return rested(page);
};
const label = async (page: Page) => (await button(page, "ページ一覧").innerText()).replaceAll(" ", "");
/** What the file is now, letter by letter. What waits is written first, as when the app is left. */
const file = (page: Page) => page.evaluate(async () => {
  window.dispatchEvent(new CustomEvent("sigma-flush", { detail: true }));
  for (let i = 0; i < 2; i++) await new Promise(done => requestAnimationFrame(done));
  return localStorage.getItem("sigma-ipad")!;
});

/** A finger which stays on the glass between its ways. */
async function finger(page: Page, [x, y]: At = MIDDLE) {
  await touch(page, "touchStart", [x, y]);
  return {
    /** Moves the paper up by so much, at the speed of a hand. */
    async pull(way: number) {
      for (let i = 1; i <= 10; i++) { await touch(page, "touchMove", [x, y - way * i / 10]); await page.waitForTimeout(12); }
      y -= way;
      await page.waitForTimeout(80);
    },
    async lift() { await page.waitForTimeout(120); await touch(page, "touchEnd", [x, y]); },
  };
}
/** Pulls the end of the paper up by a finger which rests before it leaves, and waits until all is done. */
const pullUp = async (page: Page, way = 320) => { await pull(page, [MIDDLE[0], 1000], [0, -way]); return rested(page); };
/** The paper comes down again under the finger, as far as it goes. */
async function backUp(page: Page) {
  for (let i = 0; i < 12 && (await look(page)).top > 0; i++) { await pull(page, [400, 300], [0, 800]); await page.waitForTimeout(150); }
  return rested(page);
}
/**
 * iPadOS scrolls: the page hears nothing of the finger but what the app tells (`PencilInput.swift`). The paper goes `by` with
 * the hand, then `on` without it.
 */
const byApp = (page: Page, by: number, on = 0) => page.evaluate(async ([surface, by, on]) => {
  const scroller = document.querySelector<HTMLElement>(surface)!, frame = () => new Promise(done => requestAnimationFrame(done));
  const hold = (holds: boolean) => window.dispatchEvent(new CustomEvent("sigma-hold", { detail: holds }));
  hold(true);
  await frame();
  for (let i = 0; i < 12; i++) { scroller.scrollTop += by / 12; await frame(); }
  hold(false);
  for (let left = on; left > 4; left *= .85) { scroller.scrollTop += left * .15; await frame(); }
}, [surface, by, on] as const);

test.describe("最後のページを過ぎてスクロールする", () => {
  test("ゆっくり引くと次の紙が淡く見えてきて、残る所まで出ると紙になり、離すと1枚だけ残る", async ({ page }) => {
    await open(page, note());
    const start = await toEnd(page);
    expect(start).toMatchObject({ pages: 1, next: "none" });
    const hand = await finger(page);
    await hand.pull(70);
    expect(await look(page)).toMatchObject({ pages: 1, next: "pale" });
    await hand.pull(70);
    expect((await look(page)).top - start.top).toBeGreaterThan(READY);
    expect(await look(page)).toMatchObject({ pages: 1, next: "paper" });
    await hand.pull(200);
    const held = await look(page);
    await hand.lift();
    // The paper stays where the finger left it, and the sheet is a page now.
    const after = await rested(page);
    expect(after).toMatchObject({ pages: 2, next: "none" });
    expect(Math.abs(after.top - held.top)).toBeLessThanOrEqual(1);
    const [first, second] = await papers(page);
    expect(second).toEqual(first);
    expect(first.ruled).not.toBe("none");
  });

  test("少しだけ過ぎて離すと終わりへ戻り、引いてから戻して離しても増えない", async ({ page }) => {
    await open(page, note());
    const start = await toEnd(page);
    for (const ways of [[60], [95], [260, -200]]) {
      const hand = await finger(page);
      for (const way of ways) await hand.pull(way);
      expect((await look(page)).next).toBe("pale");
      await hand.lift();
      same(await rested(page), start);
    }
  });

  test("残る所を越えたときと戻ったときに、アプリへ知らせる", async ({ page }) => {
    await openInApp(page, note());
    await toEnd(page);
    const told = () => page.evaluate(() => window.tablet.sent.filter(message => message.action === "pull").map(message => message.armed));
    const hand = await finger(page);
    await hand.pull(140);
    expect(await told()).toEqual([true]);
    await hand.pull(-90);
    expect(await told()).toEqual([true, false]);
    await hand.lift();
    await rested(page);
    expect(await told()).toEqual([true, false]);
    // The app lets the paper go past the ends of the pages.
    expect(await page.evaluate(() => window.tablet.sent.filter(message => message.action === "tool").at(-1))).toMatchObject({ pages: true });
  });

  test("1回のスクロールで足すのは1枚まで。続けると1枚ずつ増え、何も書かずに上へ戻ると全部消える", async ({ page }) => {
    await open(page, note());
    const start = await toEnd(page), before = await file(page);
    await pull(page, [400, 1150], [0, -1000], { steps: 30 });
    expect(await rested(page)).toMatchObject({ pages: 2, next: "none" });
    for (const pages of [3, 4]) {
      await toEnd(page);
      expect(await pullUp(page)).toMatchObject({ pages, next: "none" });
    }
    expect(await label(page)).toBe("1/1");
    expect(await backUp(page)).toMatchObject({ pages: 1, top: 0, next: "none" });
    same(await toEnd(page), start);
    expect(await file(page)).toBe(before);
  });

  test("速くはじくと、終わりで止まらずに次の紙が出る。続けてはじくと、また1枚出る", async ({ page }) => {
    await open(page, note());
    await toEnd(page);
    const flick = () => pull(page, [400, 1000], [0, -420], { steps: 5, rest: 0 });
    await flick();
    expect(await rested(page)).toMatchObject({ pages: 2, next: "none" });
    // Again and again, without waiting for the paper to rest.
    for (let i = 0; i < 3; i++) { await flick(); await page.waitForTimeout(500); }
    const { pages, next } = await rested(page);
    expect(next).toBe("none");
    expect(pages).toBeGreaterThanOrEqual(3);
    expect(pages).toBeLessThanOrEqual(5);
  });

  test("前のページから勢いよく送って、惰性で終わりに着いたときも1枚出る。手前で止まれば出ない", async ({ page }) => {
    await open(page, note(3));
    const { top: end } = await toEnd(page);
    await toTop(page);
    await pull(page, [400, 700], [0, -120], { steps: 4, rest: 0 });
    expect(await rested(page)).toMatchObject({ pages: 3, next: "none" });
    // The finger leaves on the page before, some way from the end: a slow machine sends the paper less far.
    await page.locator(surface).evaluate((el, top) => { el.scrollTop = top; }, end - 1400);
    expect(await rested(page)).toMatchObject({ pages: 3, next: "none" });
    await pull(page, [400, 1100], [0, -1000], { steps: 6, rest: 0 });
    const far = await rested(page);
    expect(far).toMatchObject({ pages: 4, next: "none" });
    expect(far.top).toBeGreaterThan(end);
  });

  test("動いている紙を指で止めると、出ていた紙はそこで残る", async ({ page }) => {
    await open(page, note());
    await toEnd(page);
    await pull(page, [400, 1000], [0, -500], { steps: 5, rest: 0 });
    await touch(page, "touchStart", [400, 600]);
    await expect.poll(async () => (await look(page)).pages).toBe(2);
    await touch(page, "touchEnd", [400, 600]);
    expect(await rested(page)).toMatchObject({ pages: 2, next: "none" });
  });

  test("iPadOS が動かす紙でも、離した後の惰性の先でも、同じように出る", async ({ page }) => {
    await open(page, note(2));
    const start = await toEnd(page);
    await byApp(page, 60);
    same(await rested(page), start);
    await byApp(page, 60, 300);
    expect(await rested(page)).toMatchObject({ pages: 3, next: "none" });
    await toTop(page);
    await byApp(page, 500, 6000);
    expect(await rested(page)).toMatchObject({ pages: 3, next: "none" });
  });

  test("はじいた指の合図がアプリから遅れて届いても、1回のスクロールで足すのは1枚", async ({ page }) => {
    await open(page, note());
    await toEnd(page);
    await page.evaluate(surface => {
      const scroller = document.querySelector<HTMLElement>(surface)!, frame = () => new Promise(done => requestAnimationFrame(done));
      const hold = (holds: boolean) => window.dispatchEvent(new CustomEvent("sigma-hold", { detail: holds }));
      window.addEventListener("touchend", async () => {
        await new Promise(done => setTimeout(done, 20));
        hold(true);
        await frame();
        hold(false);
        // So strong that the paper would go past the end of a second sheet as well.
        for (let i = 0; i < 30; i++) { scroller.scrollTop += 80; await frame(); }
      }, { once: true });
    }, surface);
    await pull(page, [400, 1000], [0, -300], { steps: 5, rest: 60 });
    expect(await rested(page)).toMatchObject({ pages: 2, next: "none" });
  });

  test("ページの一覧や検索が紙を終わりへ動かしても、次の紙は出ない", async ({ page }) => {
    await open(page, note(3));
    await toTop(page);
    await page.locator(surface).evaluate(el => el.scrollTo({ top: el.scrollHeight, behavior: "smooth" }));
    expect(await rested(page)).toMatchObject({ pages: 3, next: "none" });
  });

  test("指で書くときは、1本では書けて何も出ず、2本で動かすと出る", async ({ page }) => {
    await open(page, note());
    await inMore(page, () => page.getByRole("switch", { name: "指で書く" }).click());
    const start = await toEnd(page);
    await pull(page, MIDDLE, [40, -300]);
    await expect.poll(async () => (await strokes(page)).length).toBe(1);
    same(await rested(page), start);
    const both = (y: number): At[] => [[300, y], [520, y]];
    await touch(page, "touchStart", ...both(900));
    // iPadOS moves the paper with two fingers then.
    await page.locator(surface).evaluate(async el => { for (let i = 0; i < 12; i++) { el.scrollTop += 20; await new Promise(done => requestAnimationFrame(done)); } });
    expect(await look(page)).toMatchObject({ next: "paper" });
    await touch(page, "touchEnd", ...both(900));
    expect(await rested(page)).toMatchObject({ pages: 2, next: "none" });
  });

  /** What the app tells of two fingers, which move the paper up and pinch it. */
  const pinch = async (page: Page, by: number, scale: number) => {
    await page.evaluate(async ([by, scale]) => {
      const send = async (detail: object) => { window.dispatchEvent(new CustomEvent("sigma-pinch", { detail })); await new Promise(done => requestAnimationFrame(done)); }, x = innerWidth / 2;
      await send({ phase: "began", scale: 1, x, y: 800 });
      for (let i = 1; i <= 10; i++) await send({ phase: "changed", scale: 1 + (scale - 1) * i / 10, x, y: 800 - by * i / 10 });
      await send({ phase: "ended" });
    }, [by, scale] as const);
    return rested(page);
  };
  test("2本指で上へ送ると出て、縮めたり広げたりするだけでは出ない", async ({ page }) => {
    await open(page, note());
    await toEnd(page);
    for (const scale of [.7, 1.4]) expect(await pinch(page, 0, scale)).toMatchObject({ pages: 1, next: "none" });
    await inMore(page, () => button(page, "画面の幅に合わせる").click());
    await toEnd(page);
    expect(await pinch(page, 300, 1.02)).toMatchObject({ pages: 2, next: "none" });
  });

  for (const zoom of [50, 200]) test(`表示が${zoom}%のときも、終わりを過ぎると出て、戻ると消える`, async ({ page }) => {
    await open(page, note());
    const name = zoom < 100 ? "縮小" : "拡大", percent = () => button(page, "画面の幅に合わせる").innerText().then(parseFloat);
    await inMore(page, async () => { for (let i = 0; i < 20 && (zoom < 100 ? await percent() > zoom : await percent() < zoom); i++) await button(page, name).click(); });
    const start = await toEnd(page);
    expect(start).toMatchObject({ pages: 1, next: "none" });
    same(await pullUp(page, 60), start);
    const added = await pullUp(page, 260);
    expect(added).toMatchObject({ pages: 2, next: "none" });
    expect(added.top).toBeGreaterThan(start.top);
    expect(await backUp(page)).toMatchObject({ pages: zoom < 100 ? 2 : 1, next: "none" });
    expect(await label(page)).toBe("1/1");
  });

  test.describe("横向き", () => {
    test.use({ viewport: { width: 1194, height: 834 } });
    test("画面を横にしても、横向きの用紙でも、同じように出る", async ({ page }) => {
      const doc = note() as ReturnType<typeof note> & { pageLayout?: object };
      doc.pageLayout = { preset: "A4", orientation: "landscape", pageSize: { widthMm: 297, heightMm: 210 }, marginsMm: { top: 18, right: 17, bottom: 18, left: 17 }, flow: { type: "columns", columnCount: 1, columnGapMm: 8 } };
      await open(page, doc);
      const start = await toEnd(page);
      await pull(page, [500, 700], [0, -60]);
      same(await rested(page), start);
      await pull(page, [500, 700], [0, -300]);
      expect(await rested(page)).toMatchObject({ pages: 2, next: "none" });
      const [first, second] = await papers(page);
      expect(second).toEqual(first);
      expect(first.width).toBeGreaterThan(first.height);
    });
  });

  test("キーボードが出ていて文字を打っている間も出て、打っている所はそのまま続けられる", async ({ page }) => {
    await open(page, note());
    await pick(page, "テキスト・数式");
    await toEnd(page);
    await writeAt(page, 300, 700, "はこ");
    // The keyboard makes the page of the app shorter.
    await page.setViewportSize({ width: 834, height: 780 });
    await rested(page);
    const writes = () => page.evaluate(() => !!document.activeElement?.closest("[contenteditable=true]"));
    expect(await writes()).toBe(true);
    // Beside the box, and in the margin at the end of the page, where a tap opens the footer.
    for (const [y, pages] of [[500, 2], [700, 3]]) {
      await toEnd(page);
      await pull(page, [400, y], [0, -260]);
      expect(await rested(page)).toMatchObject({ pages, next: "none" });
      expect(await writes()).toBe(true);
    }
    await page.keyboard.type("の続き");
    await expect.poll(async () => JSON.stringify(shapesOf(await saved(page)))).toContain("はこの続き");
    // It was written on the first page, and the sheet is still a blank one.
    expect(sheetsOf(await saved(page))).toHaveLength(1);
  });

  test("ペンで書いている間は、手が触れても出ない。紙が動いている所へペンを置くと、紙はその場で止まる", async ({ page }) => {
    await open(page, note());
    const start = await toEnd(page);
    await stylus(page, line(200, 700, 360, 720), { lift: false });
    await pull(page, [600, 1000], [0, -300]);
    same(await look(page), start);
    await stylus(page, line(360, 720, 420, 700), { down: false });
    same(await rested(page), start);
    expect(await strokes(page)).toHaveLength(1);

    await page.waitForTimeout(600);
    await pull(page, [400, 1000], [0, -300], { steps: 5, rest: 0 });
    await page.waitForTimeout(40);
    await stylus(page, line(200, 500, 300, 500), { lift: false });
    const under = await look(page);
    await page.waitForTimeout(500);
    expect((await look(page)).top).toBe(under.top);
    await stylus(page, line(300, 500, 380, 520), { down: false });
    await page.waitForTimeout(900);
    expect((await look(page)).top).toBe(under.top);
    expect(await strokes(page)).toHaveLength(2);
  });
});

test.describe("何も書かない次の紙は、ノートに入らない", () => {
  test("ファイルは1バイトも変わらず、保存もされず、数・一覧・PDF・取り消しにも出ない", async ({ page }) => {
    await openInApp(page, note(2));
    await toEnd(page);
    const undo = await button(page, "取り消す").getAttribute("aria-label");
    await pullUp(page);
    expect((await look(page)).pages).toBe(3);
    await page.waitForTimeout(1200);
    const quiet = async (at = "2/2") => {
      expect(await page.evaluate(() => window.tablet.saves)).toBe(0);
      expect(await label(page)).toBe(at);
      expect(await button(page, "取り消す").getAttribute("aria-label")).toBe(undo);
    };
    await quiet();
    await button(page, "ページ一覧").click();
    await expect(button(page, "2 ページ")).toBeVisible();
    await settled(page);
    await expect(page.getByRole("complementary", { name: "ページ一覧" }).getByRole("button", { name: / ページ$/ })).toHaveCount(2);
    await button(page, "ページ一覧").click();
    await button(page, "その他").click();
    await button(page, "PDFにする").click();
    await expect(page.locator(".preview-drawer [data-paged-surface-state=ready] .paged-surface-page")).toHaveCount(2);
    await page.getByRole("dialog", { name: "PDFプレビュー" }).getByRole("button", { name: "閉じる" }).click();
    await expect(page.locator(".preview-drawer")).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-flush", { detail: true })));
    await toTop(page);
    expect((await look(page)).pages).toBe(2);
    await quiet("1/2");
  });

  test("最後が白紙でも、前に保存されたページは消えない。その次にもう1枚出せる", async ({ page }) => {
    await open(page, note(2, { blank: true }));
    const before = await file(page);
    await toEnd(page);
    expect(await pullUp(page)).toMatchObject({ pages: 3 });
    expect(await backUp(page)).toMatchObject({ pages: 2 });
    expect(await label(page)).toBe("1/2");
    expect(await file(page)).toBe(before);
    expect(sheetsOf(await saved(page))).toHaveLength(2);
  });

  test("2.0 の教材でも、形も版も変わらない", async ({ page }) => {
    await open(page, sample([text("p_a", LONG), text("p_b", LONG)]));
    const before = await file(page);
    await toEnd(page);
    expect(await pullUp(page)).toMatchObject({ pages: 2 });
    expect(await file(page)).toBe(before);
    await toTop(page);
    expect(await file(page)).toBe(before);
    await toEnd(page);
    await pullUp(page);
    await pencil(page, line(300, 900, 420, 920));
    await expect.poll(async () => (await strokes(page)).length).toBe(1);
    const doc = await saved(page);
    expect(doc.version).toBe("2.1");
    expect(sheetsOf(doc)).toHaveLength(2);
  });

  test("ノート全体の設定を変えても、白紙はページにならない", async ({ page }) => {
    await open(page, note());
    await toEnd(page);
    await pullUp(page);
    await button(page, "その他").click();
    await button(page, "設定").click();
    const dialog = page.getByRole("dialog", { name: "設定", exact: true });
    await dialog.getByRole("button", { name: "背景の模様", exact: true }).click();
    await dialog.getByRole("button", { name: "ノート全体", exact: true }).click();
    await dialog.getByRole("radio", { name: "方眼" }).click();
    await dialog.getByRole("button", { name: "閉じる" }).first().click();
    await expect.poll(async () => (await saved(page)).pageLayout?.background).toBe("grid");
    expect(sheetsOf(await saved(page))).toHaveLength(1);
    expect(await rested(page)).toMatchObject({ pages: 2 });
    const [first, second] = await papers(page);
    expect(second).toEqual(first);
  });

  test("箱だけ置いて何も打たずに離れると、紙はノートに残らず、取り消す物も増えない", async ({ page }) => {
    await open(page, note());
    await pencil(page, line(200, 500, 340, 510));
    await expect.poll(async () => (await strokes(page)).length).toBe(1);
    const before = await saved(page);
    await toEnd(page);
    await pullUp(page);
    await pick(page, "テキスト・数式");
    await writeAt(page, 300, 950);
    await page.touchscreen.tap(300, 400);
    await rested(page);
    const after = await saved(page);
    expect(after.content).toEqual(before.content);
    expect(shapesOf(after)).toEqual(shapesOf(before));
    expect((await look(page)).pages).toBe(2);
    // The step before is the stroke.
    await button(page, "取り消す").click();
    await expect.poll(async () => (await strokes(page)).length).toBe(0);
    await toTop(page);
    expect((await look(page)).pages).toBe(1);
  });
});

test.describe("次の紙に書くと、ふつうのページになる", () => {
  test("線・図形・文字は、開き直しても足したページの同じ所にある", async ({ page }) => {
    await open(page, note());
    await toEnd(page);
    await pullUp(page, 700);
    await pencil(page, line(200, 640, 380, 660));
    await expect.poll(async () => (await strokes(page)).length).toBe(1);
    expect(await label(page)).toBe("2/2");
    await pick(page, "図形");
    await stylus(page, [[460, 620], [520, 660], [600, 700]]);
    await expect.poll(async () => shapesOf(await saved(page)).length).toBe(2);
    await page.waitForTimeout(600);
    await pick(page, "テキスト・数式");
    await writeAt(page, 240, 820, "次の紙の文字");
    await page.touchscreen.tap(700, 1000);
    await settled(page);
    const places = () => page.evaluate(surface => {
      const canvas = document.querySelector<HTMLElement>(surface + " .page-canvas")!, sheet = canvas.getBoundingClientRect(), scale = sheet.width / canvas.offsetWidth;
      return Object.fromEntries(Array.from(canvas.querySelectorAll<HTMLElement>("[data-overlay-shape-id]:not(.notebook-preview *)"), el => {
        const { x, y } = el.getBoundingClientRect();
        return [el.dataset.overlayShapeId!, [x - sheet.x, y - sheet.y].map(way => Math.round(way / scale))];
      }));
    }, surface);
    const doc = await saved(page), sheets = sheetsOf(doc), all = shapesOf(doc);
    expect(sheets.map(sheet => sheet.background)).toEqual(["lines", "lines"]);
    expect(all).toHaveLength(3);
    expect(all.find(shape => shape.props.ink).props.ink.pin).toMatchObject({ type: "sheet", sectionId: sheets[1].id });
    const before = await places();
    expect(Object.keys(before)).toHaveLength(3);
    for (const [, [, y]] of Object.entries(before)) expect(y).toBeGreaterThan(1123);
    await reopen(page);
    await toEnd(page);
    expect(await places()).toEqual(before);
    // It stays when it is left, as any other page.
    await toTop(page);
    expect((await look(page)).pages).toBe(2);
  });

  test("離してすぐ書いても、紙がまだ出てくる途中で書いても、最初の線から残る", async ({ page }) => {
    await open(page, note());
    await toEnd(page);
    // The pencil lands before the sheet is a page.
    await pull(page, [400, 1000], [0, -400]);
    await stylus(page, line(200, 900, 330, 910));
    await stylus(page, line(200, 940, 330, 950));
    await expect.poll(async () => (await strokes(page)).length).toBe(2);
    const [first, second] = sheetsOf(await saved(page));
    expect(second).toBeTruthy();
    for (const stroke of await strokes(page)) expect(stroke.props.ink.pin).toMatchObject({ type: "sheet", sectionId: second.id });
    expect(first.id).toBe("section_0");
    // While it glides, and while a finger still holds the paper.
    await page.waitForTimeout(600);
    await toEnd(page);
    const hand = await finger(page, [600, 1000]);
    await hand.pull(420);
    await stylus(page, line(200, 900, 330, 910));
    await hand.lift();
    await expect.poll(async () => (await strokes(page)).length).toBe(3);
    const sheets = sheetsOf(await saved(page)), third = (await strokes(page)).at(-1)!;
    expect(sheets).toHaveLength(3);
    expect(third.props.ink.pin).toMatchObject({ type: "sheet", sectionId: sheets[2].id });
    expect(await rested(page)).toMatchObject({ pages: 3, next: "none" });
  });

  test("書いた線を取り消すと白紙に戻って見えたままで、やり直すと同じ所に戻る", async ({ page }) => {
    await open(page, note());
    const before = JSON.parse(await file(page));
    await toEnd(page);
    await pullUp(page, 700);
    await pencil(page, line(200, 1000, 380, 1010));
    await expect.poll(async () => (await strokes(page)).length).toBe(1);
    const written = await saved(page), place = await rested(page);
    await button(page, "取り消す").click();
    await expect.poll(async () => (await strokes(page)).length).toBe(0);
    expect((await saved(page)).content).toEqual(before.content);
    expect(await rested(page)).toEqual(place);
    expect(await label(page)).toBe("1/1");
    await button(page, "やり直す").click();
    await expect.poll(async () => (await strokes(page)).length).toBe(1);
    expect((await saved(page)).content).toEqual(written.content);
    expect((await strokes(page))[0].props.ink.pin).toEqual(shapesOf(written)[0].props.ink.pin);
    expect(await label(page)).toBe("2/2");
  });

  test("白紙が見えているときに「…」からページを足すと、その紙がページになる。上のページからは今までどおり足せる", async ({ page }) => {
    await open(page, note());
    await toEnd(page);
    await pullUp(page, 800);
    const there = await rested(page);
    await addPage(page);
    await expect.poll(() => label(page)).toBe("2/2");
    expect(await rested(page)).toEqual(there);
    expect(sheetsOf(await saved(page)).map(sheet => sheet.background)).toEqual(["lines", "lines"]);
    await button(page, "取り消す").click();
    await expect.poll(() => label(page)).toBe("1/1");
    expect(await rested(page)).toEqual(there);
    await toTop(page);
    expect((await look(page)).pages).toBe(1);
    await addPage(page);
    await expect.poll(() => label(page)).toBe("2/2");
    expect(sheetsOf(await saved(page))).toHaveLength(2);
  });

  test("白紙の用紙を選ぶと、その紙だけが変わってページになる", async ({ page }) => {
    await open(page, note());
    await toEnd(page);
    await pullUp(page, 800);
    await button(page, "その他").click();
    await page.getByRole("radio", { name: "方眼" }).click();
    await button(page, "その他").click();
    await expect.poll(async () => sheetsOf(await saved(page)).map(sheet => sheet.background)).toEqual(["lines", "grid"]);
    expect(await label(page)).toBe("2/2");
  });

  test("消しゴムの「このページを消す」は、白紙を見ているときに前のページを消さない", async ({ page }) => {
    const doc = sample([{ type: "pageSection", id: "section_0" }, text("p_0", "")], [geo("box", "rectangle", [200, 300], [160, 90])], "2.1");
    await open(page, doc);
    await toEnd(page);
    await pullUp(page, 800);
    await pick(page, "消しゴム");
    await page.locator("[data-island=tool] [data-row=eraser] > [aria-haspopup=dialog]").click();
    const settings = page.locator(".notebook-pop[data-menu=eraser]");
    await expect(settings).toBeVisible();
    await expect(settings.getByRole("button", { name: /ページ.*消す/ })).toBeDisabled();
    await expect(settings).toContainText("2");
  });
});

test.describe("次の紙を出さない所", () => {
  test("ホワイトボードでは、終わりを過ぎても何も出ない", async ({ page }) => {
    await openInApp(page, everything({ board: true }));
    await pull(page, MIDDLE, [0, -500]);
    await settled(page);
    await expect(page.locator(".notebook-next")).toHaveCount(0);
  });

  test("問題の解答を隠している間は何も出ず、すべて表示に戻すと出る", async ({ page }, info) => {
    await library(page, info, [], undefined, [text("top", LONG), { type: "problem", id: "q", tags: [], lead: [], prompt: [text("ask", LONG)], hints: [], solution: [text("answer", LONG)] }]);
    await button(page, "その他").tap();
    await button(page, "問題と解答の表示").tap();
    await page.getByRole("switch", { name: "解答", exact: true }).tap();
    await page.keyboard.press("Escape");
    const chip = page.locator("[data-problem-display-chip]");
    await expect(chip).toBeVisible();
    const part = await toEnd(page);
    await pull(page, MIDDLE, [0, -500]);
    same(await rested(page), part);
    await expect(page.locator(".notebook-next")).toHaveCount(0);
    await chip.getByRole("button", { name: "すべて表示に戻す" }).tap();
    await expect(chip).toHaveCount(0);
    const { pages } = await toEnd(page);
    await pull(page, MIDDLE, [0, -500]);
    expect(await rested(page)).toMatchObject({ pages: pages + 1, next: "none" });
  });
});

test("紙が出てくる間と残った後で、もとのページの線・文字・図形は動かず、作り直されない", async ({ page }) => {
  const doc = everything();
  await openInApp(page, doc);
  await toEnd(page);
  await page.evaluate(surface => {
    const canvas = document.querySelector<HTMLElement>(surface + " .page-canvas")!;
    // The paper of a page which is far out of sight is taken away.
    const all = Array.from(canvas.querySelectorAll<HTMLElement>("[data-overlay-shape-id]:not(.notebook-preview *), [data-sigma-doc-id], .page-backdrop .a4-page-sheet"))
      .filter(el => !el.matches(".a4-page-sheet") || el.getBoundingClientRect().bottom > 0);
    const place = (el: Element) => { const sheet = canvas.getBoundingClientRect(), { x, y, width, height } = el.getBoundingClientRect(); return [x - sheet.x, y - sheet.y, width, height]; };
    const before = all.map(place), went: string[] = [];
    const watch = () => {
      for (const [i, el] of all.entries()) {
        const name = el.dataset.overlayShapeId ?? el.dataset.sigmaDocId ?? "紙";
        if (!el.isConnected) went.push(name + " は作り直された");
        else if (place(el).some((way, k) => Math.abs(way - before[i][k]) > .6)) went.push(name + " は動いた");
      }
      if (went.length < 20) requestAnimationFrame(watch);
    };
    Object.assign(window, { watched: () => ({ count: all.length, went: [...new Set(went)] }) });
    requestAnimationFrame(watch);
  }, surface);
  const hand = await finger(page);
  await hand.pull(150);
  await hand.pull(300);
  await hand.lift();
  expect((await rested(page)).pages).toBe(7);
  await page.waitForTimeout(300);
  const { count, went } = await page.evaluate(() => (window as unknown as { watched(): { count: number; went: string[] } }).watched());
  expect(count).toBeGreaterThan(10);
  expect(went).toEqual([]);
  expect(await savedInApp(page)).toBeUndefined();
});
