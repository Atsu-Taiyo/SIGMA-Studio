import { expect, test, type Page } from "@playwright/test";
import { make, type Kept } from "./material";
import { atRest, bodyOf, button, formula, glyph, line as across, LONG, open, openTransfer, pencil, reopen, sample, saved, strokes, text, writeAt } from "./notebook";

const note = () => sample([text("p_a", LONG), text("p_b", "")], [], "2.1");
const boxes = async (page: Page) => ((await saved(page)).pageLayout?.overlay?.overlaySnapshot?.shapes ?? [])
  .filter((s: { type: string }) => s.type === "text");
const words = (shape: { props: { blocks: { children?: { text?: string }[] }[] } }) =>
  shape.props.blocks.map(b => (b.children ?? []).map(c => c.text ?? "").join("")).join("\n");
const body = async (page: Page) => bodyOf(await saved(page)).map((b: { children?: { text?: string }[] }) => (b.children ?? []).map(c => c.text ?? "").join(""));

test("テキストの道具で紙の空いた所を押すと、そこに箱ができてすぐ打てる", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await writeAt(page, 200, 700, "memo");
  await expect.poll(async () => (await boxes(page)).map(words)).toEqual(["memo"]);
  expect(await body(page)).toEqual([LONG, ""]);
});

// The layer in which the box is written once went away when React drew between two timers of the same tap.
test("置いた箱は、間に画面が描き直されても、そのまま打てる", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  // As on a busy iPad: other work gets its turn between two timers which were set together.
  await page.evaluate(() => {
    const later = window.setTimeout.bind(window) as (run: TimerHandler, wait: number, ...rest: unknown[]) => number;
    let turn = 0;
    window.setTimeout = ((run: TimerHandler, wait?: number, ...rest: unknown[]) => later(run, wait || (turn += 40), ...rest)) as typeof window.setTimeout;
  });
  await page.touchscreen.tap(200, 700);
  await expect(page.locator(".page-canvas .overlay-shape-text [contenteditable=true]")).toBeFocused();
  await page.keyboard.type("memo");
  await expect.poll(async () => (await boxes(page)).map(words)).toEqual(["memo"]);
});

// Each letter left something to draw for later. With no turn for it in between, React gave up after some letters, and the whole screen went white.
test("画面が描き終わるより速く字が続いても、画面は消えず、字は全部残る", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await writeAt(page, 200, 700, "memo");
  await Promise.all(Array.from({ length: 60 }, () => page.keyboard.insertText("あ")));
  await expect.poll(async () => (await boxes(page)).map(words)).toEqual([`memo${"あ".repeat(60)}`]);
});

const shown = (page: Page, value: string) => page.locator(".editor-canvas .page-canvas [data-overlay-shape-id]").filter({ hasText: value }).first();

test("何も打たずに離れると箱は残らず、箱を押すとその文字を直せる", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await writeAt(page, 200, 700, "abc");
  await expect.poll(async () => (await boxes(page)).map(words)).toEqual(["abc"]);
  // A tap on free paper ends the writing and makes no second box.
  await page.touchscreen.tap(500, 950);
  await page.waitForTimeout(400);
  expect(await boxes(page)).toHaveLength(1);
  // The next tap there begins one, and leaving it empty takes it away.
  await page.touchscreen.tap(500, 950);
  await page.waitForTimeout(400);
  await expect.poll(async () => (await boxes(page)).length).toBe(2);
  await page.touchscreen.tap(300, 1050);
  await page.waitForTimeout(500);
  await expect.poll(async () => (await boxes(page)).length).toBe(1);
  // A tap in the box writes in it.
  const at = (await shown(page, "abc").boundingBox())!;
  await writeAt(page, at.x + at.width - 2, at.y + at.height / 2);
  await page.keyboard.press("End");
  await page.keyboard.type("d");
  await expect.poll(async () => words((await boxes(page))[0])).toBe("abcd");
  expect(await body(page)).toEqual([LONG, ""]);
});

test("何も打たずにペンへ持ち替えると箱は消え、続けて書いた線が見え、消した線は残らない", async ({ page }) => {
  const line = page.locator(".page-canvas .overlay-shape-line"), box = page.locator(".page-canvas :is(.overlay-shape-text, .overlay-selection-box)");
  await open(page, note());
  await pencil(page, across(300, 420, 600, 440));
  await expect(line).toHaveCount(1);
  await button(page, "テキスト・数式").click();
  await page.touchscreen.tap(300, 800);
  await expect(box).not.toHaveCount(0);
  await expect.poll(async () => (await boxes(page)).length).toBe(1);
  await button(page, "書く").click();
  await expect(box).toHaveCount(0);
  await pencil(page, across(300, 620, 600, 640));
  await expect(line).toHaveCount(2);
  await button(page, "消しゴム").click();
  await pencil(page, across(450, 380, 450, 480));
  await expect(line).toHaveCount(1);
  expect(await boxes(page)).toHaveLength(0);
  expect(await strokes(page)).toHaveLength(1);
});

test("本文の文字を押すと、今までどおり本文を直せる", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  const line = (await page.locator(".editor-canvas .page-canvas .ProseMirror p").first().boundingBox())!;
  await writeAt(page, line.x + 40, line.y + 8, "X");
  await expect.poll(async () => (await body(page))[0]).toContain("X");
  expect(await boxes(page)).toHaveLength(0);
});

// As long as a box has been written in, its layer takes the taps. In a note which was just opened, and once the body is written in, it does not.
test("本文の字に重なる箱は、箱の字を押すと箱が、その横に見えている本文の字を押すと本文が直せる。本文を直した後も同じ", async ({ page }) => {
  const over = make("text", "over", 100, 76, 300, 32) as unknown as Kept, last = "last line";
  await open(page, sample([text("p_a", LONG), ...["b", "c", "d", "e", "f"].map(id => text("p_" + id, "")), text("p_z", last)],
    [{ ...over, props: { ...over.props, blocks: [text("over_1", "箱")] } }], "2.1"));
  await button(page, "テキスト・数式").click();
  const place = async (value: string) => { const { x, y, width, height } = await glyph(page, value); return [x + width * .8, y + height / 2] as const; };
  const inBox = async (typed: string) => {
    await page.touchscreen.tap(...await place("箱"));
    // The caret of the body may be on the same line until then.
    await expect(page.locator(".page-canvas .overlay-shape-text [contenteditable=true]")).toBeFocused();
    await page.keyboard.type(typed);
  };
  const written = async () => [...(await boxes(page)).map(words), ...(await body(page)).filter(Boolean)];
  await inBox("1");
  await expect.poll(written).toEqual(["箱1", LONG, last]);
  await writeAt(page, ...await place(last), "2");
  // The box closes a moment after the caret has left it. Nobody taps again before that.
  await expect(page.locator("[data-overlay-editing=true]")).toHaveCount(0);
  await writeAt(page, ...await place(LONG.slice(8, 14)), "3");
  await inBox("4");
  await expect.poll(written).toEqual(["箱14", LONG.slice(0, 9) + "3" + LONG.slice(9), "l2ast line"]);
});

// A tap beside it in the header opens that. In a note which was just opened, and after the body was written in, the box once needed a second tap.
test("ページの上の端の、ヘッダーの所にある箱も、1回押すと直せる。開いてすぐも、本文を直した後も", async ({ page }) => {
  const over = make("text", "over", 300, 30, 200, 32) as unknown as Kept, last = "last line";
  await open(page, sample([text("p_a", LONG), ...["b", "c", "d", "e", "f"].map(id => text("p_" + id, "")), text("p_z", last)], [{ ...over, props: { ...over.props, blocks: [text("over_1", "箱")] } }], "2.1"));
  await page.locator(".editor-canvas").first().evaluate(surface => surface.scrollTo(0, 0));
  await button(page, "テキスト・数式").click();
  const inBox = async (typed: string) => {
    const { x, y, width, height } = await glyph(page, "箱");
    await page.touchscreen.tap(x + width * .8, y + height / 2);
    await expect(page.locator(".page-canvas .overlay-shape-text [contenteditable=true]")).toBeFocused();
    await page.keyboard.type(typed);
  };
  await inBox("1");
  const { x, y, width, height } = await glyph(page, last);
  await writeAt(page, x + width * .8, y + height / 2, "2");
  await inBox("3");
  await expect.poll(async () => [...(await boxes(page)).map(words), ...(await body(page)).filter(Boolean)]).toEqual(["箱13", LONG, "l2ast line"]);
});

test("打つと右へ伸び、紙の端の手前で折り返し、開き直しても同じ形で残る", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await writeAt(page, 420, 700, "ab");
  const narrow = (await atRest(page, () => boxes(page)))[0].props, rest = "cdefghijklmnopqrstuvwxyz abcdefghijklmnopqrstuvwxyz abcdefghijklmnopqrstuvwxyz";
  await page.keyboard.type(rest);
  await expect.poll(async () => (await boxes(page)).map(words)).toEqual(["ab" + rest]);
  const [wide] = await atRest(page, () => boxes(page));
  const { width: paper } = await page.evaluate(() => {
    const c = document.querySelector<HTMLElement>(".editor-canvas .page-canvas")!; return { width: parseFloat(getComputedStyle(c).width) };
  });
  expect(wide.props.w).toBeGreaterThan(narrow.w * 3);
  expect(wide.x + wide.props.w).toBeLessThanOrEqual(paper);
  expect(wide.x + wide.props.w).toBeGreaterThan(paper - 120);
  expect(wide.props.h).toBeGreaterThan(narrow.h * 1.8);
  const onPaper = () => shown(page, "abcdef").evaluate(el => {
    const r = el.getBoundingClientRect(), c = el.closest(".page-canvas")!.getBoundingClientRect();
    return { x: r.x - c.x, y: r.y - c.y, height: r.height };
  });
  const before = await onPaper();
  await page.touchscreen.tap(300, 1050);
  await page.waitForTimeout(400);
  await reopen(page);
  const [kept] = await boxes(page);
  expect(kept.props.w).toBeCloseTo(wide.props.w, 0);
  const after = await onPaper();
  expect(Math.abs(after.x - before.x) + Math.abs(after.y - before.y) + Math.abs(after.height - before.height)).toBeLessThan(3);
});

test("ペンの道具では、紙を押しても箱はできない", async ({ page }) => {
  await open(page, note());
  await page.touchscreen.tap(200, 700);
  await page.waitForTimeout(400);
  await page.keyboard.type("x");
  expect(await boxes(page)).toHaveLength(0);
  expect(await body(page)).toEqual([LONG, ""]);
});

test("数式のボタンで、打っている箱に数式を入れる", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await writeAt(page, 200, 700, "a ");
  await button(page, "数式").click();
  await expect(page.locator(".editor-canvas math-field")).toBeFocused();
  await formula(page, "x^2");
  await page.touchscreen.tap(300, 1050);
  await expect.poll(async () => JSON.stringify((await boxes(page))[0]?.props.blocks ?? [])).toContain('"tex":"x^2"');
  expect(await body(page)).toEqual([LONG, ""]);
});

test("貼った文章は、本文ではなく文字の箱になる", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData("text/plain", "貼った一行\n二行目");
    document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect.poll(async () => (await boxes(page)).map(words)).toEqual(["貼った一行\n二行目"]);
  expect(await body(page)).toEqual([LONG, ""]);
  // Pasted into the text of the body, it stays in the body.
  const line = (await page.locator(".editor-canvas .page-canvas .ProseMirror p").first().boundingBox())!;
  await page.touchscreen.tap(line.x + 40, line.y + 8);
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData("text/plain", "Y");
    document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect.poll(async () => (await body(page))[0]).toContain("Y");
  expect(await boxes(page)).toHaveLength(1);
});

test("ノートの検索は、箱の文字も見つけて印を付ける", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await writeAt(page, 200, 900, "hidden word");
  await page.touchscreen.tap(300, 1100);
  await page.waitForTimeout(400);
  await button(page, "検索").click();
  await page.getByRole("searchbox").fill("hidden");
  await page.getByRole("searchbox").press("Enter");
  const mark = page.locator(".page-canvas > .notebook-found[data-now]");
  await expect(mark).toHaveCount(1);
  // The paper scrolls there smoothly.
  await expect.poll(async () => {
    const word = (await shown(page, "hidden word").boundingBox())!, box = (await mark.boundingBox())!;
    return Math.max(Math.abs(box.y + box.height / 2 - (word.y + word.height / 2)), Math.abs(box.x - word.x));
  }).toBeLessThan(6);
});

test("テキストの道具の間、本文は押した所の文字のほかは書き込めない（Scribble も箱にだけ入る）", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  const modify = () => page.locator(".page-flow .ProseMirror").first().evaluate(el => getComputedStyle(el).getPropertyValue("-webkit-user-modify"));
  await expect.poll(modify).toBe("read-only");
  const line = (await page.locator(".editor-canvas .page-canvas .ProseMirror p").first().boundingBox())!;
  await page.touchscreen.tap(line.x + 40, line.y + 8);
  await expect(page.locator(".page-flow .ProseMirror").first()).toBeFocused();
  await expect.poll(modify).not.toBe("read-only");
  await page.touchscreen.tap(300, 1050);
  await expect.poll(modify).toBe("read-only");
});

test("箱は、テキストの道具のまま動かせる", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await writeAt(page, 200, 700, "move me");
  await page.touchscreen.tap(300, 1050);
  await page.waitForTimeout(400);
  const [before] = await boxes(page);
  const at = (await shown(page, "move me").boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await page.mouse.move(at.x + at.width / 2 + 80, at.y + at.height / 2 + 60, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await boxes(page))[0].x - before.x).toBeGreaterThan(40);
  expect(await boxes(page)).toHaveLength(1);
});

test("PDFに出力する紙面でも、箱は同じ所に同じ幅と折り返しで描かれる", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await writeAt(page, 420, 700, "abcdefghijklmnopqrstuvwxyz abcdefghijklmnopqrstuvwxyz abcdefghijklmnopqrstuvwxyz");
  await page.touchscreen.tap(300, 1050);
  await page.waitForTimeout(500);
  const [box] = await atRest(page, () => boxes(page));
  const place = (root: string) => page.evaluate(([root, id]) => {
    const el = document.querySelector<HTMLElement>(`${root} [data-overlay-shape-id="${id}"]`)!;
    const paper = el.closest<HTMLElement>(".page-canvas")!, p = paper.getBoundingClientRect(), r = el.getBoundingClientRect();
    const scale = p.width / paper.offsetWidth;
    const lines = new Set(Array.from(el.querySelectorAll("p")).flatMap(q => {
      const range = document.createRange(); range.selectNodeContents(q);
      return Array.from(range.getClientRects(), c => Math.round(c.top / scale));
    })).size;
    return { x: Math.round((r.x - p.x) / scale), y: Math.round((r.y - p.y) / scale), w: Math.round(r.width / scale), lines };
  }, [root, box.id] as const);
  const shown = await place(".editor-canvas");
  expect(shown.lines).toBeGreaterThan(1);
  await openTransfer(page, "出力する");
  await expect(page.locator(`.paged-surface-page-slot .page-canvas [data-overlay-shape-id="${box.id}"]`).first()).toBeAttached();
  const printed = await atRest(page, () => place(".paged-surface-page-slot"));
  expect(Math.abs(printed.x - shown.x) + Math.abs(printed.y - shown.y) + Math.abs(printed.w - shown.w)).toBeLessThanOrEqual(2);
  expect(printed.lines).toBe(shown.lines);
});
