import { expect, test, type Page } from "@playwright/test";
import { button, line, LONG, open, pencil, ready, sample, saved, shape, text } from "./notebook";

/**
 * A note shows each figure where it was left, however late its letters or its pages are ready while it opens, and keeps
 * it there when something is changed. What hangs on no text is tied to the line beside it as the note opens: a line which
 * was measured too early is another one afterwards, and takes the figure along to the next page.
 */
const SHEET = 1158.52, PINNED = { type: "page" };
const section = (id: string) => ({ type: "pageSection", id });
/** Lines with a formula: with the letters it is drawn in at first, one line is counted as two. */
const lines = (name: string) => Array.from({ length: 8 }, (_, i) => ({ type: "paragraph", id: `${name}_${i}`, children: [
  { type: "text", text: `${i + 1}行目。次の定積分を計算すると、` },
  { type: "mathInline", id: `${name}_${i}_m`, display: "inline", tex: String.raw`\int_0^1 x^2\,dx=\frac{1}{3}` },
  { type: "text", text: "である。" },
] }));
const box = (id: string, x: number, y: number, anchor?: object) => ({ id, type: "geo", x, y, ...(anchor && { anchor }),
  props: { geo: "rectangle", w: 90, h: 60, fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "m" } });
const words = (x: number, y: number, anchor: object) => ({ id: "words", type: "text", x, y, rotation: 0, anchor,
  props: { w: 120, h: 40, blocks: [text("words_p", "memo")], color: "#1f2937", size: "m" } });

const NOTES = {
  "紙に固定した図形のあるノート": [
    [section("s1"), ...lines("a"), section("s2"), ...lines("b")],
    [box("one", 420, 480, PINNED), words(420, 640, PINNED), box("two", 420, SHEET + 480, PINNED)],
  ],
  "段落の無いページのあるノート": [
    [section("s1"), ...lines("a"), section("s2"), section("s3"), ...lines("c")],
    [words(420, 480, PINNED), box("one", 560, 480), box("bare", 420, SHEET + 300), box("bare-pinned", 560, SHEET + 480, PINNED), box("three", 420, 2 * SHEET + 480)],
  ],
  // The box on the added page hangs on the last line of the page before.
  "1.0 (13) で作ったノート": [
    [section("s1"), text("a", LONG), section("s2"), section("s3"), ...lines("c")],
    [words(300, SHEET + 330, { type: "block", blockId: "a", dy: SHEET + 330 - 70.031, line: { index: 1, dy: SHEET + 330 - 101.574 } }), box("one", 420, 480), box("bare", 420, SHEET + 420), box("three", 420, 2 * SHEET + 480)],
  ],
} satisfies Record<string, [object[], { id: string; x: number; y: number }[]]>;

/** The letters come late, and the page hears of them later still, as when it has much to do. */
async function lateLetters(page: Page) {
  await page.route(/\.(woff2?|ttf|otf)(\?|$)/, async route => { await new Promise(done => setTimeout(done, 900)); await route.continue(); });
  await page.addInitScript(() => {
    const { addEventListener } = FontFaceSet.prototype, ready = Object.getOwnPropertyDescriptor(FontFaceSet.prototype, "ready")!.get!;
    const heard = new WeakMap<object, Promise<unknown>>(), later = (tell: () => void) => window.setTimeout(tell, 450);
    FontFaceSet.prototype.addEventListener = function (this: FontFaceSet, type: string, listener: (event: Event) => void, options?: boolean) {
      addEventListener.call(this, type, type === "loadingdone" ? event => later(() => listener(event)) : listener, options);
    } as typeof addEventListener;
    Object.defineProperty(FontFaceSet.prototype, "ready", { configurable: true, get(this: FontFaceSet) {
      const own = ready.call(this) as Promise<unknown>;
      if (!heard.has(own)) heard.set(own, own.then(set => new Promise(done => later(() => done(set)))));
      return heard.get(own);
    } });
  });
}
/** What waits for the next frame waits long for it. */
const lateFrames = (page: Page) => page.addInitScript(() => {
  const request = window.requestAnimationFrame.bind(window), cancel = window.cancelAnimationFrame.bind(window), timers = new Map<number, number>();
  window.requestAnimationFrame = run => {
    const id = request(() => timers.set(id, window.setTimeout(() => { timers.delete(id); run(performance.now()); }, 400)));
    return id;
  };
  window.cancelAnimationFrame = id => { cancel(id); window.clearTimeout(timers.get(id)); };
});

/** Where the figures lie on the paper, in px of the note. */
const places = (page: Page, ids: string[]) => page.evaluate(ids => {
  const paper = document.querySelector<HTMLElement>(".editor-canvas .page-canvas")!, { x, y, width } = paper.getBoundingClientRect(), scale = parseFloat(getComputedStyle(paper).width) / width;
  return Object.fromEntries(ids.map(id => {
    const at = paper.querySelector(`[data-overlay-shape-id="${id}"]`)!.getBoundingClientRect();
    return [id, [(at.x - x) * scale, (at.y - y) * scale]];
  }));
}, ids);

for (const [slowly, late] of [["字体が遅れて載る", lateLetters], ["描き直しが遅い", lateFrames]] as const) for (const [name, [content, shapes]] of Object.entries(NOTES)) {
  test(`${name}は、${slowly}ときに何度開いても図形が動かず、その後に線を書き、箱に文字を打っても元の場所に残る`, async ({ page, context }) => {
    test.setTimeout(150_000);
    /** Everything is where it was left, and nothing goes away from there once the page is at rest. */
    const stays = async (seen: Page) => {
      await seen.waitForFunction(() => document.fonts.status === "loaded");
      await seen.waitForTimeout(2200);
      expect(await places(seen, shapes.map(({ id }) => id))).toEqual(Object.fromEntries(shapes.map(({ id, x, y }) => [id, [expect.closeTo(x, 0), expect.closeTo(y, 0)]])));
    };
    await late(page);
    await open(page, sample(content, shapes, "2.1"));
    const file = await saved(page);
    await stays(page);
    for (let time = 0; time < 2; time++) { await page.reload(); await ready(page); await stays(page); }
    // Opening it alone never writes to its file.
    expect(await saved(page)).toEqual(file);

    await pencil(page, line(200, 700, 320, 720));
    await expect.poll(async () => (await saved(page)).ink.chunks[0]?.strokes.length).toBe(1);
    await page.locator('.editor-canvas [data-overlay-shape-id="words"]').first().scrollIntoViewIfNeeded();
    await button(page, "テキスト・数式").click();
    const at = await shape(page, "words");
    await page.touchscreen.tap(at.x + 20, at.y + at.height / 2);
    await page.waitForTimeout(500);
    await page.keyboard.press("End");
    await page.keyboard.type("x");
    await expect.poll(async () => JSON.stringify(await saved(page))).toContain("memox");
    await stays(page);

    await page.reload(); await ready(page); await stays(page);
    // The same note where nothing is late.
    const usual = await context.newPage();
    await usual.goto("/"); await ready(usual); await stays(usual);
  });
}
