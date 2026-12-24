import type { Page } from "@playwright/test";

import type { OverlayShape, SigmaDocument } from "@/features/document";
import { sampleDocument } from "../../src/lib/sample-document";

export const FONT_FILES = /\.(woff2?|ttf|otf)(\?|$)/;
const SENTENCES = [
  "Let us consider the following function on the interval, and find its maximum and minimum values. ",
  "次の関数について、定義域と値域を求め、グラフの概形をかきなさい。",
  "Illustrate with a figure where the tangent line touches the curve, will it still fit? ",
  "ただし、増減と凹凸も調べ、極値があれば求めること。",
  "William filled a little jar with milk, lifting it until it was full to the lid. ",
  "必要ならば微分を用いてよい。",
];

/** 段落ごとに図形が 2 つずつ、別の行に結び付いた 2 段組みの教材。どこで折り返すかは字体で変わる。 */
export function lessonWithTiedFigures({ formulas = true } = {}): SigmaDocument {
  const lesson = structuredClone(sampleDocument);
  lesson.docId = "doc_figures_tie_after_fonts";
  lesson.metadata = { title: "行に結び付いた図形" };
  lesson.content = Array.from({ length: 4 }, (_, index) => ({
    type: "paragraph", id: `p${index}`,
    children: [
      { type: "text", text: `(${index + 1}) ${SENTENCES.join("")}` },
      ...(formulas ? [{ type: "mathInline", id: `m${index}`, tex: "f(x)=\\frac{1}{x^2+1}", display: "inline" }] : []),
      { type: "text", text: ` ${SENTENCES.slice(0, 3).join("")}` },
    ],
  })) as SigmaDocument["content"];
  const box = (block: number, line: number): OverlayShape => ({
    id: `p${block}line${line}`, type: "geo", x: 0, y: 0,
    anchor: { type: "block", blockId: `p${block}`, dx: 230, dy: line * 28, line: { index: line, dy: 2 } },
    props: { w: 46, h: 18, geo: "rectangle", fill: "none", color: "#1133cc", labelColor: "#111111", dash: "solid", size: "m" },
  } as OverlayShape);
  lesson.pageLayout = {
    ...lesson.pageLayout!,
    flow: { type: "columns", columnCount: 2, columnGapMm: 8 },
    overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [1, 2, 3].flatMap((block) => [box(block, 4), box(block, 9)]) } },
  } as SigmaDocument["pageLayout"];
  return lesson;
}

const figures = (saved: SigmaDocument) => saved.pageLayout!.overlay!.overlaySnapshot!.shapes;
export const anchors = (saved: SigmaDocument) => figures(saved).map(({ id, anchor }) => ({ id, anchor }));
export const texts = (saved: SigmaDocument) => saved.content.map((block) => "children" in block
  ? block.children.map((node) => "text" in node ? node.text : `[${node.type}]`).join("") : block.type);

/** どの段落の何行目に、行のどこへ結び付いたか。編集で作った段落の id は毎回違うので、段落は順番で書く。 */
export function ties(saved: SigmaDocument) {
  const order = saved.content.map(({ id }) => id);
  return Object.fromEntries(figures(saved).map(({ id, anchor }) => [id, anchor?.type === "block"
    ? { paragraph: order.indexOf(anchor.blockId), line: anchor.line?.index, dy: anchor.line?.dy, dx: anchor.dx } : anchor?.type]));
}

interface Spot { paragraph: string; offset: number }
/** 文字の番号で選ぶ。画面の座標では、字体が違うと別の文字を指す。 */
export async function selectText(page: Page, from: Spot, to: Spot = from) {
  await page.locator(`.page-flow [data-sigma-doc-id="${from.paragraph}"]`).first().click({ position: { x: 5, y: 8 } });
  await page.evaluate((ends) => {
    const [start, end] = ends.map(({ paragraph, offset }) => {
      const block = document.querySelector(`.page-flow [data-sigma-doc-id="${paragraph}"]`)!;
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, (node) =>
        node.parentElement!.closest(".inline-math-node,[contenteditable=false]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
      let rest = offset, text = walker.nextNode() as Text;
      while (rest > text.length) { rest -= text.length; text = walker.nextNode() as Text; }
      return [text, rest] as const;
    });
    window.getSelection()!.setBaseAndExtent(...start, ...end);
  }, [from, to]);
  await page.waitForTimeout(100);
}

/** 図形の結び付いた行より前に 40 字ほど足す。図形の文字は後ろの行へ送られる。 */
export async function insertWordsBeforeFigures(page: Page) {
  await selectText(page, { paragraph: "p2", offset: 4 });
  await page.keyboard.insertText("illicit filling, still tilting it, will ");
}

/** 図形の結び付いた段落を途中で分ける。後ろの図形の文字は新しい段落へ移る。 */
export async function splitParagraphOfFigures(page: Page) {
  await selectText(page, { paragraph: "p2", offset: 190 });
  await page.keyboard.press("Enter");
}
