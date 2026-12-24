import { expect, type Page } from "@playwright/test";

import { createBoxBlock } from "@/lib/box-blocks";
import { normalizePageLayout } from "@/lib/page-layout";
import { sampleDocument } from "@/lib/sample-document";
import type { SigmaDocument } from "@/types/sigma-doc";

/**
 * 同じ2点の間を両方の向きで選び、選ばれた範囲・カードの位置・画面の絵が同じことを確かめる道具。
 * ブラウザ (`tests/e2e/selection-direction.spec.ts`) と Electron
 * (`tests/electron/selection-direction.spec.ts`) が同じ教材と同じ組み合わせを使う。
 */

type Content = SigmaDocument["content"];

const text = (value: string) => ({ type: "text" as const, text: value });
const math = (id: string, tex: string) => ({ type: "mathInline" as const, id, tex, display: "inline" as const });
const paragraph = (id: string, ...children: Array<ReturnType<typeof text> | ReturnType<typeof math>>) => (
  { type: "paragraph" as const, id, children }
);
const line = (id: string) => paragraph(id, text(`${id}の本文です。`));

function material(docId: string, content: Content, columnCount = 1): SigmaDocument {
  const document = structuredClone(sampleDocument) as SigmaDocument;
  document.docId = docId;
  document.metadata = { title: "選ぶ向きの確認" };
  document.comments = [];
  document.content = content;
  const layout = normalizePageLayout(document.pageLayout);
  layout.flow = { type: "columns", columnCount, columnGapMm: 8 };
  layout.overlay = undefined;
  document.pageLayout = layout;
  return document;
}

/** 数式・空行・見出し・リスト・枠・問題と、次のページへ続く本文。 */
export function createMixedMaterial(): SigmaDocument {
  return material("selection_direction_mixed", [
    paragraph("long", text("これは一段落目の本文です。行の折り返しが起きるように、すこし長めの文章を入れておきます。選択の向きによって違いが出るかどうかを見るための文章です。")),
    paragraph("formula", text("数式 "), math("formula_x", "x^2+1"), text(" を含む段落。")),
    paragraph("blank"),
    paragraph("formulas", math("formula_y", "y=3"), text(" から始まり "), math("formula_z", "z=4")),
    { type: "heading", id: "heading", level: 2, children: [text("見出し")] },
    { type: "list", id: "list", listType: "bullet", items: [
      { type: "listItem", id: "item_1", children: [text("項目いち")] },
      { type: "listItem", id: "item_2", children: [text("項目に")] },
    ] },
    paragraph("before_box", text("枠の前の段落です。")),
    { ...createBoxBlock("fancybox", "枠の題", { id: "box" }), blocks: [
      paragraph("in_box_1", text("枠の中の一行目です。")),
      paragraph("in_box_2", text("枠の中の二行目です。")),
    ] },
    paragraph("after_box", text("枠の後の段落です。")),
    { type: "problem", id: "problem", tags: [], lead: [], hints: [],
      prompt: [paragraph("prompt_1", text("問題文の一行目。")), paragraph("prompt_2", text("問題文の二行目。"))],
      solution: [paragraph("solution", text("解答の一行目。"))] },
    paragraph("after_problem", text("問題の後の段落です。")),
    ...Array.from({ length: 30 }, (_, index) => line(`tail_${index}`)),
  ]);
}

/** ページの境目をまたぐ枠。 */
export function createSplitBoxMaterial(): SigmaDocument {
  return material("selection_direction_split_box", [
    ...Array.from({ length: 24 }, (_, index) => line(`above_${index}`)),
    { ...createBoxBlock("fancybox", "題", { id: "split_box" }), blocks: Array.from({ length: 16 }, (_, index) => line(`boxed_${index}`)) },
    line("below_0"), line("below_1"), line("below_2"),
  ]);
}

/** 2段組のページ。 */
export function createColumnMaterial(): SigmaDocument {
  return material("selection_direction_columns", Array.from({ length: 50 }, (_, index) => line(`col_${index}`)), 2);
}

export interface SelectionPoint {
  block: string;
  /**
   * 数字は行の左端からの px。`left` / `right` は用紙の左右の余白、`above` / `below` はブロックの
   * すぐ上・下の何も無いところ、`math` は最初の数式の左半分、`mathEnd` は右半分。
   */
  at: number | "left" | "right" | "above" | "below" | "math" | "mathEnd";
  /** 折り返した段落の何行目か (0 始まり)。 */
  row?: number;
}

export interface SelectionCase {
  name: string;
  /** 文書の前のほうの点と、後ろのほうの点。 */
  from: SelectionPoint;
  to: SelectionPoint;
  /** 選ばれる文字。数式は ∑、ブロックの境目は | で表す。省くと空でないことだけを見る。 */
  text?: string;
}

const inText = (block: string, at = 60): SelectionPoint => ({ block, at });
const inMargin = (block: string, at: "left" | "right", row?: number): SelectionPoint => ({ block, at, row });

export const MIXED_CASES: SelectionCase[] = [
  { name: "1つの段落の中", from: inText("long", 50), to: inText("long", 210) },
  { name: "折り返した行をまたぐ", from: inText("long", 50), to: { block: "long", at: 290, row: 1 } },
  { name: "左の余白と文字", from: inMargin("long", "left"), to: inText("long", 210) },
  { name: "文字と右の余白", from: inText("long", 210), to: inMargin("long", "right") },
  { name: "左の余白と右の余白", from: inMargin("long", "left"), to: inMargin("long", "right", 1) },
  { name: "左の余白と、空行と数式の先の右の余白", from: inMargin("blank", "left"), to: inMargin("heading", "right"), text: "|∑ から始まり ∑|見出し" },
  { name: "本文の上の余白と文字", from: { block: "long", at: "above" }, to: inText("formulas", 100) },
  { name: "段落の間と見出し", from: { block: "formula", at: "below" }, to: inText("heading", 30) },
  { name: "文字と数式の左半分", from: inText("formula", 2), to: { block: "formula", at: "math" }, text: "数式 ∑" },
  { name: "文字と数式の右半分", from: inText("formula", 2), to: { block: "formula", at: "mathEnd" }, text: "数式 ∑" },
  { name: "数式の左半分と文字", from: { block: "formula", at: "math" }, to: inText("formula", 165), text: "∑ を含む段落" },
  { name: "数式の右半分と文字", from: { block: "formula", at: "mathEnd" }, to: inText("formula", 165), text: "∑ を含む段落" },
  { name: "段落とリスト", from: inText("item_1", 34), to: inText("before_box", 66), text: "いち|項目に|枠の前の" },
  { name: "枠の前と枠の中", from: inText("before_box", 66), to: inText("in_box_2", 66), text: "段落です。|枠の題|枠の中の一行目です。|枠の中の" },
  { name: "枠をまたぐ左右の余白", from: inMargin("before_box", "left"), to: inMargin("after_box", "right"), text: "枠の前の段落です。|枠の題|枠の中の一行目です。|枠の中の二行目です。|枠の後の段落です。" },
  { name: "枠の中の左右の余白", from: inMargin("in_box_1", "left"), to: inMargin("in_box_2", "right"), text: "枠の中の一行目です。|枠の中の二行目です。" },
  { name: "枠の中と枠の後", from: inText("in_box_2", 66), to: inText("after_box", 66), text: "二行目です。|枠の後の" },
  { name: "段落と問題文", from: inText("after_box", 66), to: inText("prompt_1", 66), text: "段落です。 + 問題文の" },
  { name: "問題文と解答", from: inText("prompt_1", 66), to: inText("solution", 50), text: "一行目。|問題文の二行目。 + 解答の" },
  { name: "問題をまるごとまたぐ", from: inText("after_box", 66), to: inText("after_problem", 66), text: "段落です。 + 問題文の一行目。|問題文の二行目。 + 解答の一行目。 + 問題の後" },
  { name: "問題文の左右の余白", from: inMargin("prompt_1", "left"), to: inMargin("prompt_2", "right"), text: "問題文の一行目。|問題文の二行目。" },
];

export const PAGE_CASES: SelectionCase[] = [
  { name: "ページをまたぐ", from: inText("tail_7"), to: inText("tail_14") },
  { name: "本文と、最後の段落の下の余白", from: inText("tail_26"), to: { block: "tail_29", at: "below" } },
];

export const SPLIT_BOX_CASES: SelectionCase[] = [
  { name: "枠の前と、枠の前半", from: inText("above_22"), to: inText("boxed_2") },
  { name: "枠の前と、次のページの枠の続き", from: inText("above_23"), to: inText("boxed_12") },
  { name: "枠の前半と続き", from: inText("boxed_2"), to: inText("boxed_13") },
  { name: "枠の前半と、枠の後", from: inText("boxed_2"), to: inText("below_1") },
  { name: "枠の続きと、枠の後", from: inText("boxed_13"), to: inText("below_1") },
  { name: "枠をまるごとまたぐ", from: inText("above_22"), to: inText("below_1") },
];

export const COLUMN_CASES: SelectionCase[] = [
  { name: "同じ段の中", from: inText("col_2"), to: inText("col_5") },
  { name: "段をまたぐ", from: inText("col_25"), to: inText("col_40") },
];

export async function waitForMaterial(page: Page, lastBlockId: string): Promise<void> {
  await page.locator(".startup-splash").waitFor({ state: "hidden", timeout: 60_000 });
  await page.locator(`.page-flow [data-sigma-doc-id="${lastBlockId}"]`).first().waitFor({ timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  // 教材を開いた後の段階的な組み直しが落ち着くまで待つ。
  let previous = "";
  await expect.poll(async () => {
    const current = await page.evaluate(() => JSON.stringify(Array.from(
      document.querySelectorAll(".page-flow [data-sigma-doc-id]"),
      (element) => Math.round(element.getBoundingClientRect().top),
    )));
    const settled = current === previous;
    previous = current;
    return settled;
  }, { intervals: [500], timeout: 30_000 }).toBe(true);
}

/** 2点の間が画面に入るよう、紙面を動かす。 */
export async function showBlock(page: Page, blockId: string): Promise<void> {
  await page.evaluate((id) => {
    document.querySelector(`.page-flow [data-sigma-doc-id="${id}"]`)?.scrollIntoView({ block: "center" });
  }, blockId);
  await page.waitForTimeout(600);
}

export async function pointOf(page: Page, point: SelectionPoint): Promise<{ x: number; y: number }> {
  return page.evaluate((target) => {
    // 枠の続きは正本と複製の2か所に描かれる。実際に押せるほうを使う。
    const candidates = Array.from(document.querySelectorAll<HTMLElement>(`.page-flow [data-sigma-doc-id="${target.block}"]`));
    const element = candidates.find((candidate) => {
      const rect = candidate.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + 4, rect.top + rect.height / 2);
      return hit !== null && (candidate.contains(hit) || hit.contains(candidate));
    }) ?? candidates[0];
    if (!element) throw new Error(`${target.block} が画面に無い`);
    const rect = element.getBoundingClientRect();
    const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight) || rect.height;
    const rows = Math.max(1, Math.round(rect.height / lineHeight));
    const y = rect.top + (rect.height / rows) * ((target.row ?? 0) + 0.5);
    const flow = document.querySelector(".page-flow")!.getBoundingClientRect();
    const flowText = Array.from(document.querySelectorAll<HTMLElement>(".page-flow > * > .text-flow-shell"))[0]!.getBoundingClientRect();
    switch (target.at) {
      case "left": return { x: flowText.left - 40, y };
      case "right": return { x: Math.min(flowText.right + 40, flow.right + 60), y };
      case "above": return { x: rect.left + 60, y: rect.top - 25 };
      case "below": return { x: rect.left + 60, y: rect.bottom + (element.closest("[data-sigma-doc-id='formula']") ? 1 : 80) };
      case "math":
      case "mathEnd": {
        const formula = element.querySelector(".inline-math-node")!.getBoundingClientRect();
        return { x: formula.left + formula.width * (target.at === "math" ? 0.25 : 0.75), y: formula.top + formula.height / 2 };
      }
      default: return { x: rect.left + target.at, y };
    }
  }, point);
}

/**
 * 2点を画面に入れてから、その座標を返す。窓は画面より大きくできず (macOS の CI は 1024×645)、外の点は
 * 押せないので、どちらかが紙面の見えている範囲の外なら、2点の真ん中が中央に来るよう紙面を動かす。
 * 端から 30px ほどの所までドラッグすると、その行を見せるために紙面が動き、2つの向きで絵が変わる。端からは離す。
 */
export async function showPoints(page: Page, from: SelectionPoint, to: SelectionPoint) {
  for (let attempt = 0; ; attempt += 1) {
    const points = { from: await pointOf(page, from), to: await pointOf(page, to) };
    const view = await page.locator(".editor-canvas").first().boundingBox();
    if (!view) throw new Error("紙面が画面に無い");
    const inside = [points.from, points.to].every(({ y }) => y >= view.y + 32 && y <= view.y + view.height - 32);
    if (inside) return points;
    // 画面の外のブロックは、見えてから描き直されて位置が変わることがある。動かした後にもう一度測る。
    if (attempt === 3) throw new Error(`${from.block} と ${to.block} の2点が、高さ ${view.height}px の紙面に入らない`);
    await page.locator(".editor-canvas").first().evaluate((canvas, offset) => { canvas.scrollTop += offset; },
      (points.from.y + points.to.y) / 2 - (view.y + view.height / 2));
    await page.waitForTimeout(600);
  }
}

export interface SelectionReading {
  /** 編集面ごとの範囲を文書順に並べたもの。数式は ∑、ブロックの境目は |。 */
  text: string;
  /** 向き。`>` はキャレットが後ろ、`<` は前。 */
  direction: string;
  card: string;
}

/** 正本の編集面が持つ選択を読む (枠の続きの複製は同じ範囲の写しなので数えない)。 */
export async function readSelection(page: Page): Promise<SelectionReading> {
  return page.evaluate(() => {
    interface EditorState {
      selection: { from: number; to: number; anchor: number; head: number };
      doc: { textBetween(from: number, to: number, block: string, leaf: string): string };
    }
    const surfaces = Array.from(document.querySelectorAll<HTMLElement & { editor?: { state: EditorState } }>(".page-flow .ProseMirror"));
    const originals = surfaces.filter((surface) => surface.editor && !surface.closest(".editor-box-fragment-viewport"));
    const spanning = originals.filter((surface) => surface.hasAttribute("data-text-run-span") || surface.hasAttribute("data-box-fragment-span"));
    const owners = spanning.length > 0 ? spanning : originals.filter((surface) => surface === document.activeElement);
    const selections = owners.map((surface) => surface.editor!.state);
    const text = selections
      .map(({ doc, selection }) => doc.textBetween(selection.from, selection.to, "|", "∑"))
      .filter((part) => part.length > 0)
      .join(" + ");
    const ranged = selections.filter(({ selection }) => selection.from !== selection.to);
    const card = document.querySelector(".selection-action-popover")?.getBoundingClientRect();
    return {
      text,
      direction: ranged.some(({ selection }) => selection.head < selection.anchor) ? "<" : ranged.length > 0 ? ">" : "",
      card: card ? `${Math.round(card.left)},${Math.round(card.top)}` : "",
    };
  });
}

export async function dragBetween(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 14 });
  await page.mouse.up();
}

/**
 * 紙面の絵。既定の撮り方は選択を畳むことがあるので `caret: "initial"` で撮る。
 * カード (位置は別に比べる) と Next.js の開発用の印は、下の選択の色が見えるように隠す。
 */
async function photographPage(page: Page): Promise<string> {
  const viewport = await page.locator(".editor-canvas").first().boundingBox();
  if (!viewport) throw new Error("紙面が画面に無い");
  const image = await page.screenshot({
    caret: "initial",
    clip: viewport,
    style: ".selection-action-popover, nextjs-portal { visibility: hidden !important; }",
  });
  return `data:image/png;base64,${image.toString("base64")}`;
}

async function countDifferentPixels(page: Page, left: string, right: string): Promise<number> {
  return page.evaluate(async ([first, second]) => {
    const read = async (source: string) => {
      const image = new Image();
      image.src = source;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, canvas.width, canvas.height).data;
    };
    const [a, b] = [await read(first!), await read(second!)];
    if (a.length !== b.length) return Number.POSITIVE_INFINITY;
    let different = 0;
    for (let index = 0; index < a.length; index += 4) {
      if (Math.max(Math.abs(a[index]! - b[index]!), Math.abs(a[index + 1]! - b[index + 1]!), Math.abs(a[index + 2]! - b[index + 2]!)) > 24) different += 1;
    }
    return different;
  }, [left, right]);
}

async function selectAndRead(page: Page, start: { x: number; y: number }, end: { x: number; y: number }) {
  await dragBetween(page, start, end);
  // ポインタを紙面の外へ出し、マウスの位置で変わる表示 (つまみ・挿入の印) を絵に入れない。
  await page.mouse.move(700, 4);
  await page.waitForTimeout(450);
  return { ...await readSelection(page), picture: await photographPage(page) };
}

/** 選ぶ前の状態をそろえる。カードに隠れていない段落の頭を押して、キャレットだけにする。数式で始まる段落は、押すと数式が選ばれるので使わない。 */
export async function clearSelection(page: Page): Promise<void> {
  const caret = await page.evaluate(() => {
    for (const element of document.querySelectorAll<HTMLElement>(".page-flow p[data-sigma-doc-id]")) {
      const rect = element.getBoundingClientRect();
      const formula = element.querySelector(".inline-math-node")?.getBoundingClientRect();
      if (formula && formula.left < rect.left + 4) continue;
      const point = { x: rect.left + 1, y: rect.top + 8 };
      const hit = document.elementFromPoint(point.x, point.y);
      if (hit && element.contains(hit) && !hit.closest(".inline-math-node")) return point;
    }
    throw new Error("押せる段落が画面に無い");
  });
  await page.mouse.click(caret.x, caret.y);
  await expect(page.locator(".selection-action-popover")).toHaveCount(0);
  // 次に押す所が近くても、ダブルクリックと数えられないようにする。
  await page.waitForTimeout(550);
}

/** 2点を両方の向きでドラッグし、結果が同じことを確かめる。 */
export async function expectSameInBothDirections(page: Page, selection: SelectionCase): Promise<void> {
  const { from, to } = await showPoints(page, selection.from, selection.to);
  await clearSelection(page);
  const forward = await selectAndRead(page, from, to);
  await clearSelection(page);
  const backward = await selectAndRead(page, to, from);

  expect.soft(forward.text, `${selection.name}: 前から後ろへ選んだ文字`).not.toBe("");
  if (selection.text !== undefined) {
    expect.soft(forward.text, `${selection.name}: 前から後ろへ選んだ文字`).toBe(selection.text);
  }
  expect.soft(backward.text, `${selection.name}: 後ろから前へ選んだ文字`).toBe(forward.text);
  expect.soft(forward.direction, `${selection.name}: 前から後ろへ選んだキャレットの端`).toBe(">");
  expect.soft(backward.direction, `${selection.name}: 後ろから前へ選んだキャレットの端`).toBe("<");
  expect.soft(forward.card, `${selection.name}: カードが出る`).not.toBe("");
  expect.soft(backward.card, `${selection.name}: カードの位置`).toBe(forward.card);
  expect.soft(await countDifferentPixels(page, forward.picture, backward.picture), `${selection.name}: 画面の違う点の数`).toBeLessThan(60);
}

/** 選んだ後にする操作。どちらの向きで選んでも、同じ結果になるはずのもの。 */
export const FOLLOW_UPS: Array<{ name: string; run: (page: Page) => Promise<string> }> = [
  { name: "コピー", run: copySelection },
  { name: "削除", run: async (page) => { await page.keyboard.press("Backspace"); return readBody(page); } },
  { name: "文字の入力", run: async (page) => { await page.keyboard.type("AB"); return readBody(page); } },
  { name: "日本語の変換", run: composeJapanese },
];

/** 選ぶ範囲。1つの面の中、面をまたぐ (問題文と解答)、問題をまるごとまたぐもの。 */
export const FOLLOW_UP_CASES: SelectionCase[] = [
  { name: "余白から余白", from: inMargin("formula", "left"), to: inMargin("heading", "right") },
  { name: "段落から問題文", from: inText("after_box", 66), to: inText("prompt_1", 66) },
  { name: "問題をまたぐ", from: inText("after_box", 66), to: inText("after_problem", 66) },
];

/**
 * 正本の編集面の中身を、面ごとに並べたもの。面をまたぐ操作が最後の面へ届くまでの時間は機械の速さで変わるので、
 * 0.4秒変わらなくなってから読む。
 */
export async function readBody(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const read = () => Array.from(
      document.querySelectorAll<HTMLElement & { editor?: { state: { doc: { content: { size: number }; textBetween(from: number, to: number, block: string, leaf: string): string } } } }>(".page-flow .ProseMirror"),
    ).filter((surface) => surface.editor && !surface.closest(".editor-box-fragment-viewport"))
      .map((surface) => surface.editor!.state.doc)
      .map((doc) => doc.textBetween(0, doc.content.size, "|", "∑"))
      .join(" + ");
    let body = read();
    let steadySince = performance.now();
    while (performance.now() - steadySince < 400) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const next = read();
      if (next === body) continue;
      body = next;
      steadySince = performance.now();
    }
    return body;
  });
}

async function copySelection(page: Page): Promise<string> {
  return page.evaluate(() => {
    const data = new DataTransfer();
    const event = new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(event);
    return `${data.getData("text/plain")}\n---\n${data.getData("text/html").replace(/<!--[\s\S]*?-->/g, "")}`;
  });
}

/** 本物の IME と同じ順で、読みを打ってから漢字を確定する。 */
async function composeJapanese(page: Page): Promise<string> {
  const session = await page.context().newCDPSession(page);
  for (const reading of ["に", "にほ", "にほん"]) {
    await session.send("Input.imeSetComposition", { text: reading, selectionStart: reading.length, selectionEnd: reading.length });
    await page.waitForTimeout(60);
  }
  await session.send("Input.insertText", { text: "日本" });
  await session.detach();
  return readBody(page);
}

/** 総当たりに使う、ページの切れ目をまたぐもの。 */
export type SplitKind = "box" | "problem" | "paragraph";

/**
 * 低い用紙の教材。1024×645 の窓でも、ページの切れ目の上下 (2段なら両方の段) が1画面に入る。
 * `at` はブロックごとに変わる文字にして、選ばれた文字から端の行が分かるようにする。
 */
export function createMarginMaterial(kind: SplitKind, columnCount: number): SigmaDocument {
  const rows = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => line(`${prefix}_${index}`));
  const split: Content = kind === "box"
    ? [{ ...createBoxBlock("fancybox", "題", { id: "split" }), blocks: rows("in", 6) }]
    : kind === "problem"
      ? [{ type: "problem", id: "split", tags: [], lead: [], hints: [], prompt: rows("in", 4), solution: rows("sol", 3) }]
      : [paragraph("in_0", text(Array.from({ length: 7 }, (_, index) => `in_0の${index}行目です。`).join("\n")))];
  const document = material(`selection_margins_${kind}_${columnCount}`, [
    ...rows("above", columnCount === 1 ? 2 : 7), ...split, ...rows("below", 4),
  ], columnCount);
  Object.assign(document.pageLayout!, {
    preset: "custom", orientation: "portrait",
    pageSize: { widthMm: 180, heightMm: 62 }, marginsMm: { top: 10, right: 14, bottom: 10, left: 14 },
  });
  return document;
}

interface NamedPoint { name: string; x: number; y: number }

/** 1枚目と2枚目の用紙の境目を画面の中央に置き、その周りの余白・間・枠の空きと、文字の上の点を集める。 */
async function marginPoints(page: Page): Promise<{ margins: NamedPoint[]; texts: NamedPoint[] }> {
  await page.evaluate(() => {
    const canvas = document.querySelector(".editor-canvas")!;
    const view = canvas.getBoundingClientRect();
    const [first, second] = Array.from(document.querySelectorAll(".a4-page-sheet"), (sheet) => sheet.getBoundingClientRect());
    canvas.scrollTop += (first!.bottom + second!.top) / 2 - (view.top + view.height / 2);
  });
  await page.waitForTimeout(600);
  return page.evaluate(() => {
    const view = document.querySelector(".editor-canvas")!.getBoundingClientRect();
    const [first, second] = Array.from(document.querySelectorAll(".a4-page-sheet"), (sheet) => sheet.getBoundingClientRect());
    const columns = Array.from(new Map(Array.from(document.querySelectorAll(".page-flow p[data-sigma-doc-id]"), (element) => {
      const rect = element.getBoundingClientRect();
      return [Math.round(rect.left / 40), rect] as const;
    })).values()).filter((rect) => rect.width > 100).sort((a, b) => a.left - b.left);
    const left = columns[0]!.left;
    const lastLeft = columns.at(-1)!.left;
    const right = columns.at(-1)!.right;
    const xs: Array<[string, number]> = [
      ["左の外", left - 32], ["文字の列", left + 60], ["行の右の空き", Math.min(columns[0]!.right, right) - 30], ["右の外", right + 32],
      ...(lastLeft - left > 100 ? [["段の間", lastLeft - 18], ["右の段の文字の列", lastLeft + 60]] as Array<[string, number]> : []),
    ];
    const ys: Array<[string, number]> = [
      ["1枚目の行", first!.bottom - 75], ["1枚目の行の間", first!.bottom - 60], ["1枚目の下の余白", first!.bottom - 12],
      ["用紙の間", (first!.bottom + second!.top) / 2],
      ["2枚目の上の余白", second!.top + 12], ["2枚目の行", second!.top + 62], ["2枚目の行の間", second!.top + 77],
      ["2枚目の下の余白", second!.bottom - 12],
    ];
    const inView = (y: number) => y > view.top + 36 && y < view.bottom - 36;
    const margins = ys.filter(([, y]) => inView(y)).flatMap(([row, y]) => xs.map(([column, x]) => ({ name: `${row}・${column}`, x, y })));
    const texts = Array.from(document.querySelectorAll<HTMLElement>(".page-flow p[data-sigma-doc-id]")).flatMap((element) => {
      const rect = element.getBoundingClientRect();
      const point = { x: rect.left + 40, y: rect.top + 14 };
      const hit = document.elementFromPoint(point.x, point.y);
      return inView(point.y) && hit && element.contains(hit) ? [{ name: `${element.dataset.sigmaDocId}の文字`, ...point }] : [];
    });
    return { margins, texts };
  });
}

/**
 * 余白の点と文字の点、余白どうしの組を両方の向きで選び、違った組を返す。
 * 余白どうしは全部だと多すぎるので、どの点も何度か端になるように間隔をあけて選ぶ。
 */
export async function findDirectionDifferences(page: Page): Promise<{ checked: number; differences: string[] }> {
  const { margins, texts } = await marginPoints(page);
  // 余白に重なる操作部品 (前の選択のカード、つまみ、問題のボタンと見出し、用紙の上の余白の定規) は、押すとその操作になる。
  // 選ぶ向きを比べたいのは下の余白なので、どれも素通りさせる。
  await page.addStyleTag({ content: [
    ".selection-action-popover, [class*='page-block-'], .page-flow button, .problem-area-side-note > span, .page-margin-ruler",
    "{ visibility: hidden !important; pointer-events: none !important; }",
  ].join(" ") });
  const anchors = [texts[0], texts[Math.floor(texts.length / 2)], texts.at(-1)].filter((point) => point !== undefined);
  const pairs = [
    ...margins.flatMap((margin) => anchors.map((anchor) => [margin, anchor] as const)),
    ...margins.flatMap((margin, index) => [7, 16].flatMap((step) => margins[index + step] ? [[margin, margins[index + step]!] as const] : [])),
  ];
  // 余白を素早く2度押すと、余白の幅を変える操作 (ダブルタップ) になる。近い所を続けて押すときは間をあける。
  let lastPress = { x: Number.NaN, y: Number.NaN };
  const select = async (from: NamedPoint, to: NamedPoint) => {
    if (Math.hypot(from.x - lastPress.x, from.y - lastPress.y) < 40) await page.waitForTimeout(500);
    lastPress = from;
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
    return (await readSelection(page)).text;
  };
  const differences: string[] = [];
  for (const [first, second] of pairs) {
    const forward = await select(first, second);
    const backward = await select(second, first);
    if (forward !== backward) differences.push(`${first.name} → ${second.name}: 「${forward}」 / 逆向き 「${backward}」`);
  }
  return { checked: pairs.length, differences };
}
