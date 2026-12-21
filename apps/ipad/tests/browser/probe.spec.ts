import { test, type Page } from "@playwright/test";
import { button, glyph, line, LONG, open, pencil, sample, saved, shape, strokes, text } from "./notebook";

const box = (id: string, x: number, y: number) => ({ id, type: "geo", x, y, props: { geo: "rectangle", w: 60, h: 20, color: "#ce4751", labelColor: "black", fill: "none", dash: "solid", size: "m" } });
const math = (id: string, tex: string) => ({ type: "mathInline", id, display: "inline", tex });
async function caret(page: Page, block: string, offset: number) {
  const g = await page.evaluate((id) => { const el = document.querySelector(`.editor-canvas [data-sigma-doc-id="${id}"]`)!; const r = document.createRange(); r.selectNodeContents(el); const b = r.getClientRects()[0]; return { x: b.x, y: b.y + b.height / 2 }; }, block);
  await page.mouse.click(g.x + 1, g.y);
  await page.waitForTimeout(150);
  for (let i = 0; i < offset; i++) await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(80);
}
const ops: Record<string, (page: Page) => Promise<void>> = {
  async splitBefore(page) { await caret(page, "p_b", 26); await page.keyboard.press("Enter"); },
  async splitAt(page) { await caret(page, "p_b", 60); await page.keyboard.press("Enter"); },
  async splitUndo(page) { await caret(page, "p_b", 26); await page.keyboard.press("Enter"); await page.waitForTimeout(500); await button(page, "取り消す").click(); },
  async splitJoin(page) { await caret(page, "p_b", 26); await page.keyboard.press("Enter"); await page.waitForTimeout(500); await page.keyboard.press("Backspace"); },
  async startOfBlock(page) { await caret(page, "p_b", 0); await page.keyboard.press("Enter"); },
  async above(page) { await caret(page, "p_a", 3); await page.keyboard.press("Enter"); },
  async joinAbove(page) { await caret(page, "p_b", 0); await page.keyboard.press("Backspace"); },
  async wrap(page) { await caret(page, "p_b", 5); await page.keyboard.type("ここに長い文章を足して行を折り返させる。ここに長い文章を足して行を折り返させる。"); },
  async turn(page) { await caret(page, "p_a", 6); for (let i = 0; i < 30; i++) await page.keyboard.press("Enter"); },
};
for (const [name, run] of Object.entries(ops)) for (const ver of ["2.0", "2.1"]) test(`${name} ${ver}`, async ({ page }) => {
  const b = text("p_b", LONG + LONG);
  (b.children as object[]).push(math("m_1", "\\frac{a}{b}"), { type: "text", text: "が答えになる。" });
  const doc = sample([text("p_a", "はじめの段落"), b, text("p_c", "終わりの段落")], [box("geo_1", 560, 175)], "2.0");
  await open(page, doc);
  const names = ["四角"];
  const ids: string[] = ["geo_1"];
  const target = "ことを確かめる"; // tail part of the paragraph
  const at = (LONG + LONG).lastIndexOf("最後に元");
  const mark = () => page.evaluate((o) => {
    const root = document.querySelector(".editor-canvas .page-canvas")!; const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let all: [Text, number][] = []; while (w.nextNode()) { const n = w.currentNode as Text; for (let i = n.data.indexOf(o); i >= 0; i = n.data.indexOf(o, i + 1)) all.push([n, i]); }
    const [n, i] = all.at(-1)!; const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getBoundingClientRect(); return { x: b.x, y: b.y, h: b.height };
  }, "最後に元");
  void target; void at;
  if (ver === "2.1") {
    const g = await mark();
    await button(page, "蛍光ペン").click(); await pencil(page, line(g.x + 2, g.y + 9, g.x + 60, g.y + 9));
    await button(page, "ペン").click(); await pencil(page, line(740, g.y + 9, 790, g.y + 12));
    const m = await page.evaluate(() => { const r = document.querySelector('.inline-math-node[data-id="m_1"]')!.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
    await button(page, "マスキングテープ").click(); await pencil(page, line(m.x + 1, m.y + m.h / 2, m.x + m.w, m.y + m.h / 2));
    await button(page, "ペン").click();
    const e = await glyph(page, "終わりの段落");
    await pencil(page, line(300, e.y + 90, 400, e.y + 90));
    names.push("蛍光線", "右余白のペン", "式のテープ", "下の空白のペン");
    ids.push(...(await strokes(page)).slice(1).map((s: { id: string }) => s.id));
  }
  await button(page, "テキスト・数式").click();
  const before = await mark();
  const pins = async () => JSON.stringify((await strokes(page)).map((s: any) => s.anchor ? [s.anchor.blockId.slice(0, 5), s.anchor.line?.index] : s.props.ink?.pin ? [s.props.ink.pin.type, (s.props.ink.pin.blockId ?? "").slice(0, 5), s.props.ink.pin.offset] : "なし"));
  const pinsBefore = await pins();
  const was = await Promise.all(ids.map(id => shape(page, id)));
  await run(page);
  await page.waitForTimeout(name === "turn" ? 2500 : 900);
  const after = await mark();
  const now = await Promise.all(ids.map(id => shape(page, id)));
  console.log("PROBE", ver, name, "本文", `${Math.round(after.x - before.x)},${Math.round(after.y - before.y)}`, now.map((n, i) => `${names[i]} ${Math.round(n.x - was[i].x)},${Math.round(n.y - was[i].y)}`).join(" | "));
  console.log("PROBE", ver, name + "+", pinsBefore, "→", await pins(), JSON.stringify((await saved(page)).content.map((c: any) => c.id.slice(0,6) + ":" + c.children.map((n: any) => n.text ?? "$").join("").length)).slice(0, 200));
  await page.evaluate(() => { if (document.querySelector(".notebook-count")?.textContent?.includes("/ 2")) document.querySelector(".editor-canvas")!.scrollTop = 700; });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `../../tmp/ipad/ux/probe-${name}-${ver}.png` });
});
