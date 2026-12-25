import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { button, LONG, openTransfer, sample, text } from "./notebook";
import { openInApp } from "./fixtures";

/** The app copies one page after the other out of the preview, shows it alone and photographs it. These are its own scripts. */
const swift = readFileSync(path.join(__dirname, "../../Notebook/Output.swift"), "utf8");
const run = (page: Page, name: "setup" | "show", values: object) => page.evaluate(
  `(async ({ ${Object.keys(values).join(", ")} }) => {${swift.split(`let ${name} = """`)[1].split('"""')[0]}})(${JSON.stringify(values)})`);
/** What is written and drawn on a page, and where. */
const written = (page: Page, sheet: string, at = 0) => page.evaluate(([sheet, at]) => {
  const paper = document.querySelectorAll<HTMLElement>(sheet)[at], { x, y, width, height } = paper.getBoundingClientRect(), scale = width / paper.offsetWidth;
  const walker = document.createTreeWalker(paper, NodeFilter.SHOW_TEXT), range = document.createRange(), all: { what: string; x: number; y: number }[] = [];
  const add = (what: string, at: DOMRect) => { if (at.width && at.y + at.height > y && at.y < y + height) all.push({ what, x: (at.x - x) / scale, y: (at.y - y) / scale }); };
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    range.selectNodeContents(node);
    if (node.textContent!.trim() && getComputedStyle(node.parentElement!).visibility === "visible") add(node.textContent!.slice(0, 8), range.getBoundingClientRect());
  }
  for (const shape of paper.querySelectorAll("[data-overlay-shape-id]")) add(shape.getAttribute("data-overlay-shape-id")!, shape.getBoundingClientRect());
  return all;
}, [sheet, at] as const);

/** What the page tells the app of the pages it is to copy (`pdf-output.ts`). */
interface Asked { surface: string; revision: number; name: string }
const running = (id: string, words: string) => ({ enabled: true, heightMm: 8, offsetMm: 5, showOnFirstPage: true, blocks: [text(id, words)] });
const note = () => {
  const doc = sample([text("first", "はじめの行"), ...Array.from({ length: 24 }, (_, i) => text("p" + i, LONG))], [{ id: "box", type: "geo", x: 300, y: 500, rotation: 0,
    props: { geo: "rectangle", w: 120, h: 80, fill: "none", color: "#1f2937", labelColor: "#1f2937", dash: "solid", size: "m" } }]);
  Object.assign(doc.pageLayout!, { header: running("head", "見出しの帯"), footer: running("foot", "{page} / {total} ページ") });
  return doc;
};

for (const [name, sheets, start] of [
  ["PDFに出力する紙", ".preview-drawer", async (page: Page, asked: Asked[]) => {
    const dialog = await openTransfer(page, "出力する");
    await dialog.getByRole("button", { name: "出力する", exact: true }).tap();
    await expect.poll(() => asked.length, { timeout: 15_000 }).toBe(1);
    // The paper stays until the app has the pages, under the name which the note has in the library.
    await expect(dialog.getByRole("button", { name: "出力しています" })).toBeDisabled();
    const { surface, revision, name } = asked[0];
    expect(name).toBe("速さ.pdf");
    return { surface, revision };
  }],
  ["選んだ紙の画像", ".notebook-page-output", async (page: Page) => {
    await button(page, "ページ一覧").tap();
    await button(page, "選ぶ").tap();
    await button(page, "1 ページ").tap();
    await button(page, "画像").tap();
    const output = () => page.evaluate(() => window.tablet.sent.find(m => m.action === "pageOutput")?.output as { surface: string; revision: number } | undefined);
    await expect.poll(output, { timeout: 15_000 }).toBeTruthy();
    const { surface, revision } = (await output())!;
    return { surface, revision };
  }],
] as const) {
  test(`${name}は、アプリが写し取っても、見えているとおりの所にある`, async ({ page }) => {
    const asked: Asked[] = [];
    await openInApp(page, note(), [], message => message.method === "pdf" ? new Promise(() => { asked.push(message as unknown as Asked); }) : { configured: false, user: null });
    const which = await start(page, asked), of = `${sheets} [data-paged-surface-state=ready] .paged-surface-page`;
    await expect(page.locator(of)).toHaveCount(2);
    const [count, width] = await run(page, "setup", which) as number[];
    expect([count, width]).toEqual([2, 794]);
    for (const index of [0, 1]) {
      const before = await written(page, of, index);
      expect(before.map(one => one.what)).toEqual(expect.arrayContaining(["見出しの帯", `${index + 1}`, ...index ? [] : ["はじめの行", "box"]]));
      await run(page, "show", { index, scale: 1 });
      const after = await written(page, "#sigma-output-page .paged-surface-page");
      expect(after.map(one => one.what)).toEqual(before.map(one => one.what));
      for (const [i, one] of after.entries()) expect(Math.hypot(one.x - before[i].x, one.y - before[i].y), one.what).toBeLessThan(1.5);
    }
  });
}
