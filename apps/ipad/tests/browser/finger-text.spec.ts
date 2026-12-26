import { expect, test, type Page } from "@playwright/test";
import { bodyOf, button, formula, glyph, line, LONG, open, pencil, pick, ready, sample, saved, settled, strokes, stylus, text } from "./notebook";
import { palm, stopPaper } from "./fingers";
import { openInApp } from "./fixtures";
import { island, select } from "./writing-aids";

/**
 * One tap of a finger on the text of the body edits it there, whatever tool is in hand. The tool in hand waits, and
 * comes back when the editing ends. Moving the page, a palm and free paper never begin it.
 */
const note = (content: object[] = [text("p_a", LONG), text("p_b", LONG)]) => sample(content, [], "2.1");
const bar = (page: Page) => page.locator(".notebook-primary-tools [aria-pressed=true]").getAttribute("aria-label");
const body = async (page: Page) => bodyOf(await saved(page)).map((b: { children?: { text?: string }[] }) => (b.children ?? []).map(c => c.text ?? "").join(""));
/** The caret is in the text of the body, with the focus. */
const writing = (page: Page) => page.evaluate(() => {
  const active = document.activeElement, selection = getSelection();
  return !!active?.closest(".page-canvas .ProseMirror") && !!selection?.rangeCount && active.contains(selection.getRangeAt(0).startContainer);
});
/** A tap between the first two letters of `value`. */
async function tapText(page: Page, value: string) {
  const at = await glyph(page, value);
  await page.touchscreen.tap(at.x + at.width - 1, at.y + at.height / 2);
}
/** Pointer events of a finger, as WebKit sends them. The browser takes the finger over to scroll with `pointercancel`. */
async function finger(page: Page, points: [number, number][], last: "pointerup" | "pointercancel" = "pointerup") {
  await page.evaluate(async ([list, end]) => {
    const target = document.elementFromPoint(...list[0])!;
    const send = (name: string, [clientX, clientY]: [number, number]) => target.dispatchEvent(new PointerEvent(name,
      { pointerId: 11, pointerType: "touch", clientX, clientY, bubbles: true, cancelable: true, composed: true, isPrimary: true, button: 0, buttons: 1 }));
    send("pointerdown", list[0]);
    for (const p of list.slice(1)) { send("pointermove", p); await new Promise(r => setTimeout(r, 8)); }
    send(end, list[list.length - 1]);
  }, [points, last] as const);
}

test("長い教材の末尾まで移動して、最初のタップで問題文を直せる", async ({ page }) => {
  const content = Array.from({ length: 80 }, (_, i) => ({
    type: "problem", id: "q" + i, tags: [], lead: [text("lead" + i, "次の問いに答えよ。")],
    prompt: [text("ask" + i, "問題文" + i), text("more" + i, LONG)],
    hints: [text("hint" + i, "条件を整理する。")], solution: [text("answer" + i, LONG)],
  }));
  await open(page, sample(content));
  const last = page.locator('.page-flow [data-sigma-doc-id="ask79"]');
  await last.evaluate(el => el.scrollIntoView({ block: "center" }));
  await expect(last).toBeInViewport();
  await settled(page);
  await tapText(page, "問題文79");
  await expect.poll(() => writing(page)).toBe(true);
  await page.keyboard.type("Z");
  await expect.poll(async () => bodyOf(await saved(page)).at(-1).prompt[0].children[0].text).toBe("問Z題文79");
  await page.reload();
  await ready(page);
  await expect(last).toHaveText("問Z題文79");
});

for (const tool of ["ボールペン", "蛍光ペン", "消しゴム", "なげなわ", "図形"]) {
  test(`${tool}のまま指で本文の文字を1回押すと、そこにカーソルが入って直せ、終えると${tool}に戻る`, async ({ page }) => {
    await open(page, note());
    await pick(page, tool);
    const before = await bar(page);
    await tapText(page, "単調性");
    await expect.poll(() => writing(page)).toBe(true);
    await page.keyboard.type("X");
    // Free paper ends it, and nothing is added there.
    await page.touchscreen.tap(400, 1000);
    await expect.poll(() => writing(page)).toBe(false);
    await expect.poll(() => bar(page)).toBe(before);
    if (tool === "蛍光ペン") await expect(button(page, "蛍光ペン")).toHaveAttribute("aria-pressed", "true");
    await expect.poll(async () => (await body(page))[0]).toBe(LONG.replace("単調性", "単X調性"));
    expect((await body(page)).length).toBe(2);
    expect(await strokes(page)).toHaveLength(0);
  });
}

test("直した後、すぐにペンで書ける。ペンで紙に触れるだけで編集が終わり、最初の線から残る", async ({ page }) => {
  await open(page, note());
  await tapText(page, "単調性");
  await expect.poll(() => writing(page)).toBe(true);
  await page.keyboard.type("X");
  // Also over the text which is being edited: the pencil writes.
  const at = await glyph(page, "有界性");
  await stylus(page, line(at.x, at.y + 4, at.x + 150, at.y + 24));
  await expect.poll(async () => (await strokes(page)).length).toBe(1);
  expect(await writing(page)).toBe(false);
  await expect.poll(() => bar(page)).toBe("書く");
  await expect.poll(async () => (await body(page))[0]).toBe(LONG.replace("単調性", "単X調性"));
  const [ink] = await strokes(page);
  expect(ink.props.points.length).toBeGreaterThan(6);
});

test("キーボードを閉じると、前の道具に戻る", async ({ page }) => {
  await open(page, note());
  await pick(page, "消しゴム");
  await tapText(page, "単調性");
  await expect.poll(() => writing(page)).toBe(true);
  // The key which hides the keyboard takes the focus away.
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await expect.poll(() => bar(page)).toBe("消しゴム");
});

test("直している間は文字の島がそばに出て、書式を変えても編集が続く。「テキスト」を押すとその道具のままになる", async ({ page }) => {
  await open(page, note());
  await tapText(page, "単調性");
  await expect.poll(() => writing(page)).toBe(true);
  await island(page).getByRole("button", { name: "選択範囲を太字に" }).click();
  await page.keyboard.type("X");
  expect(await writing(page)).toBe(true);
  await expect.poll(async () => JSON.stringify(bodyOf(await saved(page))[0])).toContain("bold");
  await button(page, "テキスト・数式").click();
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.waitForTimeout(200);
  await expect.poll(() => bar(page)).toBe("テキスト・数式");
});

test("編集している間に別の文字を押すとカーソルが移り、空いた所を押しても箱も本文も増えない", async ({ page }) => {
  await open(page, note());
  await tapText(page, "単調性");
  await expect.poll(() => writing(page)).toBe(true);
  await tapText(page, "有界性");
  await page.keyboard.type("Y");
  expect(await writing(page)).toBe(true);
  for (const [x, y] of [[300, 700], [300, 900]]) await page.touchscreen.tap(x, y);
  await page.waitForTimeout(400);
  expect(await writing(page)).toBe(false);
  await expect.poll(() => body(page)).toEqual([LONG.replace("有界性", "有Y界性"), LONG]);
  expect(await strokes(page)).toHaveLength(0);
});

test("本文の数式を押すと、その数式を直せる", async ({ page }) => {
  await open(page, note([{ type: "paragraph", id: "p_a", children: [{ type: "text", text: "解は " },
    { type: "mathInline", id: "m_a", display: "inline", tex: "x=2" }, { type: "text", text: " である。" }] }]));
  // The first tap opens it, with the text tool as with a pen.
  for (const [tool, keys, tex] of [["書く", "+1", "x=2+1"], ["テキスト・数式", "+3", "x=2+1+3"]]) {
    await pick(page, tool);
    await page.locator(".editor-canvas .inline-math-node").first().tap();
    await expect(page.locator(".editor-canvas math-field")).toBeFocused();
    await formula(page, keys, tex);
    await page.touchscreen.tap(400, 900);
    await expect.poll(async () => JSON.stringify(bodyOf(await saved(page))[0])).toContain(tex);
    await expect.poll(() => bar(page)).toBe(tool);
  }
});

/** Were a button wholly transparent until it comes under the finger, the iPad would send no click with the first tap there. No WebKit on a Mac does that. */
const seeThrough = (page: Page, buttons: string) => page.locator(`.page-canvas ${buttons}`).evaluateAll(all => all.map(el => Number(getComputedStyle(el).opacity)));

for (const tool of ["ボールペン", "テキスト・数式"]) {
  test(`${tool}で、枠の題とコードも押した所を直せて、選ぶとほかの本文と同じカードが出る`, async ({ page }) => {
    const box = (id: string, styleId: string, own: object) => ({ type: "boxBlock", id, styleId, title: [], ...own, blocks: [text(id + "_a", "枠の中の文です。")] });
    const words = (value: string) => [{ type: "text", text: value }];
    await open(page, note([box("b_a", "splitbox", { title: words("二つの欄"), subtitle: words("例題") }), box("b_b", "itembox", {}), { type: "codeBlock", id: "c_a", children: words("x = 1") }]));
    await pick(page, tool);
    for (const opacity of await seeThrough(page, ".sigma-doc-block-action-button")) expect(opacity).toBeGreaterThan(0);
    for (const [value, key] of [["二つの欄", "A"], ["例題", "B"], ["x = 1", "C"]]) {
      await tapText(page, value);
      await expect.poll(() => writing(page), value).toBe(true);
      await page.keyboard.type(key);
      await select(page, 2);
      await expect(island(page).getByRole("button", { name: "SIGMA AI に質問" }), value).toBeVisible();
      // The key which hides the keyboard ends it, and the card no longer lies over the next one.
      await page.evaluate(() => (document.activeElement as HTMLElement).blur());
      await expect(island(page)).toHaveCount(0);
    }
    // A title which is empty is drawn as a field which asks for one.
    await page.locator(".page-canvas .sigma-doc-box-title").nth(2).tap();
    await page.keyboard.type("D");
    await expect.poll(async () => {
      const [two, one, code] = bodyOf(await saved(page));
      return [two.title, two.subtitle, one.title, code.children].map((all: { text?: string }[]) => all.map(part => part.text ?? "").join(""));
    }).toEqual(["二Aつの欄", "例B題", "D", "xC = 1"]);
    expect(await strokes(page)).toHaveLength(0);
  });

  test(`${tool}で、まだ見えていない「…」の所の字を押しても、その字を直すだけで、問題のメニューは開かない`, async ({ page }) => {
    await open(page, note([{ type: "problem", id: "q", tags: [], lead: [], prompt: [text("q_a", LONG)], hints: [], solution: [] }]));
    await pick(page, tool);
    const dots = page.locator("[data-problem-area=prompt] > .problem-action-button"), menu = page.getByRole("menu", { name: "問題操作" });
    // The last letter of the first line is under it.
    const end = await glyph(page, "求め"), own = (await dots.boundingBox())!, tap = () => page.touchscreen.tap(end.x + end.width - 3, end.y + end.height / 2);
    expect(own.x).toBeLessThan(end.x + end.width - 3);
    expect(own.y + own.height).toBeGreaterThan(end.y + end.height / 2);
    for (const opacity of await seeThrough(page, ".problem-action-button")) expect(opacity).toBeGreaterThan(0);
    await tap();
    await expect.poll(() => writing(page)).toBe(true);
    await expect(dots).toHaveCSS("pointer-events", "auto");
    await expect(menu).toHaveCount(0);
    // Now it is seen, and means its menu.
    await tap();
    await expect(menu).toBeVisible();
    expect(await strokes(page)).toHaveLength(0);
  });
}

test("文字の無い所と、行の右の空きを押しても、編集に入らず本文も増えない", async ({ page }) => {
  await open(page, note([text("p_a", "短い行"), text("p_b", "")]));
  const row = (await page.locator('.editor-canvas [data-sigma-doc-id="p_a"]').boundingBox())!;
  for (const [x, y] of [[row.x + row.width - 30, row.y + row.height / 2], [400, 700], [row.x + 30, row.y + row.height + 40]] as const) {
    await page.touchscreen.tap(x, y);
    await page.waitForTimeout(450);
    expect(await writing(page)).toBe(false);
    await expect.poll(() => bar(page)).toBe("書く");
  }
  expect(await body(page)).toEqual(["短い行", ""]);
  expect(await strokes(page)).toHaveLength(0);
});

test("指を動かしたときと、動いている紙を止めたときは、編集に入らない", async ({ page }) => {
  await open(page, note(Array.from({ length: 60 }, (_, i) => text("p_" + i, LONG))));
  const at = await glyph(page, "単調性");
  await finger(page, line(at.x + 4, at.y + 8, at.x + 10, at.y - 160), "pointercancel");
  await page.waitForTimeout(150);
  expect(await writing(page)).toBe(false);
  await stopPaper(page, [400, 600], 2);
  await page.waitForTimeout(150);
  expect(await writing(page)).toBe(false);
  // Once it is still, the same place is edited. It went under the islands, and is brought back from there first.
  await page.waitForTimeout(800);
  await page.evaluate(() => { document.querySelector(".editor-canvas")!.scrollTop = 0; });
  await page.waitForTimeout(400);
  await tapText(page, "単調性");
  await expect.poll(() => writing(page)).toBe(true);
});

test("ペンで書いている間と直後に手のひらが触れても、長く置いた指でも、編集に入らない", async ({ page }) => {
  await open(page, note());
  const at = await glyph(page, "有界性");
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-writing", { detail: true })));
  await page.touchscreen.tap(at.x + 4, at.y + 8);
  await palm(page, [at.x + 4, at.y + 8]);
  await page.waitForTimeout(150);
  expect(await writing(page)).toBe(false);
  await page.waitForTimeout(600);
  // A hand which rests: it lifts after a while, and the browser makes a click of it all the same.
  await page.evaluate(async ([x, y]) => {
    const target = document.elementFromPoint(x, y)!;
    const options = { pointerId: 11, pointerType: "touch", clientX: x, clientY: y, bubbles: true, cancelable: true, composed: true, isPrimary: true, button: 0 };
    target.dispatchEvent(new PointerEvent("pointerdown", { ...options, buttons: 1 }));
    await new Promise(r => setTimeout(r, 900));
    target.dispatchEvent(new PointerEvent("pointerup", options));
    target.dispatchEvent(new MouseEvent("click", { clientX: x, clientY: y, bubbles: true, cancelable: true, composed: true }));
  }, [at.x + 4, at.y + 8] as const);
  await page.waitForTimeout(150);
  expect(await writing(page)).toBe(false);
});

test("「指で書く」を入れているときは、文字の上でも指で書く", async ({ page }) => {
  await open(page, note());
  await button(page, "その他").click();
  await page.getByRole("switch", { name: "指で書く" }).click();
  await button(page, "その他").click();
  const at = await glyph(page, "単調性");
  await finger(page, line(at.x, at.y + 4, at.x + 90, at.y + 20));
  await tapText(page, "有界性");
  await page.waitForTimeout(200);
  expect(await writing(page)).toBe(false);
  expect((await strokes(page)).length).toBeGreaterThan(0);
  expect(await body(page)).toEqual([LONG, LONG]);
});

test("ペンで文字を軽く押しても編集に入らず、点が書かれる", async ({ page }) => {
  await open(page, note());
  const at = await glyph(page, "単調性");
  await pencil(page, [[at.x + 4, at.y + 8]]);
  await expect.poll(async () => (await strokes(page)).length).toBe(1);
  expect(await writing(page)).toBe(false);
  await expect.poll(() => bar(page)).toBe("書く");
});

test("指で本文を直している間も、アプリはペンシルの文字入力を使わせない", async ({ page }) => {
  await openInApp(page, note());
  const last = () => page.evaluate(() => window.tablet.sent.filter(m => m.action === "tool" && m.rect).at(-1));
  await tapText(page, "単調性");
  await expect.poll(() => writing(page)).toBe(true);
  await page.waitForTimeout(100);
  expect(await last()).toMatchObject({ scribble: false });
  await button(page, "テキスト・数式").click();
  await expect.poll(last).toMatchObject({ scribble: true });
});

test("キーボードが出ると、カーソルのある行がキーボードの上に見える", async ({ page }) => {
  await open(page, note(Array.from({ length: 40 }, (_, i) => text("p_" + i, i === 14 ? "ここを直す行" : LONG))));
  const view = page.viewportSize()!;
  await page.evaluate(() => {
    const row = document.querySelector('.editor-canvas [data-sigma-doc-id="p_14"]')!;
    document.querySelector(".editor-canvas")!.scrollTop += row.getBoundingClientRect().bottom - innerHeight + 60;
  });
  await page.waitForTimeout(500);
  await tapText(page, "ここを直す行");
  await expect.poll(() => writing(page)).toBe(true);
  // The keyboard takes the lower part of the screen; the browser of the tests has none.
  await page.evaluate(height => {
    Object.defineProperty(window.visualViewport!, "height", { configurable: true, get: () => height });
    window.visualViewport!.dispatchEvent(new Event("resize"));
  }, view.height - 400);
  await expect.poll(async () => { const at = await glyph(page, "ここを直す行"); return at.y + at.height; }).toBeLessThan(view.height - 400);
});
