import type { Editor } from "@tiptap/core";

import type { TextRunPointerHit } from "@/components/editor/page-canvas/text-run-selection";
import { flowUnitPieces } from "@/components/editor/page-canvas/visible-block-pieces";
import { visibleBlockClientRect } from "@/components/editor/page-canvas/visible-block-rect";

import { fragmentReplicasOf } from "./box-fragment-selection";
import { getCaretSurface, type CaretSurfaceHandle } from "./caret-router";
import { getCaretZoomScale } from "./caret-scroll";
import { localColumnAtPoint, localColumnForCaret } from "./local-column-dom";
import { posAtClientPoint } from "./pos-at-client-point";
import type { TextRunEditorHandle } from "./text-run-span";

interface DrawnRect {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** 画面に描かれているブロックの帯 1 つ。ページ・段をまたぐ枠は、帯ごとに分ける。 */
interface DrawnBlock {
  handle: TextRunEditorHandle;
  /** 実際に描いている面。枠の続きなら複製、それ以外は本文の面。 */
  editor: Editor;
  element: HTMLElement;
  /** 見えている範囲。切り取られて隠れた行はここに入らない。 */
  rect: DrawnRect;
}

/** 見えている行。文字の無い段落は、段落そのものを 1 行と数える。 */
interface DrawnLine {
  block: DrawnBlock;
  /** 行のある段落。 */
  element: HTMLElement;
  /** 行のある段落の左右の端と、行の上下の端。 */
  rect: DrawnRect;
}

export interface TextRunPointerTarget extends TextRunPointerHit {
  handle: TextRunEditorHandle;
  /** 実際に描いている面 (枠の続きなら複製)。 */
  editor: Editor;
}

/**
 * 画面の点を本文の位置へ直す唯一の入口。押した所も動かした先も必ずここを通すので、同じ点は
 * どちらの端になっても同じ所を指す。
 *
 * 点が文字の上に無いとき (用紙の余白・ページや段の間・枠の空き) は、いちばん近い、見えている行の
 * 同じ高さへ寄せる。切り取られた枠の下には隠れた行の配置が残っているので、要素の矩形やブラウザの
 * 当たり判定ではなく、描かれている帯の中の行だけを候補にする。
 */
export function textRunTargetAtPoint(
  runEditors: readonly TextRunEditorHandle[],
  x: number,
  y: number,
): TextRunPointerTarget | null {
  const line = nearestDrawnLine(runEditors, x, y);
  if (!line) return null;
  const { block } = line;
  const inLine = nearestPointInLine(line, x, y);
  // 行の左右から寄せた点が数式に重なっても、指したのは行の端。
  const drawn = hitRangeAtPoint(block.editor, inLine.x, inLine.y, inLine.x === x);
  const hit = drawn && toOwnerRange(block, drawn);
  return hit ? { unitId: block.handle.unitId, handle: block.handle, editor: block.editor, ...hit } : null;
}

/**
 * 文字の無い所の点を、見えている一番近い行に直す。先にブロック、次にその中の行を選ぶ。
 *
 * - ブロック: 点の真上か真下にあるブロック (同じ用紙の中) があれば、縦に一番近いもの。段組みの短い段の下の
 *   空きは、隣の段ではなくその段の最後の行になる。無ければ (左右の余白・段の間) 一番近いもの。問題の領域は、
 *   枠の余白まで含めて先に 1 つのブロックとして選び、その中でもう一度選ぶ。
 * - 行: 同じ高さの行、無ければ縦に一番近い行。左右の余白は横の行、行や段落の間は上下の近い行になる。
 */
function nearestDrawnLine(runEditors: readonly TextRunEditorHandle[], x: number, y: number): DrawnLine | null {
  const blocks = blocksInColumnAt(runEditors.flatMap(drawnBlocks), x, y);
  const sheet = sheetAt(runEditors[0]?.editor.view.dom, y);
  const block = blocks.find(({ rect }) => distanceTo(rect, x, y) === 0)
    ?? nearestPlace(nearestPlace(drawnPlaces(blocks), x, y, sheet)?.blocks ?? [], x, y, sheet);
  return block ? nearest(drawnLines(block, x, y), ({ rect }) => [verticalDistance(rect, y), horizontalDistance(rect, x)]) : null;
}

/** 点の真上か真下にあるもの (同じ用紙の中) があれば、縦に一番近いもの。無ければ一番近いもの。 */
function nearestPlace<T extends { rect: DrawnRect }>(places: readonly T[], x: number, y: number, sheet: DrawnRect | null): T | null {
  const above = places.filter(({ rect }) => (
    x >= rect.left && x <= rect.right && (!sheet || (rect.bottom > sheet.top && rect.top < sheet.bottom))
  ));
  return above.length > 0
    ? nearest(above, ({ rect }) => [verticalDistance(rect, y)])
    : nearest(places, ({ rect }) => [distanceTo(rect, x, y)]);
}

/**
 * ブロックを、問題の領域ごとにまとめる。領域の中の行は、枠の余白と番号のぶん外の段落より幅が狭い。行の幅のままで
 * 比べると、枠の余白や用紙の左右の余白の点が、同じ高さの行ではなく、上下にある幅の広い段落の行になる。
 */
function drawnPlaces(blocks: readonly DrawnBlock[]): Array<{ rect: DrawnRect; blocks: DrawnBlock[] }> {
  const blocksByArea = new Map<HTMLElement, DrawnBlock[]>();
  return blocks.flatMap((block) => {
    const area = block.handle.editor.view.dom.closest<HTMLElement>("[data-problem-area]");
    if (!area) return [{ rect: block.rect, blocks: [block] }];
    const known = blocksByArea.get(area);
    if (known) {
      known.push(block);
      return [];
    }
    const owned = [block];
    blocksByArea.set(area, owned);
    return flowUnitPieces([area]).map(({ rect }) => ({ rect, blocks: owned }));
  });
}

/** 点のある用紙。用紙の間なら null。 */
function sheetAt(dom: Element | undefined, y: number): DOMRect | null {
  const sheets = dom?.closest(".page-canvas")?.querySelectorAll(".a4-page-sheet") ?? [];
  for (const sheet of sheets) {
    const rect = sheet.getBoundingClientRect();
    if (y >= rect.top && y <= rect.bottom) return rect;
  }
  return null;
}

/** 比べる値 (前の値が同じときだけ次を見る) が一番小さいもの。 */
function nearest<T>(items: readonly T[], score: (item: T) => number[]): T | null {
  let best: T | null = null;
  let bestScore: number[] = [];
  for (const item of items) {
    const current = score(item);
    const index = current.findIndex((value, at) => value !== bestScore[at]);
    if (best === null || (index >= 0 && current[index]! < bestScore[index]!)) {
      best = item;
      bestScore = current;
    }
  }
  return best;
}

function drawnBlocks(handle: TextRunEditorHandle): DrawnBlock[] {
  const { editor } = handle;
  const surface = getCaretSurface(editor);
  const editors = [editor, ...(surface ? fragmentReplicasOf(surface) : []).map((replica) => replica.editor)];
  return editors.flatMap((owner) => Array.from(owner.view.dom.children).flatMap((element) => {
    if (!(element instanceof HTMLElement)) return [];
    const rect = visibleBlockClientRect(element);
    return rect ? [{ handle, editor: owner, element, rect }] : [];
  }));
}
/** 段落・見出し・枠の題。行はこの中にだけある。 */
const TEXT_BLOCK_SELECTOR = "p, h1, h2, h3, h4, h5, h6, pre, [data-box-title-region='true']";
/** 切れ目からはみ出した字の端。これだけしか見えていない段落は、次の帯に描かれている。 */
const CUT_OVERHANG_PX = 4;

/** 帯の中に見えている段落。文字を持たないブロック (別行立ての数式など) は、それ自体を 1 つと数える。 */
function drawnLines(block: DrawnBlock, x: number, y: number): DrawnLine[] {
  // 段組みの中では、短い段の下の空きもその段のもの。隣の段の行へは寄せない。
  const column = localColumnForCaret(block.editor.view.dom, x, y);
  const scope = column && block.element.contains(column) ? column : block.element;
  const candidates = [scope, ...scope.querySelectorAll<HTMLElement>(`${TEXT_BLOCK_SELECTOR}, [data-sigma-doc-id]`)];
  const lines = candidates.flatMap((element): DrawnLine[] => {
    const isText = element.matches(TEXT_BLOCK_SELECTOR);
    if (!isText && (element.querySelector(TEXT_BLOCK_SELECTOR) || element.parentElement?.closest(TEXT_BLOCK_SELECTOR))) return [];
    const rect = element.getBoundingClientRect();
    const top = Math.max(rect.top, block.rect.top);
    const bottom = Math.min(rect.bottom, block.rect.bottom);
    const cut = bottom - top < rect.height;
    if (rect.width <= 0 || bottom - top <= (cut ? CUT_OVERHANG_PX : 0)) return [];
    return [{ block, element, rect: { left: rect.left, right: rect.right, top, bottom } }];
  });
  return lines.length > 0 ? lines : [{ block, element: block.element, rect: block.rect }];
}

/**
 * 行の中で、点に一番近い所。段落の角は丸く、角の外は段落に当たらない。編集面が 1 ページ目の上端に潰れている段組みでは、
 * そこを指すと何も選べないので、左右の端では、角の丸みのぶん上下の内側を指す。
 */
function nearestPointInLine({ element, rect }: DrawnLine, x: number, y: number): { x: number; y: number } {
  const inX = clampInside(x, rect.left, rect.right);
  const radii = getComputedStyle(element).borderRadius.split(/[\s/]+/u).map((radius) => Number.parseFloat(radius) || 0);
  const corner = Math.max(...radii) * getCaretZoomScale(element, element.getBoundingClientRect());
  const inset = Math.min(inX - rect.left, rect.right - inX) < corner ? Math.min(corner, (rect.bottom - rect.top) / 2) : 0;
  return { x: inX, y: clampInside(y, rect.top + inset, rect.bottom - inset) };
}

/** 段組みの中の点なら、その段のブロックだけ。段ごとに編集面が分かれていても、空きの持ち主は同じ決まりにする。 */
function blocksInColumnAt(blocks: DrawnBlock[], x: number, y: number): DrawnBlock[] {
  const grids = new Set(blocks.flatMap(({ editor }) => {
    const grid = editor.view.dom.closest<HTMLElement>(".layout-section-independent-columns");
    return grid ? [grid] : [];
  }));
  for (const grid of grids) {
    if (distanceTo(grid.getBoundingClientRect(), x, y) > 0) continue;
    const column = localColumnAtPoint(grid, x);
    const owned = column ? blocks.filter(({ element }) => column.contains(element)) : [];
    if (owned.length > 0) return owned;
  }
  return blocks;
}

function horizontalDistance(rect: DrawnRect, x: number): number {
  return Math.max(rect.left - x, 0, x - rect.right);
}

function verticalDistance(rect: DrawnRect, y: number): number {
  return Math.max(rect.top - y, 0, y - rect.bottom);
}

function distanceTo(rect: DrawnRect, x: number, y: number): number {
  return Math.hypot(horizontalDistance(rect, x), verticalDistance(rect, y));
}

function clampInside(value: number, min: number, max: number): number {
  return value >= min && value <= max ? value : Math.min(Math.max(value, min + 1), max - 1);
}

/** 数式の上なら数式を丸ごと、文字の上なら文字の間の 1 点。 */
function hitRangeAtPoint(editor: Editor, x: number, y: number, overText: boolean): { from: number; to: number } | null {
  const { view } = editor;
  const formula = overText && view.dom.ownerDocument.elementFromPoint?.(x, y)?.closest(".inline-math-node");
  if (formula && view.dom.contains(formula)) {
    const from = view.posAtDOM(formula, 0, -1);
    const node = editor.state.doc.nodeAt(from);
    if (node?.isInline && node.isAtom) return { from, to: from + node.nodeSize };
  }
  const pos = posAtClientPoint(view, x, y);
  return pos === null ? null : { from: pos, to: pos };
}

function toOwnerRange(
  { handle, editor }: Pick<DrawnBlock, "handle" | "editor">,
  range: { from: number; to: number },
): { from: number; to: number } | null {
  if (handle.editor === editor) return range;
  const replica = getCaretSurface(editor);
  const owner = getCaretSurface(handle.editor);
  const from = mapPosition(replica, owner, range.from);
  const to = range.to === range.from ? from : mapPosition(replica, owner, range.to);
  return from === null || to === null ? null : { from, to };
}

function mapPosition(source: CaretSurfaceHandle | null, target: CaretSurfaceHandle | null, pos: number): number | null {
  const address = source?.addressAt(pos);
  return address ? target?.posFor(address) ?? null : null;
}
