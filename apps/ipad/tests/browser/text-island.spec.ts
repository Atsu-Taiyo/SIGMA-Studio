import { expect, test, type Locator, type Page } from "@playwright/test";
import "../../../desktop/tests/electron/node-mathlive";
import { pull, touch } from "./fingers";
import { action, make, type Kept } from "./material";
import { bodyOf, button, glyph, LONG, named, open, pick, sample, saved, settled, shape, shapesOf, text, writeAt } from "./notebook";
import { openEditor } from "./pc-page/open";
import { convert, end, expectKeyboard, island, keyboard, select, selected, watchKeyboard } from "./writing-aids";

/**
 * The island beside the text which is written (`TextIsland`): what it changes, where it lies, and how it goes together with the
 * rest. Tried here is what needs WebKit: the focus and the selection, a conversion, and the places on the screen. The rules
 * themselves have unit tests in `apps/desktop/src/components`: for the place `bar-place.test.ts`, for the ways a conversion ends and
 * for what lets go `use-text-boxes.test.tsx`, for a figure which stays with its layer `back-to-body.test.tsx`, and for the last
 * look `remembered-typing-style.test.ts`.
 */
const box = (id: string, [x, y, w]: readonly [number, number, number], value = "数列") => {
  const made = make("text", id, x, y, w, 32) as unknown as Kept;
  return { ...made, props: { ...made.props, w, blocks: [text(id + "-1", value)] } };
};
const boxAt = (page: Page, id: string) => page.locator(`.page-canvas [data-overlay-shape-id="${id}"]`).first();
const lineAt = (page: Page, id: string) => page.locator(`.page-canvas .page-flow [data-sigma-doc-id="${id}"]`).first();
/** Right behind the last letter of what is written there. */
const behind = (at: Locator) => at.evaluate((el): [number, number] => {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), range = document.createRange();
  let last = walk.nextNode()!;
  for (let next = walk.nextNode(); next; next = walk.nextNode()) if (next.textContent) last = next;
  range.setStart(last, last.textContent!.length - 1);
  range.setEnd(last, last.textContent!.length);
  const { right, top, bottom } = range.getBoundingClientRect();
  return [right + 1, (top + bottom) / 2];
});
/** The runs of a box as they are kept. */
const runs = (box: Kept) => (box.props.blocks as { children: Record<string, unknown>[] }[]).flatMap(block => block.children);
const press = (page: Page, name: string | RegExp) => island(page).getByRole("button", { name, exact: true }).tap();
const begin = async (page: Page, doc: object) => { await open(page, doc); await button(page, "テキスト・数式").tap(); };

/**
 * While someone types, with letters selected, with none, and in the middle of a conversion, in the body and in a box: the
 * keyboard stays, no letter is lost, the letters stay selected, and what the note keeps is what the editor of the material keeps
 * when the same is done there with its toolbar.
 */
test.describe("島で書式を変える", () => {
  // The editor of the material is opened once for all of them.
  test.describe.configure({ mode: "default" });
  const WHERE = ["本文", "箱"] as const, WHEN = ["打っている途中", "文字を選んだとき", "何も選んでいないとき", "変換の途中"] as const;
  type Where = typeof WHERE[number]; type When = typeof WHEN[number];
  const idOf = (where: Where, when: When) => `${where === "箱" ? "box" : "body"}-${WHEN.indexOf(when)}`;
  const at = (page: Page, where: Where, when: When) => (where === "箱" ? boxAt : lineAt)(page, idOf(where, when));
  /** One paragraph and one box for each of the cases, all with the same text. */
  const TEXT = "数列の極限abc";
  const note = () => sample(WHEN.map(when => text(idOf("本文", when), TEXT)), WHEN.map((when, i) => box(idOf("箱", when), [120 + (i % 2) * 300, 420 + Math.floor(i / 2) * 160, 220], TEXT)), "2.1");

  /** What changes the text, each by its own way: a button, a step, a value of a list, a color, the side of the lines, and a font. */
  const CHANGES = ["太字", "大きく", "24pt", "青", "中央揃え", "Noto Serif JP"] as const, FONT = CHANGES[5];
  type Change = typeof CHANGES[number];
  /** The press which changes the text, and the one before it which opens what it is in. */
  type Tools = (page: Page, change: Change) => { open?(): Promise<unknown>; press(): Promise<unknown> };
  const inNote: Tools = (page, change) => {
    const pressed = (name: string | RegExp) => () => press(page, name);
    const choose = () => page.getByRole("menuitemradio", { name: change === "24pt" ? "24" : change, exact: true }).first().tap();
    switch (change) {
      case "太字": return { press: pressed(/太字/) };
      case "大きく": return { press: pressed("フォントサイズを大きく") };
      case "24pt": return { open: pressed("フォントサイズ"), press: choose };
      case "青": return { open: pressed("文字色"), press: () => page.locator(".color-popover").getByRole("option", { name: "#3b6ef7" }).first().tap() };
      case "中央揃え": return { open: pressed(/^文字揃え: /), press: choose };
      case FONT: return { open: pressed(/^フォント: /), press: choose };
    }
  };
  const inEditor: Tools = (page, change) => {
    const pressed = (name: string | RegExp) => () => page.getByRole("button", { name, exact: true }).first().click();
    const choose = () => page.getByRole("menuitemradio", { name: change, exact: true }).first().click();
    const size = page.getByRole("textbox", { name: "フォントサイズ", exact: true }), larger = pressed("フォントサイズを大きく");
    switch (change) {
      case "太字": return { press: pressed("太字") };
      case "大きく": return { press: larger };
      // What is written in its field is taken in the body only where something is selected. Its buttons work at the caret as well.
      case "24pt": return { press: async () => { for (let now = await size.inputValue(); now !== "24"; now = await size.inputValue()) { await larger(); await expect(size).not.toHaveValue(now); } } };
      case "青": return { open: pressed("文字色"), press: () => page.locator(".color-popover").getByRole("option", { name: "#3b6ef7" }).first().click() };
      case "中央揃え": return { open: pressed(/^文字揃え: /), press: choose };
      case FONT: return { open: pressed(/^フォント: /), press: choose };
    }
  };
  const back = (page: Page, before: string, what: Change) => expect.poll(() => selected(page), what).toBe(before);
  async function change(page: Page, tools: Tools, what: Change, before = "") {
    const { open, press } = tools(page, what);
    await open?.();
    await press();
    // The text has the caret, and what was selected is so still.
    await back(page, before, what);
  }

  /** The hand which writes: `next` changes the format, and types with it. `converted` does so while letters before that are not confirmed. */
  interface Hand { tools: Tools; next(what: Change, typed: string): Promise<void>; converted(what: Change, typed: string): Promise<void> }
  /** The same steps in the note and in the editor of the material. */
  async function write(page: Page, when: When, { tools, next, converted }: Hand) {
    if (when === "変換の途中") { for (const [i, what] of CHANGES.entries()) await converted(what, "defghi"[i]); return; }
    if (when === "文字を選んだとき") {
      await select(page, 3);
      for (const what of CHANGES) await change(page, tools, what, "abc");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.type("fg");
      return;
    }
    if (when === "打っている途中") await page.keyboard.type("de");
    // One after the other: what was chosen for the next letter waits for it.
    for (const what of CHANGES) if (what !== FONT) await change(page, tools, what);
    await next(FONT, "fg");
  }
  const noteHand = (page: Page): Hand => ({ tools: inNote,
    next: async (what, typed) => { await change(page, inNote, what); await page.keyboard.type(typed); },
    converted: async (what, typed) => {
      const { open, press } = inNote(page, what);
      await convert(page);
      await open?.();
      await press();
      // The keyboard of the iPad ends it only now that the caret has gone.
      await end(page, "selected again");
      await expect(page.locator("body > input")).toHaveCount(0);
      await back(page, "", what);
      await page.keyboard.type(typed);
    } });
  const editorHand = (page: Page, where: Where): Hand => {
    const next = async (what: Change, typed: string) => {
      // With nothing selected in the body, the list of the fonts changes the whole paragraph there: these letters get it once they are written.
      const later = where === "本文" && what === FONT;
      if (!later) await change(page, inEditor, what);
      await page.keyboard.type(typed);
      if (!later) return;
      await select(page, typed.length);
      await change(page, inEditor, what, typed);
      await page.keyboard.press("ArrowRight");
    };
    return { tools: inEditor, next, converted: async (what, typed) => { await page.keyboard.insertText("へん"); await next(what, typed); } };
  };

  /** What is kept of the paragraph or of the box, and how high the box is. */
  async function keptOf(doc: Promise<object>, where: Where, when: When) {
    const id = idOf(where, when), kept = await doc;
    if (where === "本文") return { h: 0, own: bodyOf(kept).find(block => block.id === id) };
    const { h, ...own } = shapesOf(kept).find(shape => shape.id === id).props;
    return { h: h as number, own };
  }
  let editor: Page;
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120_000);
    editor = await openEditor(browser, test.info(), note());
  });
  test.afterAll(async () => { await editor?.close(); });
  /** What the editor of the material keeps after the same steps. */
  async function inTheEditor(where: Where, when: When) {
    const [x, y] = await behind(at(editor, where, when));
    await editor.mouse.click(x, y);
    if (where === "箱") {
      // The first press only chooses the box, which is drawn anew with that. Two more open it, and it gets the focus twice: at once and with the next frame.
      await expect(boxAt(editor, idOf(where, when))).toHaveClass(/(^| )selected( |$)/);
      await editor.mouse.dblclick(x, y);
    }
    await expect.poll(() => selected(editor)).not.toBeNull();
    if (where === "箱") { await settled(editor); await editor.keyboard.press("End"); }
    await write(editor, when, editorHand(editor, where));
    await settled(editor);
    return keptOf(editor.evaluate(() => (window as unknown as { material: object }).material), where, when);
  }

  for (const where of WHERE) for (const when of WHEN) test(`${where}で、${when}に書体・大きさ・色・太字・揃えを変えると、キーボードも字も残り、PC と同じデータになる`, async ({ page }) => {
    await begin(page, note());
    await writeAt(page, ...await behind(at(page, where, when)));
    await expect(island(page)).toBeVisible();
    await watchKeyboard(page);
    await write(page, when, noteHand(page));
    await expectKeyboard(page);
    await settled(page);
    const { h, own } = await keptOf(saved(page), where, when), there = await inTheEditor(where, when);
    expect(own).toEqual(there.own);
    // All six are there: it is not only that they are missing in both.
    const block = where === "本文" ? own : own.blocks[0];
    expect(block.align ?? block.textAlign).toBe("center");
    expect(block.children.at(-1)).toMatchObject({ marks: ["bold"], fontSize: 24, color: "#3b6ef7", fontFamily: expect.stringContaining("Noto Serif JP") });
    // It is measured where the box is drawn, larger or smaller on the screen.
    expect(Math.abs(h - there.h), "the height of the box").toBeLessThanOrEqual(1);
  });

  /** The names of the buttons of a card, row by row, and the lines between these. A name goes without its value: the font of a text which another test has changed. */
  const rowsOf = (card: Locator) => card.evaluate(el => {
    const rows: { y: number; names: string[] }[] = [];
    for (const button of el.querySelectorAll("button")) {
      const { top, height } = button.getBoundingClientRect(), y = top + height / 2;
      if (!height) continue;
      const row = rows.find(row => Math.abs(row.y - y) < 4) ?? rows[rows.push({ y, names: [] }) - 1];
      row.names.push((button.getAttribute("aria-label") ?? button.textContent!).split(": ")[0]);
    }
    const lines = Array.from(el.querySelectorAll(".selection-action-divider"), line => line.getBoundingClientRect()).filter(line => line.height);
    return { rows: rows.sort((a, b) => a.y - b.y).map(row => row.names), lines: lines.length, across: lines.every(line => line.width > .9 * el.getBoundingClientRect().width) };
  });
  test("文字を選ぶと、PC の選択のカードと同じ段と区切りになり、最後の段に SIGMA AI とコメントが出る。横向きでキーボードが出ていても同じで、3段が入らない高さの行でだけ2段に収まる", async ({ page }) => {
    const where = "本文", when = "何も選んでいないとき";
    await editor.mouse.click(...await behind(at(editor, where, when)));
    await select(editor, 3);
    const there = editor.locator(".selection-action-popover--card");
    await expect(there).toBeVisible();
    const pc = await rowsOf(there), size = (await there.boundingBox())!;
    expect([pc.rows.length, pc.lines, pc.across]).toEqual([3, 2, true]);

    await begin(page, note());
    await writeAt(page, ...await behind(at(page, where, when)));
    // The caret alone: no letters to ask about.
    await expect(island(page)).toBeVisible();
    expect((await rowsOf(island(page))).rows).toEqual([pc.rows[0], [...pc.rows[1], "文字揃え", "ほかの書式"]]);
    await select(page, 3);
    const card = [pc.rows[0], [...pc.rows[1], "文字揃え", "ほかの書式"], ["SIGMA AI に質問", "コメントを追加"]];
    await expect.poll(async () => (await rowsOf(island(page))).rows).toEqual(card);
    const { lines, across } = await rowsOf(island(page)), own = (await island(page).boundingBox())!;
    expect([lines, across]).toEqual([2, true]);
    // As high for its width as there, up to a tenth: a card, and no bar.
    expect(Math.abs(own.width / own.height / (size.width / size.height) - 1)).toBeLessThan(.1);
    await fits(page, "beside the letters");

    // Over the keyboard in landscape the three rows have their place above or below the line, with room for the menu of iPadOS, but for some lines in the middle.
    await page.setViewportSize({ width: 1194, height: 414 });
    const lineTo = (top: number) => at(page, where, when).evaluate((el, top) => { el.closest(".editor-canvas")!.scrollTop += el.getBoundingClientRect().top - top; }, top);
    for (const [top, rows] of [[350, card], [232, [[...card[0], ...card[2]], card[1]]], [140, card]] as const) {
      await lineTo(top);
      await expect.poll(async () => (await rowsOf(island(page))).rows, `the line at ${top}`).toEqual(rows);
      await fits(page, `beside the letters, the line at ${top}`);
    }
    // The letters are let go: the last row goes, and the caret stays.
    await page.keyboard.press("ArrowRight");
    await expect.poll(async () => (await rowsOf(island(page))).rows).toEqual(card.slice(0, 2));
  });

  test("箱で、変換の途中に続けて幾つ押しても、変換中の字は変わらず、どれも次の字に効く", async ({ page }) => {
    const when = "変換の途中";
    await begin(page, note());
    await writeAt(page, ...await behind(at(page, "箱", when)));
    await expect(island(page)).toBeVisible();
    await watchKeyboard(page);
    await convert(page);
    // All of them before the conversion has ended.
    await island(page).evaluate(bar => {
      for (const name of ["選択範囲を太字に", "フォントサイズを大きく", "選択範囲を斜体に", "フォントサイズを大きく"]) bar.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!.click();
    });
    await expect(page.locator("body > input")).toHaveCount(0);
    await expect.poll(() => selected(page)).toBe("");
    await page.keyboard.type("jk");
    await expect(at(page, "箱", when)).toContainText("へんjk");
    await expectKeyboard(page);
    const { own } = await keptOf(saved(page), "箱", when), [before, after, ...more] = own.blocks[0].children;
    expect([before, ...more]).toEqual([{ type: "text", text: TEXT + "へん" }]);
    expect(after).toEqual({ type: "text", text: "jk", marks: ["bold", "italic"], fontSize: expect.any(Number) });
  });
});

/** The page is 794 wide and 1123 high. A box at each of its edges, and lines of the body from its top to its bottom. */
const BOXES = { "上の端の箱": [650, 2, 140], "右の端の箱": [712, 330, 80], "中ほどの箱": [300, 560, 220], "左の端の箱": [1, 790, 56], "下の端の箱": [430, 1086, 200] } as const;
const LINES = 32;
const wholePage = () => sample(Array.from({ length: LINES }, (_, i) => text("p" + i, `${i + 1}行目`)), Object.entries(BOXES).map(([id, at]) => box(id, at)), "2.1");
/** Taps right behind the last letter of what is written there, after it was brought into sight. */
async function write(page: Page, at: Locator) {
  // The page comes back to the caret once more when what was typed there has been laid out.
  await expect(async () => {
    const top = await at.evaluate(el => { el.scrollIntoView({ block: "center" }); return el.getBoundingClientRect().top; });
    await page.waitForTimeout(250);
    expect(await at.evaluate(el => el.getBoundingClientRect().top)).toBe(top);
  }).toPass();
  await settled(page);
  await writeAt(page, ...await behind(at));
}
interface Edges { left: number; top: number; right: number; bottom: number }
/** What is wrong with the place of the island. Nothing, once it has come to its place. */
const wrong = (page: Page) => page.evaluate(() => {
  const of = (el: Element | null | undefined): Edges | undefined => { const r = el?.getBoundingClientRect(); return r?.height ? r : undefined; };
  const bar = document.querySelector<HTMLElement>(".notebook-actions[data-text]"), own = of(bar), active = document.activeElement!, selection = getSelection()!;
  if (!bar || !own || getComputedStyle(bar).visibility === "hidden") return ["not there"];
  if (!active.closest("[contenteditable=true]") || !selection.rangeCount) return ["nothing is written in"];
  const range = selection.getRangeAt(0), at = range.startContainer, block = (at instanceof Element ? at : at.parentElement!).closest("p, h1, h2, h3, li, td")!;
  const line = of({ getBoundingClientRect: () => range.getBoundingClientRect() } as Element) ?? of(block)!, frame = of(active.closest("[data-overlay-shape-id], .notebook-shape-editor")) ?? of(block)!;
  const paper = document.querySelector(".editor-canvas")!.getBoundingClientRect(), keys = visualViewport!.offsetTop + visualViewport!.height;
  const meets = (a: Edges, b: Edges) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const all: string[] = [], say = (is: boolean, what: string) => { if (is) all.push(what); };
  say(line.top < paper.top || line.bottom > Math.min(paper.bottom, keys), "the line is out of sight");
  say(meets(own, { left: line.left, right: line.right + 1, top: line.top, bottom: line.bottom }), "on the line");
  say(own.left < 2 || own.right > innerWidth - 2 || own.top < paper.top || own.bottom > Math.min(paper.bottom, innerHeight), "over the edge");
  say(own.bottom > keys, "on the keyboard");
  for (const other of document.querySelectorAll(".notebook-tools, .notebook-island")) { const there = of(other); say(!!there && meets(own, there), "on " + other.className); }
  // Up to 12 above or below the box or the paragraph, and 8 more while it stays where it was. About six lines from the line it may lie in a high one, above the lines which followed, and below the last ones of the text.
  const far = (area: Edges) => area.top >= own.bottom ? area.top - own.bottom : own.top >= area.bottom ? own.top - area.bottom : Infinity;
  // What iPadOS shows for letters which are selected is 484 wide, and has 62 of room below them, or above them where the island is not close.
  const last = of(active.lastElementChild), chosen = !selection.isCollapsed, up = line.top - own.bottom, down = own.top - line.bottom;
  const wide = Math.min(484, innerWidth - 40), from = Math.max(20, Math.min(innerWidth - 20 - wide, (line.left + line.right - wide) / 2)), beside = own.left >= from + wide || own.right <= from;
  say(far(frame) > 21 && !(far(line) <= 161 && (own.bottom <= line.top || !!last && far(last) <= 21)) && far(line) > (chosen ? 71 : 21), "far from the text");
  say(chosen && !beside && (up > 49 && up < 61 || down >= 0 && down < 61), "where iPadOS has its menu");
  return all;
});
const fits = (page: Page, where: string) => expect.poll(() => wrong(page), where).toEqual([]);
/** Which paragraphs of the body the island lies on. */
const covered = (page: Page) => page.evaluate(() => {
  const own = document.querySelector(".notebook-actions[data-text]")!.getBoundingClientRect();
  return Array.from(document.querySelectorAll(".page-canvas .page-flow .ProseMirror [data-sigma-doc-id]"), p => [p.getAttribute("data-sigma-doc-id")!, p.getBoundingClientRect()] as const)
    .flatMap(([id, { top, bottom }]) => top < own.bottom && own.top < bottom ? [id] : []);
});
/** Where the island is once it has come to rest. */
const placed = async (page: Page) => { await settled(page); await page.waitForTimeout(250); const { x, y } = (await island(page).boundingBox())!; return [Math.round(x), Math.round(y)]; };
const board = (...shapes: object[]) => { const doc = sample([], shapes, "2.1"); return { ...doc, pageLayout: { ...doc.pageLayout, preset: "whiteboard", canvas: { type: "whiteboard" } } }; };
/** The island sets the next letters. */
async function works(page: Page) {
  await page.keyboard.type("数学");
  await press(page, /太字/);
  await press(page, "フォントサイズを大きく");
  await page.keyboard.type("演習");
  await expect(island(page).getByRole("button", { name: /太字/ })).toHaveAttribute("aria-pressed", "true");
}
const SET = [expect.objectContaining({ text: "数学" }), expect.objectContaining({ text: "演習", marks: ["bold"], fontSize: expect.any(Number) })];

for (const [screen, width] of [["縦向き", 834], ["3分の1の画面", 375]] as const) for (const where of ["箱", "本文"] as const) {
  test(`${screen}の${where}で、島は、紙の端から端までどこに書いても、打っている行・キーボード・上の帯・画面の端に重ならず、すぐ近くにある`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1194 });
    await begin(page, wholePage());
    // Lines far from each other: the island lies on those right above or below the one which is written.
    for (const id of where === "箱" ? Object.keys(BOXES) : ["p0", "p16", "p" + (LINES - 1)]) {
      await write(page, (where === "箱" ? boxAt : lineAt)(page, id));
      await keyboard(page, 330);
      await fits(page, id);
      await page.keyboard.type("limit");
      await fits(page, id + " with more letters");
    }
  });
}

test("島は、拡大しても、紙を動かしても、書いている所に付いていく", async ({ page }) => {
  await begin(page, wholePage());
  for (const [name, at] of [["box", boxAt(page, "中ほどの箱")], ["line", lineAt(page, "p15")]] as const) {
    await write(page, at);
    await fits(page, name);
    const beside = async () => { const own = (await island(page).boundingBox())!, text = (await at.boundingBox())!; return [Math.round(own.x - text.x), Math.round(own.y - text.y)]; };
    const before = await beside(), { x, y } = (await at.boundingBox())!;
    // While the paper is pulled it goes with it, as if it lay there.
    await page.locator(".editor-canvas").evaluate(view => view.scrollBy(0, 40));
    await page.evaluate(() => new Promise(done => requestAnimationFrame(done)));
    expect((await at.boundingBox())!.y).toBeLessThan(y - 30);
    expect(await beside()).toEqual(before);
    for (const scale of [2.2, .5]) {
      for (const phase of ["began", "changed", "ended"]) await page.evaluate(detail => { window.dispatchEvent(new CustomEvent("sigma-pinch", { detail })); return new Promise(done => requestAnimationFrame(done)); },
        { phase, scale: phase === "began" ? 1 : scale, x: x + 20, y });
      await settled(page);
      await fits(page, `${name}, larger ${scale} times`);
      await page.keyboard.type("n");
      await fits(page, `${name}, larger ${scale} times, with a letter`);
    }
  }
});

test("ボードの箱でも、書いている所のそばに島が出て効き、ボードを引いても拡大しても付いていく", async ({ page }) => {
  await begin(page, board());
  await expect(page.locator(".editor-canvas .whiteboard-canvas")).toBeVisible();
  await expect(island(page)).toHaveCount(0);
  await page.touchscreen.tap(300, 600);
  await fits(page, "a new box");
  await works(page);
  // To both sides, up to where the islands leave no room above it, and down.
  for (const [name, from, by] of [["right", [300, 1000], [280, 0]], ["left", [760, 1000], [-520, 0]], ["up", [600, 1100], [0, -450]], ["down", [600, 400], [0, 640]]] as const) {
    await pull(page, [...from], [...by]);
    await placed(page);
    await fits(page, "pulled " + name);
  }
  for (const [name, from, to] of [["smaller", 240, 80], ["larger", 60, 180]] as const) {
    const pair = (by: number): [number, number][] => [[417 - by, 460], [417 + by, 460]];
    await touch(page, "touchStart", ...pair(from));
    for (let i = 1; i <= 8; i++) await touch(page, "touchMove", ...pair(from + (to - from) * i / 8));
    await touch(page, "touchEnd", ...pair(to));
    await placed(page);
    await fits(page, name);
  }
  expect(shapesOf(await saved(page)).map(runs)).toEqual([SET]);
  // Where the writing ends, the island goes.
  await page.touchscreen.tap(60, 1100);
  await expect(island(page)).toHaveCount(0);
});

test("島は、1字打つごとには動かず、行が増えて重なる前に動く", async ({ page }) => {
  await begin(page, sample([text("p0", LONG), text("p1", "二行目"), text("p2", "")], [box("high", [80, 420, 300])], "2.1"));
  await keyboard(page, 330);
  for (const at of [lineAt(page, "p1"), boxAt(page, "high")]) {
    await write(page, at);
    const first = await placed(page);
    for (const letter of "limit") { await page.keyboard.type(letter); expect(await placed(page), letter).toEqual(first); }
  }
  // Twelve lines more: the box comes under the keyboard, and the paper goes up.
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Enter");
    await page.keyboard.type("x" + i);
    await fits(page, `line ${i + 2} of the box`);
  }
});

test("本文のどの行に書いても、その段落は島に隠れず、全部読める", async ({ page }) => {
  // At the top of the page the islands above leave no room over the paragraph.
  await begin(page, sample([text("p0", LONG), ...Array.from({ length: 8 }, (_, i) => text("a" + i, `${i + 1}行目`)), text("p1", LONG), text("end", "終わり")], [], "2.1"));
  await keyboard(page, 330);
  for (const id of ["p0", "p1"]) {
    const lines = () => lineAt(page, id).evaluate(p => { const range = document.createRange(); range.selectNodeContents(p); return Array.from(range.getClientRects()).filter(r => r.width > 30).map(r => ({ x: r.x, y: r.y + r.height / 2 })); });
    await write(page, lineAt(page, id));
    for (let row = 0; row < (await lines()).length; row++) {
      const { x, y } = (await lines())[row];
      await writeAt(page, x + 20, y);
      await fits(page, `${id}, line ${row + 1}`);
      expect(await covered(page), `${id}, line ${row + 1}`).not.toContain(id);
    }
  }
});

test("ページの先頭の短い本文では、島は続きの行の下に出て、どの行も読めて押せる", async ({ page }) => {
  await begin(page, sample([text("p0", LONG), text("p1", "二行目"), text("p2", "三行目"), text("p3", "")], [], "2.1"));
  await keyboard(page, 330);
  for (const id of ["p1", "p2", "p3"]) {
    // Not from the line before: beside that one the island is above it.
    await button(page, "書く").tap();
    await expect(island(page)).toHaveCount(0);
    await button(page, "テキスト・数式").tap();
    await writeAt(page, ...await lineAt(page, "p0").evaluate((p): [number, number] => { const { x, y } = p.getBoundingClientRect(); return [x + 40, y + 10]; }));
    await fits(page, "the first line");
    expect(await covered(page)).toEqual([]);
    const { x, y, height } = (await lineAt(page, id).boundingBox())!;
    await writeAt(page, x + 20, y + height / 2);
    await fits(page, id);
  }
});

test("本文のすぐ下の箱に書く間、島は本文を隠さず、箱の下に出る。下がキーボードなら、上に出る", async ({ page }) => {
  // The text of a problem, with free paper under it.
  await begin(page, sample([...Array.from({ length: 4 }, (_, i) => text("a" + i, "")), text("p0", LONG), text("p1", "")], [], "2.1"));
  const problem = (await lineAt(page, "p0").boundingBox())!, written = page.locator(".page-canvas [data-overlay-shape-id]:has(:focus)").first();
  const side = async () => (await island(page).boundingBox())!.y > (await written.boundingBox())!.y ? "below" : "above";
  await writeAt(page, problem.x + 30, problem.y + problem.height + 24, "abc");
  await fits(page, "below the problem");
  expect(await side()).toBe("below");
  expect(await covered(page)).not.toContain("p0");
  // The keyboard comes up right under the box.
  const { y, height } = (await written.boundingBox())!;
  await keyboard(page, Math.round(1194 - y - height - 40));
  await fits(page, "over the keyboard");
  expect(await side()).toBe("above");
  await keyboard(page, 0);
  await expect.poll(side).toBe("below");
});

test("外付けのキーボードで変換している間、島は、変換の候補が出る行の下には無い", async ({ page }) => {
  await begin(page, wholePage());
  /** Below the line, for the islands right above it leave no room there. */
  const below = async () => {
    await write(page, lineAt(page, "p0"));
    await page.locator(".editor-canvas").evaluate((view, under) => {
      const at = getSelection()!.getRangeAt(0).getBoundingClientRect();
      view.scrollBy({ top: at.top - under - 30, behavior: "instant" });
    }, Math.max(...await page.locator(".notebook-island").evaluateAll(all => all.map(el => el.getBoundingClientRect().bottom))));
    await fits(page, "below the line");
    expect((await island(page).boundingBox())!.y).toBeGreaterThan((await lineAt(page, "p0").boundingBox())!.y);
  };
  await below();
  await convert(page);
  await expect(island(page)).toBeHidden();
  await end(page, "there");
  await expect(island(page)).toBeVisible();
  // Above the line it stays, and over the keyboard of the iPad as well, which has the words itself.
  await write(page, lineAt(page, "p15"));
  await fits(page, "above the line");
  await convert(page);
  await settled(page);
  await expect(island(page)).toBeVisible();
  await end(page, "there");
  await keyboard(page, 330);
  await below();
  await convert(page);
  await settled(page);
  await expect(island(page)).toBeVisible();
});

/** The last line is so far from the first that the card beside either leaves the other free. */
const around = (...more: object[]) => sample([text("p1", "数列の極限"), text("p2", LONG), text("e1", ""), text("e2", ""), text("e3", ""), text("p3", "最後の行")],
  [box("box", [120, 420, 200], "三角形の内角"), make("rectangle", "square", 420, 700, 180, 120), make("callout", "bubble", 120, 860, 240, 120), ...more], "2.1");
/** Two taps close together would be another gesture. */
const apart = (page: Page) => page.waitForTimeout(600);
/** Writes in the box, behind its text. */
const inBox = async (page: Page, id: string, typed = "") => {
  const { x, y, width, height } = await shape(page, id);
  await writeAt(page, x + Math.min(width - 4, 110), y + height / 2, typed);
  await expect(island(page)).toBeVisible();
};
/** Writes in the body, behind these letters. */
const inBody = async (page: Page, letters: string, index?: number, typed = "") => { const at = await glyph(page, letters, index); await writeAt(page, at.x + at.width + 1, at.y + at.height / 2, typed); };
/** With the text tool a tap writes. What a finger rests on is chosen. */
const choose = async (page: Page, id: string) => {
  const { x, y, width } = await shape(page, id), edge = [x + width / 2, y + 1] as const;
  await touch(page, "touchStart", edge);
  await expect(page.getByRole("menu")).toBeVisible();
  await touch(page, "touchEnd", edge);
  await page.keyboard.press("Escape");
  await expect(page.locator(".notebook-selection")).toBeVisible();
  await apart(page);
};
const HEADER = ".page-running-direct-editor.header .ProseMirror";
const tapHeader = async (page: Page) => { const paper = (await page.locator(".page-canvas").first().boundingBox())!; await page.touchscreen.tap(paper.x + paper.width * .75, paper.y + paper.width * .05); await expect(page.locator(HEADER)).toBeFocused(); };

test("文字の書式は、書いている所の島だけにあり、上の島には数式・化学反応式と書式・数式ツールが残る", async ({ page }) => {
  await begin(page, around());
  const top = page.locator("[data-island=tool]"), row = top.locator("[data-row=text]");
  // Before anything is written, and while it is.
  expect(await named(row)).toEqual(["数式", "化学反応式", "書式・数式ツール"]);
  await expect(island(page)).toHaveCount(0);
  const { width } = (await top.boundingBox())!;
  await inBox(page, "box");
  expect(await named(row)).toEqual(["数式", "化学反応式", "書式・数式ツール"]);
  expect((await top.boundingBox())!.width).toBe(width);
  // Three show a letter or a number: that is how they look now, in the picture of the PC as well.
  expect(await named(island(page))).toEqual(["選択範囲を太字に", "選択範囲を斜体に", "選択範囲に下線", "!選択範囲を枠で囲む", "囲み文字の種類と上下余白 0px", "!文字色", "文字背景色", "!フォント: M PLUS 1p",
    "フォントサイズを小さく", "!フォントサイズ", "フォントサイズを大きく", "文字揃え: 左揃え", "ほかの書式"]);
  // A formula goes into the text which is written, as before.
  await row.getByRole("button", { name: "数式", exact: true }).tap();
  await expect(page.locator("math-field:focus")).toHaveCount(1);
  await expect(island(page), "beside a formula there is nothing to set").toBeHidden();
});

test.describe("文字の島と、選んだ図形の帯は、どう行き来しても同時に2つ出ない", () => {
  /** The bars beside the text or beside what is chosen. From now on it is noted when there are two. */
  const BARS = ".notebook-actions, .overlay-table-floating-toolbar, .selection-action-popover";
  async function watch(page: Page) {
    await page.evaluate(bars => {
      const two: string[] = Object.assign(window, { two: [] as string[] }).two;
      const look = () => {
        const shown = Array.from(document.querySelectorAll<HTMLElement>(bars)).filter(el => el.offsetHeight && getComputedStyle(el).visibility !== "hidden");
        if (shown.length > 1) two.push(shown.map(el => el.getAttribute("aria-label")).join(" + "));
        requestAnimationFrame(look);
      };
      look();
    }, BARS);
    const tap = async (x: number, y: number) => { await apart(page); await page.touchscreen.tap(x, y); };
    return {
      is: (...expected: string[]) => expect.poll(() => page.locator(BARS).evaluateAll(all => all.filter(el => (el as HTMLElement).offsetHeight && getComputedStyle(el).visibility !== "hidden")
        .map(el => el.hasAttribute("data-text") ? "text" : el.classList.contains("notebook-actions") ? "figure" : el.className))).toEqual(expected),
      onEdge: async (id: string) => { const at = await shape(page, id); await tap(at.x + 1, at.y + at.height / 2); },
      onMiddle: async (id: string) => { const at = await shape(page, id); await tap(at.x + at.width / 2, at.y + at.height / 2); },
      // To the right of the card, wherever that is.
      onLine: async () => { const at = await glyph(page, "収束する値"); await tap(at.x + 1, at.y + at.height / 2); },
      never: async () => expect(await page.evaluate(() => (window as unknown as { two: string[] }).two)).toEqual([]),
    };
  }
  test("ペンを持っているとき", async ({ page }) => {
    await open(page, around());
    const { is, onEdge, onLine, never } = await watch(page);
    // A finger chooses figures and writes in the body.
    await pick(page, "書く");
    await onEdge("square");
    await is("figure");
    await onLine();
    await is("text");
    await expect(page.locator(".notebook-selection")).toHaveCount(0);
    // "編集" opens a bubble to be written, as another tap on it does.
    await onEdge("bubble");
    await is("figure");
    await action(page, "編集").tap();
    await is("text");
    await page.keyboard.type("z");
    await press(page, "閉じる");
    await is("figure");
    await onEdge("bubble");
    await is("text");
    await onEdge("square");
    await is("figure");
    await never();
    expect(runs(shapesOf(await saved(page)).find(s => s.id === "bubble")).map(run => run.text).join("")).toBe("z");
  });
  test("テキストの道具のとき", async ({ page }) => {
    await begin(page, around(make("graph", "plot", 60, 700, 200, 140)));
    const { is, onEdge, onMiddle, onLine, never } = await watch(page);
    /** Written in: nothing stays chosen. */
    const none = async () => { await is("text"); await expect(page.locator(".notebook-selection")).toHaveCount(0); };
    await is();
    await inBox(page, "box", "x");
    await is("text");
    // While something is written, a tap beside it only ends that.
    await onEdge("square");
    await is();
    // It chooses a graph with a tap, and the rest by a long press. Whatever is written in then lets go of it.
    await onMiddle("plot");
    await is("figure");
    await onLine();
    await none();
    await onMiddle("plot");
    await is("figure");
    await tapHeader(page);
    await none();
    await onLine();
    await none();
    await onMiddle("plot");
    await is("figure");
    await apart(page);
    await inBox(page, "box", "y");
    await none();
    await onEdge("square");
    await is();
    await choose(page, "square");
    await is("figure");
    await onLine();
    await none();
    await pick(page, "書く");
    await is();
    await never();
    expect(Array.from(runs(shapesOf(await saved(page)).find(s => s.id === "box")).map(run => run.text).join("")).filter(letter => "xy".includes(letter)).sort()).toEqual(["x", "y"]);
  });
});

test("箱から本文の行へ移っても、島は押した指の下に来ない。ボタンは押されず、続けて打てる", async ({ page }) => {
  // Above the first paragraph is no room, and the text goes on for long: beside that one the island would lie on the second line, and the body begins there when it gets the focus.
  await begin(page, sample([text("p0", LONG), ...Array.from({ length: 24 }, (_, i) => text("p" + (i + 1), `${i + 2}行目`))], [box("box", [300, 420, 200], "三角形の内角")], "2.1"));
  for (const typed of ["x", "y"]) {
    await inBox(page, "box", "a");
    const { x, y, height } = (await lineAt(page, "p1").boundingBox())!;
    // Where the first buttons would be.
    await writeAt(page, x + 24, y + height / 2, typed);
    // Bold is still off: that is its name then.
    await expect(island(page).getByRole("button", { name: "選択範囲を太字に" })).toBeVisible();
  }
  const lineOf = (kept: object) => bodyOf(kept)[1].children as { text: string; marks?: string[] }[];
  await expect.poll(async () => lineOf(await saved(page)).map(run => run.text).join("")).toMatch(/[xy].*[xy]/);
  const kept = await saved(page);
  expect([...lineOf(kept), ...runs(shapesOf(kept)[0])].filter(run => (run as { marks?: string[] }).marks?.length)).toEqual([]);
});

// As long as the layer of the boxes and the figures is open, a change of the text goes to these: every way into the body has to close it.
test("箱を書いた後、変換の途中、図形を選んだ後のどこから本文を押しても、島のボタンが本文に効く", async ({ page }) => {
  await begin(page, around());
  const BEFORE: [string, () => Promise<unknown>][] = [
    ["箱を書いた後", () => inBox(page, "box", "x")],
    ["本文の別の行で変換している途中", async () => { await inBody(page, "最後の行", 3); await convert(page); }],
    ["箱で変換している途中", async () => { await inBox(page, "box"); await convert(page); }],
    ["長押しで図形を選んだ後", async () => { await page.touchscreen.tap(700, 1100); await apart(page); await choose(page, "square"); }],
  ];
  for (const [i, [before, does]] of BEFORE.entries()) {
    await does();
    await apart(page);
    await inBody(page, "数列の極限", 4);
    await expect(island(page), before).toBeVisible();
    // Nothing opens the layer later on.
    await page.waitForTimeout(300);
    await expect(island(page).getByRole("button", { name: /斜体/ }), before).toBeEnabled();
    await press(page, /斜体/);
    await page.keyboard.type("abcd"[i]);
    await expect.poll(async () => bodyOf(await saved(page))[0].children, before).toEqual([{ type: "text", text: "数列の極限" }, { type: "text", text: Array.from("abcd".slice(0, i + 1)).reverse().join(""), marks: ["italic"] }]);
  }
});

test("まだ何も書いていない箱で、島のフォントの一覧から名前で探せる。探す字はノートに入らず、どう終えても続けて書ける", async ({ page }) => {
  await begin(page, around());
  await writeAt(page, 200, 660);
  const fonts = page.getByRole("menu", { name: "フォント", exact: true }), search = fonts.getByRole("searchbox", { name: "フォントを検索" });
  const find = async () => {
    await press(page, /^フォント: /);
    // The list comes without the keyboard over it, and the text keeps the caret.
    expect(await selected(page)).toBe("");
    await search.tap();
    await page.keyboard.type("Serif JP");
    await expect(search).toHaveValue("Serif JP");
  };
  // Chosen, left with Escape, and closed by the button which has opened the list.
  for (const [typed, leave] of [["a", () => fonts.getByRole("menuitemradio", { name: "Noto Serif JP" }).first().tap()], ["b", () => page.keyboard.press("Escape")], ["c", () => press(page, /^フォント: /)]] as const) {
    await find();
    await leave();
    await expect(fonts).toHaveCount(0);
    await expect.poll(() => selected(page)).toBe("");
    await page.keyboard.type(typed);
  }
  const kept = await saved(page), added = shapesOf(kept).filter(s => !["box", "square", "bubble"].includes(s.id));
  expect(added.map(runs)).toEqual([[expect.objectContaining({ text: "abc", fontFamily: expect.stringContaining("Noto Serif JP") })]]);
  expect(JSON.stringify(kept)).not.toContain("Serif JPa");
});

test("最後に使った書体・大きさ・色は、次に作る箱でも使われ、本文には移らない", async ({ page }) => {
  await begin(page, sample([text("p1", "数列の極限"), text("p2", "")], [], "2.1"));
  await writeAt(page, 200, 500, "a");
  await press(page, /^フォント: /);
  await page.getByRole("menuitemradio", { name: "Noto Serif JP" }).first().tap();
  await press(page, "フォントサイズ");
  await page.getByRole("menuitemradio", { name: "20", exact: true }).tap();
  await press(page, "文字色");
  await page.locator(".color-popover").getByRole("option", { name: "#3b6ef7" }).first().tap();
  await page.keyboard.type("b");
  // A tap beside it ends the writing, and the next one begins another box.
  await page.touchscreen.tap(500, 900);
  await expect(island(page)).toHaveCount(0);
  await apart(page);
  await writeAt(page, 200, 700);
  // The island says so before anything is written.
  await expect(island(page).getByRole("button", { name: "フォント: Noto Serif JP" })).toBeVisible();
  await expect(island(page).getByRole("button", { name: "フォントサイズ", exact: true })).toHaveText("20");
  await page.keyboard.type("cd");
  await inBody(page, "極限", 1, "は");
  const kept = await saved(page), look = { fontFamily: expect.stringContaining("Noto Serif JP"), fontSize: 20, color: "#3b6ef7" };
  expect(shapesOf(kept).map(runs)).toEqual([[expect.objectContaining({ text: "a" }), expect.objectContaining({ text: "b", ...look })], [expect.objectContaining({ text: "cd", ...look })]]);
  expect(bodyOf(kept)[0].children).toEqual([{ type: "text", text: "数列の極限は" }]);
});

test("ページのヘッダーでも、書いている所のそばに島が出て、効く", async ({ page }) => {
  await begin(page, sample([text("p1", "数列の極限")], [], "2.1"));
  await tapHeader(page);
  await expect(island(page)).toBeVisible();
  await works(page);
  const own = (await island(page).boundingBox())!, { y, height } = (await page.locator(HEADER).boundingBox())!;
  expect(own.y >= y + height || own.y + own.height <= y, "beside the line").toBe(true);
  const written = async () => JSON.stringify((await saved(page)).pageLayout).match(/\{[^{}]*"text":"演習"[^{}]*\}/)?.[0];
  await expect.poll(written).toBeTruthy();
  expect(JSON.parse((await written())!)).toEqual(SET[1]);
});
