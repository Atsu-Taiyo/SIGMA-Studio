import { expect, test, type Page } from "@playwright/test";
import type { SigmaDocument } from "@sigma-studio/viewer";
import sampleDocument from "../../examples/editor-react19/src/sample-document.json";
import { bundleViewer, mountViewer, openViewerHost } from "./viewer-page";

/**
 * 左に添字の付く記号 (`{}_{2n}\mathrm{C}_n`) の字間。MathLive は、等号・引き算・分数の後の空きを、左の添字と記号の
 * 間に入れていた (`= ₂ₙ␣C`)。空きは左の添字の前に入り、添字と記号の間は前に何があっても同じになる
 * (`scripts/patch-mathlive.mjs`)。編集画面の確定した式と編集中の式・書き出す PDF・viewer の紙面・流す形で測る。
 */
const raw = String.raw;
const STORAGE_KEY = "sigma-sdk-answer-share-document-v2";
/** 字の幅の丸めを 1/10 以下にするため、式を大きく組んで測る。値はすべて em。 */
const FONT_SIZE = 40;
const TOLERANCE = 0.03;
/** 前に置くもの → 左の添字までの空き。 */
const PREFIXES: Record<string, number> = { "": 0, "=": 5 / 18, "x-": 4 / 18, [raw`\frac{1}{2}`]: 3 / 18, "3": 0, [raw`x\text{通り}`]: 0 };
const SCRIPTS = ["n", "2n", "10", "n+1"];

interface Case { tex: string; symbol: string; script: string; before: number; body?: string }
const cases: Case[] = [
  ...Object.entries(PREFIXES).flatMap(([prefix, before]) => SCRIPTS.map((script) => (
    { tex: raw`${prefix}{}_{${script}}\mathrm{C}_{n}`, symbol: "C", script, before }))),
  // アプリの nCr ボタンは `{}` を前に置かない。
  ...["", "=", "x-"].map((prefix) => ({ tex: raw`${prefix}_{2n}\mathrm{C}_{n}`, symbol: "C", script: "2n", before: PREFIXES[prefix]! })),
  { tex: raw`{}_{2n}\mathrm{C}_{n}+1`, symbol: "C", script: "2n", before: 0, body: "選び方は全部で" },
  ...[[raw`\mathrm{P}`, "P"], [raw`\mathrm{H}`, "H"], [raw`\Pi`, "Π"]].map(([tex, symbol]) => (
    { tex: raw`={}_{5}${tex}_{2}`, symbol: symbol!, script: "5", before: PREFIXES["="]! })),
  { tex: raw`={}^{14}_{6}\mathrm{C}`, symbol: "C", script: "614", before: PREFIXES["="]! },
];
/** 直す前から正しい式: 添字の後の空き (添字の右の余白 0.05em を含む) は変えない。 */
const unchanged = [
  { tex: raw`x=a{}_{1}b`, script: "1", after: 0.05 },
  { tex: raw`\sin{}^{2}x`, script: "2", after: 0.05 + 3 / 18 },
  { tex: raw`\frac{x}{2}{}^{3}y`, script: "3", after: 0.05 + 3 / 18 },
  { tex: raw`={}_{2}+3`, script: "2", after: 0.05 + 5 / 18 },
  { tex: raw`\mathrm{C}_{4}x`, script: "4", after: 0.05 },
];
const formulas = [...cases, ...unchanged.map((entry) => ({ ...entry, body: undefined }))];
const material = {
  ...structuredClone(sampleDocument),
  content: formulas.map(({ tex, body }, index) => ({
    type: "paragraph",
    id: `formula${index}`,
    children: [...(body ? [{ type: "text", text: body }] : []), { type: "mathInline", id: `math${index}`, tex, display: "inline" }],
  })),
  // 見本の図は、測る式に重なる。
  pageLayout: { ...sampleDocument.pageLayout, overlay: undefined, flow: { type: "columns", columnCount: 1, columnGapMm: 10 } },
} as unknown as SigmaDocument;

interface Glyph { char: string; left: number; right: number; inkLeft: number; inkRight: number }

test("scripts to the left of a symbol sit against it, wherever they are drawn", async ({ page }) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(10_000);
  await page.addInitScript(([key, value]) => {
    if (location.hostname === "127.0.0.1") localStorage.setItem(key, value);
  }, [STORAGE_KEY, JSON.stringify(material)] as const);
  await page.goto("/#/editor/calculus-proof");
  await expect(page.locator('[data-sigma-doc-id="formula0"]').first()).toBeVisible({ timeout: 30_000 });
  const readings: Record<string, (Glyph[] | undefined)[]> = {};

  // 編集中の式。開いた式を測ってから閉じる。
  await enlarge(page);
  const editing: (Glyph[] | undefined)[] = [];
  for (const [index, { tex, script }] of formulas.entries()) {
    // 添字の長さの違いは、閉じた式で測る。
    if (["n", "10", "n+1"].includes(script) && tex.includes("{}_")) continue;
    const node = page.locator(`.page-canvas [data-sigma-doc-id="formula${index}"] .inline-math-node`).first();
    await node.click();
    await expect(node.locator("math-field")).toBeFocused();
    [editing[index]] = await readGlyphs(page, [`.page-canvas [data-sigma-doc-id="formula${index}"] math-field`]);
    await page.keyboard.press("Enter");
    await expect(node.locator("math-field")).toHaveCount(0);
  }
  readings["editing"] = editing;
  readings["editor"] = await readAll(page, ".page-canvas");

  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  await page.getByRole("menuitem", { name: "書き出す", exact: true }).hover();
  await page.getByRole("menuitem", { name: "PDFを書き出す", exact: true }).click();
  await expect(page.locator('.preview-drawer .paged-surface[data-paged-surface-state="ready"]')).toBeVisible({ timeout: 30_000 });
  readings["PDF"] = await readAll(page, ".preview-drawer .paged-surface-page");

  const { renderSigmaDocHtml } = await import("@sigma-studio/viewer/server");
  await openViewerHost(page, `<div id="paper"></div><div id="flow">${renderSigmaDocHtml(material).html}</div>`);
  await enlarge(page);
  await page.addScriptTag({ content: await bundleViewer() });
  await mountViewer(page, "paper", material);
  readings["viewer paper"] = await readAll(page, "#paper .print-a4-page");
  readings["viewer flow"] = await readAll(page, "#flow");

  const wrong: string[] = [];
  for (const [surface, drawn] of Object.entries(readings)) {
    const check = (tex: string, what: string, actual: number, expected: number) => {
      if (!(Math.abs(actual - expected) <= TOLERANCE)) wrong.push(`${surface} ${tex}: ${what} ${actual.toFixed(3)}em, expected ${expected.toFixed(3)}em`);
    };
    for (const [index, { tex, symbol, script, before }] of cases.entries()) {
      const glyphs = drawn[index];
      if (!glyphs) continue;
      const at = glyphs.findIndex(({ char }) => char === symbol);
      const scripts = glyphs.slice(at - script.length, at);
      expect(scripts.map(({ char }) => char).join(""), `${surface} ${tex}`).toBe(script);
      check(tex, "script to symbol", glyphs[at]!.left - Math.max(...scripts.map(({ right }) => right)), 0);
      const previous = glyphs.slice(0, at - script.length);
      // 分数の右には、区切りの幅 (0.12em) がある。
      const side = tex.includes(raw`\frac`) ? 0.12 : 0;
      if (previous.length > 0) check(tex, "space before the script", Math.min(...scripts.map(({ left }) => left)) - Math.max(...previous.map(({ right }) => right)), before + side);
      // 見た目 (字の黒いところ) でも、左の字間と右の字間がそろう。
      if (script === "2n") check(tex, "left ink gap against the right one", glyphs[at]!.inkLeft - scripts.at(-1)!.inkRight, glyphs[at + 1]!.inkLeft - glyphs[at]!.inkRight);
    }
    for (const [offset, { tex, script, after }] of unchanged.entries()) {
      const glyphs = drawn[cases.length + offset]!;
      const at = glyphs.findIndex(({ char }, index) => char === script && index > 0 && index < glyphs.length - 1 && (!tex.includes(raw`\frac`) || index > 1));
      check(tex, "space after the script", glyphs[at + 1]!.left - glyphs[at]!.right, after);
    }
  }
  expect(wrong).toEqual([]);
});

async function enlarge(page: Page) {
  await page.addStyleTag({ content: `.inline-math-node { font-size: ${FONT_SIZE}px !important; }` });
}

async function readAll(page: Page, root: string) {
  await page.evaluate(() => document.fonts.ready);
  return readGlyphs(page, formulas.map((_, index) => `${root} [data-sigma-doc-id="formula${index}"] .inline-math-node`));
}

/** 描いた字を文書の順に読む。位置は em (表示の倍率にも依らない)。黒いところの左右は、その書体の字の形から求める。 */
async function readGlyphs(page: Page, selectors: string[]): Promise<Glyph[][]> {
  const read = () => page.evaluate((targets) => targets.map((selector) => {
    const element = document.querySelector(selector);
    if (!element) return [];
    const base = (element.shadowRoot ?? element).querySelector(".ML__base");
    if (!base) return [];
    const canvas = document.createElement("canvas").getContext("2d")!;
    const glyphs: { char: string; left: number; right: number; inkLeft: number; inkRight: number }[] = [];
    const walker = document.createTreeWalker(base, NodeFilter.SHOW_TEXT);
    let em = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const { fontStyle, fontWeight, fontFamily } = getComputedStyle(node.parentElement!);
      canvas.font = `${fontStyle} ${fontWeight} 100px ${fontFamily}`;
      const text = node.textContent!;
      for (let offset = 0; offset < text.length; offset += 1) {
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + 1);
        const { left, right, width } = range.getBoundingClientRect();
        if (width === 0 || !text[offset]!.trim() || text[offset] === "\u200b") continue;
        const ink = canvas.measureText(text[offset]!);
        const scale = width / ink.width;
        // いちばん大きい字の 1em。
        em = Math.max(em, scale * 100);
        glyphs.push({ char: text[offset]!, left, right, inkLeft: left - ink.actualBoundingBoxLeft * scale, inkRight: left + ink.actualBoundingBoxRight * scale });
      }
    }
    return glyphs.map((glyph) => ({ ...glyph, left: glyph.left / em, right: glyph.right / em, inkLeft: glyph.inkLeft / em, inkRight: glyph.inkRight / em }));
  }), selectors);
  let glyphs: Glyph[][] = [];
  let previous = "";
  await expect.poll(async () => {
    glyphs = await read();
    const current = JSON.stringify(glyphs);
    const settled = glyphs.every((formula) => formula.length > 0) && current === previous;
    previous = current;
    return settled;
  }, { intervals: [50, 100, 250], timeout: 10_000 }).toBe(true);
  return glyphs;
}
