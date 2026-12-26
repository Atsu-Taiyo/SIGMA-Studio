import { expect, test, type Page } from "@playwright/test";
import { button, lettersThere, line, open, openTransfer, pencil, pick, reopen, sample, saved, settled, shape, strokes, text } from "./notebook";

// Unique characters stand for "the text beside the figure". Everything is compared with how far they moved.
const BODY = "数列の極限を調べるときは、まず①単調性と有界性を確かめる。次に収束する値を式から求め、最後に元の条件へ戻して正しいかを確かめる。二つの数列②で挟むときは、両側の極限が同じ値になることを先に示しておく。はじめの数項だけが例外になるときは、そこを除いて考えてもよい③ことを一言そえる。答えは";
const math = { type: "mathInline", id: "m_1", display: "inline", tex: "\\frac{a}{b}" };
const box = (id: string, x: number, y: number) => ({ id, type: "geo", x, y, props: { geo: "rectangle", w: 40, h: 16, color: "#ce4751", labelColor: "black", fill: "none", dash: "solid", size: "m" } });
const body = () => {
  const b = text("p_b", BODY);
  (b.children as object[]).push(math, { type: "text", text: "になる。" });
  return [text("p_a", "はじめの段落"), b, text("p_c", "終わりの段落④")];
};

/** Where a character (or the formula) is really drawn, relative to the page canvas. */
const at = (page: Page, mark: string) => page.evaluate((mark) => {
  const canvas = document.querySelector(".editor-canvas .page-canvas")!.getBoundingClientRect();
  const visible: { x: number; y: number }[] = [];
  const add = (el: Element, r: DOMRect) => {
    // A paragraph cut at the page end exists once per page. Only the part inside its window is drawn.
    const view = el.closest(".editor-box-fragment-viewport")?.getBoundingClientRect();
    const source = el.closest<HTMLElement>("[data-box-fragment-source-id]");
    const cut = source && /inset\([^)]*max\(0px, 100% - ([\d.]+)px/.exec(source.style.clipPath || getComputedStyle(source).clipPath);
    const middle = r.y + r.height/2;
    if (view && (middle < view.top || middle > view.bottom)) return;
    if (!view && cut && middle > source!.getBoundingClientRect().top + Number(cut[1])) return;
    visible.push({ x: Math.round(r.x - canvas.x), y: Math.round(r.y - canvas.y) });
  };
  if (mark === "$") for (const el of document.querySelectorAll('.editor-canvas .inline-math-node[data-id="m_1"]')) add(el, el.getBoundingClientRect());
  else {
    const walker = document.createTreeWalker(document.querySelector(".editor-canvas .page-canvas")!, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text, i = node.data.indexOf(mark);
      if (i < 0) continue;
      const range = document.createRange(); range.setStart(node, i); range.setEnd(node, i+1);
      add(node.parentElement!, range.getBoundingClientRect());
    }
  }
  if (visible.length !== 1) throw Error(`${mark} is drawn ${visible.length} times`);
  return visible[0];
}, mark);
const figure = async (page: Page, id: string) => {
  const canvas = await page.evaluate(() => { const { x, y } = document.querySelector(".editor-canvas .page-canvas")!.getBoundingClientRect(); return { x, y }; });
  const r = await shape(page, id);
  return { x: Math.round(r.x - canvas.x), y: Math.round(r.y - canvas.y) };
};

async function caret(page: Page, before: string) {
  const p = await page.evaluate((mark) => {
    const walker = document.createTreeWalker(document.querySelector(".editor-canvas .page-canvas")!, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text, i = node.data.indexOf(mark);
      if (i < 0) continue;
      const range = document.createRange(); range.setStart(node, i); range.setEnd(node, i+1);
      const r = range.getBoundingClientRect();
      return { x: r.x + 2, y: r.y + r.height/2 };
    }
    throw Error(mark);
  }, before);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(80);
}
const press = async (page: Page, key: string, times = 1) => { for (let i=0; i<times; i++) await page.keyboard.press(key); };

const edits: Record<string, (page: Page) => Promise<unknown>> = {
  "段落の途中（①の前）で改行": async p => { await caret(p, "①"); await press(p, "Enter"); },
  "図形の行の途中（②の前）で改行": async p => { await caret(p, "②"); await press(p, "Enter"); },
  "②の前で改行して取り消す": async p => { await caret(p, "②"); await press(p, "Enter"); await p.waitForTimeout(500); await button(p, "取り消す").click(); },
  "②の前で改行し、取り消してやり直す": async p => { await caret(p, "②"); await press(p, "Enter"); await p.waitForTimeout(500); await button(p, "取り消す").click(); await p.waitForTimeout(300); await button(p, "やり直す").click(); },
  "②の前で改行し、つなげ直す": async p => { await caret(p, "②"); await press(p, "Enter"); await p.waitForTimeout(500); await press(p, "Backspace"); },
  "前の段落に改行を足す": async p => { await caret(p, "め"); await press(p, "Enter", 2); },
  "前の段落とつなげる": async p => { await caret(p, "数"); await press(p, "Backspace"); },
  "前の行に文字を足して折り返す": async p => { await caret(p, "極"); await p.keyboard.type("ここに長い文を足して行を折り返させる。ここに長い文を足して行を折り返させる。"); },
  "前の行に珍しい字を足し、その字体が載ってからも打ち続ける": async p => { await caret(p, "極"); await p.keyboard.type("麒麟と鳳凰と獅子が並ぶ絵を"); await p.waitForTimeout(700); await p.keyboard.type("描いてから、長い文を足して行を折り返させる。"); },
  "前の文を消す": async p => { await caret(p, "極"); await press(p, "Delete", 9); },
  "図形より前の本文が次のページへ送られる": async p => { await caret(p, "め"); await press(p, "Enter", 40); await p.waitForTimeout(1200); },
};
const across = async (p: Page) => { await caret(p, "め"); await press(p, "Enter", 28); await p.waitForTimeout(1200); };

async function setup(page: Page, version: "2.0" | "2.1") {
  await open(page, sample(body()));
  const two = await at(page, "②"), four = await at(page, "④");
  const doc = sample(body(), [box("geo_2", two.x-8, two.y+2), box("geo_4", four.x-4, four.y+2)]);
  await page.evaluate(json => localStorage.setItem("sigma-ipad", json), JSON.stringify(doc));
  await reopen(page);
  const marks: Record<string, string> = { geo_2: "②", geo_4: "④" };
  if (version === "2.1") {
    const canvas = await page.evaluate(() => { const { x, y } = document.querySelector(".editor-canvas .page-canvas")!.getBoundingClientRect(); return { x, y }; });
    const draw = async (tool: string, mark: string, dx: number, dy: number, w: number) => {
      await pick(page, tool);
      const p = await at(page, mark), x = canvas.x+p.x+dx, y = canvas.y+p.y+dy;
      const before = (await strokes(page)).length;
      await pencil(page, line(x, y, x+w, y+1));
      await expect.poll(async () => (await strokes(page)).length).toBe(before+1);
      return (await strokes(page)).at(-1).id as string;
    };
    marks[await draw("蛍光ペン", "①", 2, 9, 70)] = "①";
    marks[await draw("ボールペン", "②", 2, 17, 30)] = "②";
    marks[await draw("蛍光ペン", "③", 2, 9, 40)] = "③";
    marks[await draw("マスキングテープ", "$", 1, 14, 12)] = "$";
  }
  await button(page, "テキスト・数式").click();
  return marks;
}
const measure = async (page: Page, marks: Record<string, string>) => Object.fromEntries(await Promise.all(Object.entries(marks).map(async ([id, mark]) => {
  const f = await figure(page, id), t = await at(page, mark);
  return [`${id.replace(/_.{6,}/, "")} ${mark}`, { x: f.x-t.x, y: f.y-t.y }] as const;
})));
/** The figures follow the text once all letters are there (`use-figures-follow-text.ts`): also those of the bar which the edit brings up. */
const followed = async (page: Page) => { await page.waitForTimeout(900); await lettersThere(page); };
/** Figures keep their place across the paper. Marks on text go wherever the text goes. */
function same(now: Record<string, { x: number; y: number }>, was: typeof now) {
  for (const id of Object.keys(was)) {
    expect.soft(Math.abs(now[id].y-was[id].y), `${id} の高さのずれ`).toBeLessThanOrEqual(3);
    if (!id.startsWith("geo")) expect.soft(Math.abs(now[id].x-was[id].x), `${id} の横のずれ`).toBeLessThanOrEqual(3);
  }
}

for (const version of ["2.0", "2.1"] as const) for (const [name, edit] of Object.entries(edits)) test(`${version}：${name}`, async ({ page }) => {
  const marks = await setup(page, version);
  const was = await measure(page, marks);
  await edit(page);
  await followed(page);
  const now = await measure(page, marks);
  same(now, was);
  await reopen(page);
  same(await measure(page, marks), now);
});

test("2.1：段落がページの境目で分かれると、次のページの文字に付いていく", async ({ page }) => {
  const marks = await setup(page, "2.1");
  const was = await measure(page, marks);
  await across(page);
  const one = await at(page, "①"), three = await at(page, "③");
  expect(three.y - one.y, "段落が2ページに分かれている").toBeGreaterThan(200);
  same(await measure(page, marks), was);
  await page.screenshot({ path: "../../tmp/ipad/ux/shots/split-page.png" });
  await reopen(page);
  same(await measure(page, marks), was);
});

/** The same distances in the pages which become the PDF, in the measure of the document. */
const printed = (page: Page, marks: Record<string, string>) => page.evaluate((marks) => {
  const slots = [...document.querySelectorAll<HTMLElement>(".paged-surface-page-slot")];
  return Object.fromEntries(Object.entries(marks).map(([id, mark]) => {
    for (const slot of slots) {
      const frame = slot.getBoundingClientRect();
      const paper = slot.querySelector<HTMLElement>(".page-canvas")!;
      const scale = paper.getBoundingClientRect().width / parseFloat(getComputedStyle(paper).width);
      const rects: DOMRect[] = [];
      if (mark === "$") for (const el of slot.querySelectorAll('[data-id="m_1"]')) rects.push(el.getBoundingClientRect());
      else {
        const walker = document.createTreeWalker(slot, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode as Text, i = node.data.indexOf(mark);
          if (i < 0) continue;
          const range = document.createRange(); range.setStart(node, i); range.setEnd(node, i+1);
          rects.push(range.getBoundingClientRect());
        }
      }
      const glyph = rects.find(r => r.height && r.top >= frame.top && r.bottom <= frame.bottom);
      const figure = slot.querySelector(`[data-overlay-shape-id="${id}"]`)?.getBoundingClientRect();
      if (glyph && figure) return [`${id.replace(/_.{6,}/, "")} ${mark}`,
        { x: Math.round((figure.x-glyph.x)/scale), y: Math.round((figure.y-glyph.y)/scale) }];
    }
    throw Error(`${mark} is on none of ${slots.length} pages`);
  }));
}, marks);

for (const version of ["2.0", "2.1"] as const) for (const [name, edit] of [
  ["改行したあと", edits["②の前で改行し、取り消してやり直す"]], ["段落が2ページに分かれたあと", across],
] as const) test(`${version}：${name}のPDFでも、図形は文字に対して同じ所にある`, async ({ page }) => {
  const marks = await setup(page, version);
  await edit(page);
  await followed(page);
  const scale = await page.evaluate(() => { const c = document.querySelector<HTMLElement>(".editor-canvas .page-canvas")!; return c.getBoundingClientRect().width/c.offsetWidth; });
  const shown = Object.fromEntries(Object.entries(await measure(page, marks)).map(([id, p]) => [id, { x: Math.round(p.x/scale), y: Math.round(p.y/scale) }]));
  await openTransfer(page, "出力する");
  await expect(page.locator(".paged-surface-page-slot .page-canvas [data-overlay-shape-id=geo_2]").first()).toBeAttached();
  // The text comes to its pages a moment later.
  await expect(async () => { await printed(page, marks); }).toPass();
  await settled(page);
  same(await printed(page, marks), shown);
});

