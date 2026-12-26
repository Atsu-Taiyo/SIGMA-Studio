/**
 * ブロックのドラッグの DOM 側: ポインタの下の単位を拾い、箱を測り、ゴーストを作る。
 *
 * 判断はしない — 「どこへ落とすか」は `block-drag-target.ts`、「文書をどう書き換えるか」は
 * `lib/block-drag-move.ts`。ここは紙面の DOM から実測を集めて、その 2 つへ渡す形に整えるだけ。
 *
 * 全文書を測ることはしない (ページ割りのたびに古くなる)。ポインタの下の 1 単位と、その祖先、
 * 落とし先が段組ならその段だけを、その場で測る。座標はすべて紙面のレイアウト px。
 */

import { emptyProblemAreaEditorBlockId } from "@/features/rendering/core";
import { isProblemAreaKind } from "@/features/text-editing";
import type { ProblemAreaKind, SigmaDocument } from "@/features/document";
import { findBlock } from "@/lib/document-tree";
import type { DragContainerKind, DragUnitInfo } from "@/lib/block-drag-move";

import { type DragBox, type DragHit, type DragHitAncestor } from "./block-drag-target";
import {
  flowUnitPieces,
  hitsUnpaintedUnitSpace,
  nearestPiece,
  visibleEdgesOf,
  type VisibleEdges,
  type VisiblePiece,
} from "./visible-block-pieces";
import { visibleBlockClientRect } from "./visible-block-rect";
import { resolveInnerLaneIndex, resolveInnerLaneProbe } from "./block-affordances";

/** ドラッグ中だけ紙面に載る層。ポインタの下に居ても本文ではない。 */
const DRAG_CHROME_SELECTOR = ".page-block-drag-ghost-layer, .page-block-affordance-layer";
const PROBLEM_AREA_SELECTOR = "[data-problem-id][data-problem-area]";
const COLUMN_GRID_SELECTOR = ".layout-section-independent-columns";
const COLUMN_SELECTOR = "layout-section-independent-column";
const COLUMN_DIVIDER_SELECTOR = ".layout-section-column-resize-handle";
/** 隙間から上下へ伸ばして拾う距離 (画面 px 換算前のレイアウト px)。 */
const GAP_PROBE_PX = 14;
/**
 * 段の中の空いた所から、その段の直上の行へ届く距離 (レイアウト px)。下端つまみへ下から
 * 寄ったときの救済。これより離れた空白は「何も無い」— 隣の段の同じ高さの行へは渡さない。
 */
const LANE_REACH_BELOW_PX = 14;
/** ゴーストに載せる単位の上限。掴んだのが 10 個でも重さは一定にする。 */
const GHOST_UNIT_LIMIT = 3;

export interface DragUnitGeometry {
  elements: HTMLElement[];
  box: DragBox;
  ownBox: DragBox;
  /** `ownBox` の下端がその単位の行の本当の下端か (次のページ・段へ続く切れ目ではないか)。 */
  hasVisibleEnd: boolean;
  /** `box` の上下の端が本当の端か。 */
  boxEdges: VisibleEdges;
}

/** 画面 px の点。同じ id の帯が複数あるとき、どの帯の話かを決める。 */
export interface ClientPoint {
  x: number;
  y: number;
}

export interface DragIndex {
  units: Map<string, DragUnitInfo>;
  /** リスト自身も含む索引。落とし先の anchor と、項目の入れ物の判定に使う。 */
  anchors: Map<string, DragUnitInfo>;
}

export interface DescendantHoverCandidate {
  id: string;
  ancestors: readonly string[];
  order: number;
  left: number;
  right: number;
}

/**
 * Walk one ancestry branch at a time. Equal-distance gaps belong to the branch on their right,
 * matching the column-lane rule used by the visible gutter controls.
 */
export function resolveDeepestDescendantHoverCandidate(
  ownerId: string,
  candidates: readonly DescendantHoverCandidate[],
  x: number,
): string | null {
  let branchOwnerId = ownerId;
  let branchCandidates = [...candidates];
  while (true) {
    const branches = new Map<string, DescendantHoverCandidate[]>();
    for (const candidate of branchCandidates) {
      const chain = [...candidate.ancestors, candidate.id];
      const ownerIndex = chain.indexOf(branchOwnerId);
      const branchId = chain[ownerIndex + 1];
      if (!branchId) continue;
      const branch = branches.get(branchId) ?? [];
      branch.push(candidate);
      branches.set(branchId, branch);
    }
    if (branches.size === 0) break;
    const chosen = [...branches.entries()].sort(([leftId, left], [rightId, right]) => {
      const score = (branchId: string, items: readonly DescendantHoverCandidate[]) => {
        const immediate = items.find((candidate) => candidate.id === branchId)
          ?? items.reduce((best, item) => {
            const bestDistance = horizontalDistanceToEdges(best.left, best.right, x);
            const itemDistance = horizontalDistanceToEdges(item.left, item.right, x);
            return itemDistance < bestDistance || (itemDistance === bestDistance && item.left > best.left)
              ? item
              : best;
          });
        return [horizontalDistanceToEdges(immediate.left, immediate.right, x), immediate.left, immediate.order] as const;
      };
      const a = score(leftId, left);
      const b = score(rightId, right);
      return a[0] - b[0] || b[1] - a[1] || a[2] - b[2];
    })[0];
    branchOwnerId = chosen[0];
    branchCandidates = chosen[1];
  }
  return branchCandidates.sort((a, b) => (
    b.ancestors.length - a.ancestors.length
    || horizontalDistanceToEdges(a.left, a.right, x) - horizontalDistanceToEdges(b.left, b.right, x)
    || b.left - a.left
    || a.order - b.order
  ))[0]?.id ?? null;
}

function horizontalDistanceToEdges(left: number, right: number, x: number): number {
  if (x < left) return left - x;
  if (x > right) return x - right;
  return 0;
}

export function canvasLayoutScale(canvas: HTMLElement): number {
  const width = canvas.getBoundingClientRect().width;
  return canvas.offsetWidth > 0 && width > 0 ? width / canvas.offsetWidth : 1;
}

export function toCanvasPoint(canvas: HTMLElement, clientX: number, clientY: number): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  const scale = canvasLayoutScale(canvas);
  return { x: (clientX - rect.left) / scale, y: (clientY - rect.top) / scale };
}

function unionBox(canvas: HTMLElement, elements: readonly HTMLElement[]): DragBox | null {
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  for (const element of elements) {
    const rect = visibleBlockClientRect(element);
    if (!rect) {
      continue;
    }
    top = Math.min(top, rect.top);
    bottom = Math.max(bottom, rect.bottom);
    left = Math.min(left, rect.left);
    right = Math.max(right, rect.right);
  }
  if (top === Number.POSITIVE_INFINITY) {
    return null;
  }
  return toCanvasRect(canvas, { top, bottom, left, right });
}

function toCanvasRect(canvas: HTMLElement, rect: DragBox): DragBox {
  const canvasRect = canvas.getBoundingClientRect();
  const scale = canvasLayoutScale(canvas);
  return {
    top: (rect.top - canvasRect.top) / scale,
    bottom: (rect.bottom - canvasRect.top) / scale,
    left: (rect.left - canvasRect.left) / scale,
    right: (rect.right - canvasRect.left) / scale,
  };
}

/** The list element (`ul` / `ol`) that draws a list item's marker, if the item has one. */
function listElementOf(item: HTMLElement): HTMLElement | null {
  const parent = item.parentElement;
  return parent && (parent.tagName === "UL" || parent.tagName === "OL") ? parent : null;
}

/**
 * Canvas-px left edge of the list that owns `item` — where the marker (•, ○, 数字) starts.
 * Null when the item is not inside a list element or the list has no layout box yet.
 */
function listAffordanceLeft(canvas: HTMLElement, item: HTMLElement): number | null {
  const list = listElementOf(item);
  const rect = list?.getBoundingClientRect();
  if (!list || !rect || (rect.width === 0 && rect.height === 0)) {
    return null;
  }
  return (rect.left - canvas.getBoundingClientRect().left) / canvasLayoutScale(canvas);
}

function liveElements(canvas: HTMLElement, selector: string): HTMLElement[] {
  return Array.from(canvas.querySelectorAll<HTMLElement>(selector))
    .filter((element) => !element.closest(DRAG_CHROME_SELECTOR));
}

function blockElements(canvas: HTMLElement, id: string): HTMLElement[] {
  return liveElements(canvas, `[data-sigma-doc-id="${CSS.escape(id)}"]`);
}

/**
 * 単位の要素と箱。リスト項目は `data-sigma-doc-id` を持つ段落の親 `li` (入れ子ごと) が見た目の箱、
 * 段落自身が自分の行。問題はエリア要素の合併。
 */
export function measureDragUnit(canvas: HTMLElement, id: string, type: string, point?: ClientPoint): DragUnitGeometry | null {
  const units = flowUnitElements(canvas, id, type);
  if (units.length > 0) {
    const piece = nearestPiece(flowUnitPieces(units), point, ({ rect }) => rect);
    return piece ? unitPieceGeometry(canvas, units, piece) : null;
  }
  // Each copy is a separate visible region. Never union the hidden source with a continuation.
  const candidates = blockElements(canvas, id).filter((element) => visibleBlockClientRect(element));
  const chosen = nearestPiece(candidates, point, (element) => visibleBlockClientRect(element)!);
  const viewport = chosen?.closest(".editor-box-fragment-viewport") ?? null;
  const own = candidates.filter((element) => (element.closest(".editor-box-fragment-viewport") ?? null) === viewport);
  if (own.length === 0) {
    return null;
  }
  if (type === "listItem") {
    const item = own[0].closest<HTMLElement>("li") ?? own[0];
    const box = unionBox(canvas, [item]);
    // The item's adjustable edge sits after every Shift+Enter continuation but before a nested
    // list. Those continuations are direct list-item children with their own ids; the nested list
    // carries an id too, so it has to be excluded explicitly — otherwise the parent's own row
    // stretches over its children and the `>--` lands under the whole list.
    const ownElements = item === own[0]
      ? own
      : Array.from(item.querySelectorAll<HTMLElement>(":scope > [data-sigma-doc-id]"))
        .filter((element) => element.tagName !== "UL" && element.tagName !== "OL");
    const ownBox = unionBox(canvas, ownElements.length > 0 ? ownElements : own);
    if (!box || !ownBox) {
      return null;
    }
    // Affordances (grip, `>--`) hang off the row's left edge. For a list item that edge is the
    // list's own left (the marker box), not the paragraph's — the paragraph starts after the
    // marker, so anchoring there draws the grip on top of the bullet.
    const listLeft = listAffordanceLeft(canvas, item);
    return { elements: [item], box, boxEdges: visibleEdges(canvas, [item], box), hasVisibleEnd: visibleEdges(canvas, ownElements.length > 0 ? ownElements : own, ownBox).hasVisibleEnd, ownBox: listLeft === null ? ownBox : { ...ownBox, left: Math.min(ownBox.left, listLeft) } };
  }
  const box = unionBox(canvas, own);
  if (!box) return null;
  const boxEdges = visibleEdges(canvas, own, box);
  return { elements: own, box, ownBox: box, boxEdges, hasVisibleEnd: boxEdges.hasVisibleEnd };
}

/**
 * 問題の各領域と本文直下の段組み。フローのユニットそのものなので、分かれても要素は切り取られず、
 * 見えている帯は配置の結果からしか分からない。
 */
function flowUnitElements(canvas: HTMLElement, id: string, type: string): HTMLElement[] {
  if (type === "problem") return liveElements(canvas, `[data-problem-id="${CSS.escape(id)}"]`);
  return type === "layoutSection" ? blockElements(canvas, id).filter((element) => element.hasAttribute("data-flow-unit-id")) : [];
}

function unitPieceGeometry(canvas: HTMLElement, elements: HTMLElement[], piece: VisiblePiece): DragUnitGeometry {
  const { hasVisibleStart, hasVisibleEnd } = piece;
  const box = toCanvasRect(canvas, piece.rect);
  return { elements, box, ownBox: box, boxEdges: { hasVisibleStart, hasVisibleEnd }, hasVisibleEnd };
}

function visibleEdges(canvas: HTMLElement, elements: readonly HTMLElement[], box: DragBox): VisibleEdges {
  const top = canvas.getBoundingClientRect().top;
  const scale = canvasLayoutScale(canvas);
  return visibleEdgesOf(elements, { top: top + box.top * scale, bottom: top + box.bottom * scale });
}

/** Selection follows every visible piece, without outlining the empty inter-page gap. */
export function measureDragUnitPieces(canvas: HTMLElement, id: string, type: string): DragUnitGeometry[] {
  const units = flowUnitElements(canvas, id, type);
  if (units.length > 0) {
    return flowUnitPieces(units).map((piece) => unitPieceGeometry(canvas, units, piece));
  }
  const seen = new Set<string>();
  return blockElements(canvas, id).flatMap((element) => {
    const rect = visibleBlockClientRect(element);
    if (!rect) return [];
    const geometry = measureDragUnit(canvas, id, type, { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 });
    if (!geometry) return [];
    const key = JSON.stringify(geometry.box);
    if (seen.has(key)) return [];
    seen.add(key);
    return [geometry];
  });
}

function readProblemArea(element: Element): { problemId: string; area: ProblemAreaKind } | null {
  const host = element.closest<HTMLElement>(PROBLEM_AREA_SELECTOR);
  const problemId = host?.getAttribute("data-problem-id");
  const area = host?.getAttribute("data-problem-area") ?? null;
  return host && problemId && isProblemAreaKind(area) ? { problemId, area } : null;
}

/** リスト要素の中で、ポインタの高さに一番近い項目の id。 */
function itemIdNearY(list: HTMLElement, clientY: number): string | null {
  let best: { id: string; distance: number } | null = null;
  for (const item of Array.from(list.children)) {
    if (!(item instanceof HTMLElement) || item.tagName !== "LI") {
      continue;
    }
    const own = item.querySelector<HTMLElement>(":scope > [data-sigma-doc-id]");
    const id = own?.getAttribute("data-sigma-doc-id");
    if (!id) {
      continue;
    }
    const rect = visibleBlockClientRect(item);
    if (!rect) continue;
    const distance = clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0;
    if (!best || distance < best.distance) {
      best = { id, distance };
    }
  }
  return best?.id ?? null;
}

export interface ListItemAffordanceProbe {
  probeX: number;
  laneLeft: number;
}

/**
 * Resolve a gutter probe against the deepest list item whose own body row contains the pointer Y.
 *
 * An `li` rectangle includes its nested lists, so using that rectangle makes the parent item win
 * over every nested row. Direct non-list children are the item's owned body (leading paragraph and
 * continuations), matching `measureDragUnit`'s `ownBox` boundary.
 */
export function resolveListItemAffordanceProbe(
  editor: HTMLElement,
  clientX: number,
  clientY: number,
): ListItemAffordanceProbe | null {
  const candidates = Array.from(editor.querySelectorAll<HTMLElement>("li")).flatMap((item) => {
    const owned = Array.from(item.children).filter((child): child is HTMLElement => (
      child instanceof HTMLElement && child.tagName !== "UL" && child.tagName !== "OL"
    ));
    if (owned.length === 0) return [];
    const rects = owned.map((child) => visibleBlockClientRect(child)).filter((rect): rect is DOMRect => rect !== null);
    if (rects.length === 0) return [];
    const rect = rects.reduce<{ top: number; bottom: number; left: number; right: number }>((union, current) => ({
      top: Math.min(union.top, current.top),
      bottom: Math.max(union.bottom, current.bottom),
      left: Math.min(union.left, current.left),
      right: Math.max(union.right, current.right),
    }), {
      top: Number.POSITIVE_INFINITY,
      bottom: Number.NEGATIVE_INFINITY,
      left: Number.POSITIVE_INFINITY,
      right: Number.NEGATIVE_INFINITY,
    });
    // Treat adjacent rows as half-open intervals so their shared edge belongs to the next row.
    if (clientY < rect.top || clientY >= rect.bottom) return [];
    let depth = 0;
    for (let ancestor = item.parentElement?.closest("li"); ancestor && editor.contains(ancestor); ancestor = ancestor.parentElement?.closest("li")) {
      depth += 1;
    }
    const distance = clientX < rect.left ? rect.left - clientX : clientX > rect.right ? clientX - rect.right : 0;
    // The lane's left edge is the list's own left (marker box), so the grip and `>--` sit
    // left of the bullet instead of on top of it. Fall back to the row when the list has no box.
    const listRect = listElementOf(item)?.getBoundingClientRect();
    const laneLeft = listRect && (listRect.width > 0 || listRect.height > 0)
      ? Math.min(listRect.left, rect.left)
      : rect.left;
    return [{ rect, depth, distance, laneLeft }];
  });
  candidates.sort((a, b) => a.distance - b.distance || b.depth - a.depth);
  const match = candidates[0];
  return match
    ? {
        probeX: match.rect.left + Math.min(8, (match.rect.right - match.rect.left) / 2),
        laneLeft: match.laneLeft,
      }
    : null;
}

/** 問題エリアの要素の中で、ポインタの高さに一番近いブロック。 */
function areaBlockIdNearY(area: HTMLElement, clientY: number, index: DragIndex): string | null {
  let best: { id: string; distance: number } | null = null;
  for (const element of Array.from(area.querySelectorAll<HTMLElement>(".ProseMirror > [data-sigma-doc-id]"))) {
    const id = element.getAttribute("data-sigma-doc-id");
    if (!id || !index.units.has(id)) {
      continue;
    }
    const rect = visibleBlockClientRect(element);
    if (!rect) continue;
    const distance = clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0;
    if (!best || distance < best.distance) {
      best = { id, distance };
    }
  }
  return best?.id ?? null;
}

type RawHit =
  | { kind: "unit"; id: string }
  | { kind: "area"; problemId: string; area: ProblemAreaKind };

/**
 * ポインタの下の単位。**紙面の chrome を透かして** 一番内側の `[data-sigma-doc-id]` を採る
 * (箱の中の段落なら箱ではなく段落)。紙面の外の何か (ダイアログ) が覆っていれば null。
 */
function rawHitAt(
  canvas: HTMLElement,
  document: SigmaDocument,
  index: DragIndex,
  clientX: number,
  clientY: number,
  options: {
    /**
     * 問題の chrome (番号・サイドノート・枠の余白) の上では問題そのものにする。ホバー用 —
     * そこにグリップが出れば問題ごと掴める。落とし先の解決では false (chrome の近くの
     * ブロックの前後に落とす)。
     */
    chromeResolvesToProblem?: boolean;
  } = {},
): RawHit | null {
  for (const target of canvas.ownerDocument.elementsFromPoint(clientX, clientY)) {
    if (!canvas.contains(target)) {
      if (target.contains(canvas)) {
        continue;
      }
      return null;
    }
    if (target.closest(DRAG_CHROME_SELECTOR) || hitsUnpaintedUnitSpace(target, clientX, clientY)) {
      continue;
    }
    const element = target.closest<HTMLElement>("[data-sigma-doc-id]");
    if (element) {
      const id = element.getAttribute("data-sigma-doc-id") ?? "";
      if (index.units.has(id)) {
        return { kind: "unit", id };
      }
      if (element.tagName === "UL" || element.tagName === "OL") {
        const itemId = itemIdNearY(element, clientY);
        if (itemId && index.units.has(itemId)) {
          return { kind: "unit", id: itemId };
        }
      }
      const area = readProblemArea(element);
      if (area && id === emptyProblemAreaEditorBlockId(area.problemId, area.area)) {
        return { kind: "area", ...area };
      }
      continue;
    }
    const area = readProblemArea(target);
    if (area) {
      const problem = findBlock(document, area.problemId);
      if (problem?.type === "problem") {
        if (problem[area.area].length === 0) {
          return { kind: "area", ...area };
        }
        if (options.chromeResolvesToProblem) {
          return { kind: "unit", id: area.problemId };
        }
        const host = target.closest<HTMLElement>(PROBLEM_AREA_SELECTOR);
        const nearest = host ? areaBlockIdNearY(host, clientY, index) : null;
        return nearest ? { kind: "unit", id: nearest } : { kind: "unit", id: area.problemId };
      }
    }
  }
  return null;
}

function nearestColumnSection(
  document: SigmaDocument,
  info: DragUnitInfo,
): { id: string; childId: string } | null {
  const chain = [...info.ancestors, info.id];
  for (let depth = chain.length - 2; depth >= 0; depth -= 1) {
    const block = findBlock(document, chain[depth]);
    if (block?.type === "layoutSection") {
      return block.layout.columnCount > 1 ? { id: block.id, childId: chain[depth + 1] } : null;
    }
  }
  return null;
}

function measureSectionChildren(
  canvas: HTMLElement,
  document: SigmaDocument,
  sectionId: string,
): { id: string; box: DragBox }[] {
  const section = findBlock(document, sectionId);
  if (section?.type !== "layoutSection") {
    return [];
  }
  const measured: { id: string; box: DragBox }[] = [];
  for (const child of section.children) {
    const box = unionBox(canvas, blockElements(canvas, child.id));
    if (box) {
      measured.push({ id: child.id, box });
    }
  }
  return measured;
}

function columnBoxOf(children: readonly { id: string; box: DragBox }[], childId: string): DragBox | null {
  const anchor = children.find((child) => child.id === childId);
  if (!anchor) {
    return null;
  }
  const column = children.filter((child) => Math.abs(child.box.left - anchor.box.left) <= 4);
  return column.reduce<DragBox>((acc, child) => ({
    top: Math.min(acc.top, child.box.top),
    bottom: Math.max(acc.bottom, child.box.bottom),
    left: Math.min(acc.left, child.box.left),
    right: Math.max(acc.right, child.box.right),
  }), { ...anchor.box });
}

function buildAncestors(canvas: HTMLElement, index: DragIndex, info: DragUnitInfo, point: ClientPoint): DragHitAncestor[] {
  const ancestors: DragHitAncestor[] = [];
  for (const id of [...info.ancestors].reverse()) {
    const ancestor = index.anchors.get(id);
    if (!ancestor) {
      continue;
    }
    const geometry = measureDragUnit(canvas, id, ancestor.type, point);
    if (geometry) {
      ancestors.push({ id, box: geometry.box, ...geometry.boxEdges });
    }
  }
  return ancestors;
}

function toDragHit(
  canvas: HTMLElement,
  document: SigmaDocument,
  index: DragIndex,
  raw: RawHit,
  gapEdge: "top" | "bottom" | null,
  point: ClientPoint,
): DragHit | null {
  if (raw.kind === "area") {
    const host = liveElements(canvas, `[data-problem-id="${CSS.escape(raw.problemId)}"][data-problem-area="${raw.area}"]`);
    const box = unionBox(canvas, host);
    return box ? { kind: "area", problemId: raw.problemId, area: raw.area, box } : null;
  }
  const info = index.units.get(raw.id);
  if (!info) {
    return null;
  }
  const geometry = measureDragUnit(canvas, raw.id, info.type, point);
  if (!geometry) {
    return null;
  }
  const section = nearestColumnSection(document, info);
  const columnBox = section ? columnBoxOf(measureSectionChildren(canvas, document, section.id), section.childId) : null;
  const listContainerKind: DragContainerKind | undefined = info.type === "listItem" && info.container.ownerId
    ? index.anchors.get(info.container.ownerId)?.container.kind
    : undefined;
  return {
    kind: "unit",
    id: raw.id,
    type: info.type,
    box: geometry.box,
    ownBox: geometry.ownBox,
    ...geometry.boxEdges,
    containerKind: info.container.kind,
    isFirstInContainer: info.index === 0,
    isLastInContainer: info.index === info.siblingCount - 1,
    ancestors: buildAncestors(canvas, index, info, point),
    section: section && columnBox ? { ...section, columnBox } : null,
    listContainerKind,
    gapEdge,
  };
}

export interface HoverDragUnit {
  id: string;
  box: DragBox;
  ownBox: DragBox;
  insideProblemArea: boolean;
  resolvedFromContainer: boolean;
  hasVisibleEnd?: boolean;
  /**
   * ポインタは段組の段の中だが、その高さに段の行が無い (段の下の空白)。`id` は入れ物自身で、
   * グリップ・下端つまみは出さない — 出すと隣の段の行や入れ物のつまみが、ポインタの段の
   * ガターに描かれる。
   */
  emptyLane?: boolean;
}

/** ホバー用: ポインタの下の掴む単位の id と箱。落とし先の解決ほどの情報は要らない。 */
export function resolveHoverDragUnitAt(
  canvas: HTMLElement,
  document: SigmaDocument,
  index: DragIndex,
  clientX: number,
  clientY: number,
): HoverDragUnit | null {
  const raw = rawHitAt(canvas, document, index, clientX, clientY, { chromeResolvesToProblem: true });
  if (!raw || raw.kind !== "unit") {
    return null;
  }
  const info = index.units.get(raw.id);
  const geometry = info ? measureDragUnit(canvas, raw.id, info.type, { x: clientX, y: clientY }) : null;
  if (!info || !geometry) {
    return null;
  }
  const descendant = (
    info.type === "boxBlock" || info.type === "problem" || info.type === "layoutSection" || info.type === "listItem"
  )
    ? resolveDescendantHoverUnitAt(canvas, index, info.id, geometry, clientX, clientY)
    : null;
  if (descendant && descendant !== EMPTY_LANE) {
    return descendant;
  }
  const insideProblemArea = info.type !== "problem"
    && info.ancestors.some((ancestorId) => index.anchors.get(ancestorId)?.type === "problem");
  return {
    id: raw.id,
    box: geometry.box,
    ownBox: geometry.ownBox,
    insideProblemArea,
    resolvedFromContainer: false,
    hasVisibleEnd: geometry.hasVisibleEnd,
    ...(descendant === EMPTY_LANE ? { emptyLane: true } : {}),
  };
}

const CONTAINER_TOP_BAND_PX = 6;
const EMPTY_LANE = "emptyLane";

/**
 * Container chrome may be the topmost hit even over its editable body. Below its first child,
 * choose the deepest same-row unit. The first-child edge (or at least 6px) remains owned by the
 * box/problem/section itself, so the container still has a stable drag target.
 *
 * 段組の中では、まずポインタの段 (最も内側の列) を決め、その段と祖先の枝の単位だけを候補にする。
 * 同じ高さに行が並んでいても、兄弟の段の行は選ばない — 選ぶと、その行のグリップが
 * **ポインタの段のガター**に描かれる (右段の空白で左段の行のつまみが出ていた形)。
 */
function resolveDescendantHoverUnitAt(
  canvas: HTMLElement,
  index: DragIndex,
  ownerId: string,
  ownerGeometry: DragUnitGeometry,
  clientX: number,
  clientY: number,
): HoverDragUnit | typeof EMPTY_LANE | null {
  const point = toCanvasPoint(canvas, clientX, clientY);
  const lane = ownerGeometry.elements
    .map((element) => resolvePointerLaneColumn(element, clientX, clientY)?.column ?? null)
    .find((column) => column !== null) ?? null;
  const measured = Array.from(index.units.values()).flatMap((candidate) => {
    if (!candidate.ancestors.includes(ownerId)) return [];
    const geometry = measureDragUnit(canvas, candidate.id, candidate.type, { x: clientX, y: clientY });
    if (!geometry) return [];
    const inLane = !lane || geometry.elements.some((element) => lane.contains(element));
    // 段の外の枝 (兄弟の段) は候補から外す。段を包む祖先 (段組・箱) は枝の上なので残す。
    if (!inLane && lane && !geometry.elements.some((element) => element.contains(lane))) return [];
    return [{ candidate, geometry, inLane }];
  });
  const candidates = measured.filter(({ geometry }) => (
    point.y >= geometry.ownBox.top && point.y < geometry.ownBox.bottom
  ));
  if (lane && !candidates.some(({ inLane }) => inLane)) {
    // 段の中の空白。直上の行の下端のそばだけはその行 (下端つまみへ下から寄れる)、それ以外は何も無い。
    const above = measured
      .filter(({ inLane, geometry }) => (
        inLane
        && geometry.ownBox.bottom <= point.y
        && point.y - geometry.ownBox.bottom <= LANE_REACH_BELOW_PX
      ))
      .sort((a, b) => (
        b.geometry.ownBox.bottom - a.geometry.ownBox.bottom
        || b.candidate.ancestors.length - a.candidate.ancestors.length
      ))[0];
    return above ? toHoverUnit(index, above.candidate, above.geometry) : EMPTY_LANE;
  }
  if (candidates.length === 0) return null;
  const firstChildTop = Math.min(...candidates.map(({ geometry }) => geometry.ownBox.top));
  const innerStart = Math.max(ownerGeometry.box.top + CONTAINER_TOP_BAND_PX, firstChildTop);
  if (point.y < innerStart) return null;
  const matchId = resolveDeepestDescendantHoverCandidate(ownerId, candidates.map(({ candidate, geometry }) => ({
    id: candidate.id,
    ancestors: candidate.ancestors,
    order: candidate.order,
    left: geometry.ownBox.left,
    right: geometry.ownBox.right,
  })), point.x);
  const match = candidates.find(({ candidate }) => candidate.id === matchId);
  return match ? toHoverUnit(index, match.candidate, match.geometry) : null;
}

function toHoverUnit(index: DragIndex, candidate: DragUnitInfo, geometry: DragUnitGeometry): HoverDragUnit {
  return {
    id: candidate.id,
    box: geometry.box,
    ownBox: geometry.ownBox,
    insideProblemArea: candidate.ancestors.some((ancestorId) => index.anchors.get(ancestorId)?.type === "problem"),
    resolvedFromContainer: true,
    hasVisibleEnd: geometry.hasVisibleEnd,
  };
}

/** The divider button whose actual DOM hit rectangle holds the point; column geometry is never reconstructed. */
export function resolveLayoutColumnResizeHandleAt(
  root: ParentNode,
  clientX: number,
  clientY: number,
): HTMLElement | null {
  return Array.from(root.querySelectorAll<HTMLElement>(COLUMN_DIVIDER_SELECTOR))
    .find((handle) => {
      const rect = handle.getBoundingClientRect();
      return rect.width > 0
        && rect.height > 0
        && clientX >= rect.left
        && clientX <= rect.right
        && clientY >= rect.top
        && clientY <= rect.bottom;
    }) ?? null;
}

export function pointHitsLayoutColumnResizeHandle(
  root: ParentNode,
  clientX: number,
  clientY: number,
): boolean {
  return resolveLayoutColumnResizeHandleAt(root, clientX, clientY) !== null;
}

/**
 * The divider sits in the gutter of the column on its right. True when `blockId` is drawn inside
 * that column, i.e. its grip and space handle live in this divider's gap.
 */
export function layoutColumnDividerAdjoinsBlock(handle: HTMLElement, blockId: string): boolean {
  const grid = handle.closest<HTMLElement>(COLUMN_GRID_SELECTOR);
  const dividerIndex = Number(handle.dataset.dividerIndex);
  if (!grid || !Number.isInteger(dividerIndex)) return false;
  const right = directColumns(grid)[dividerIndex + 1];
  return !!right && Array.from(right.querySelectorAll<HTMLElement>(`[data-sigma-doc-id="${CSS.escape(blockId)}"]`))
    .some((element) => !element.closest(DRAG_CHROME_SELECTOR));
}

function directColumns(grid: HTMLElement): HTMLElement[] {
  return Array.from(grid.children).filter((child): child is HTMLElement => (
    child instanceof HTMLElement && child.classList.contains(COLUMN_SELECTOR)
  ));
}

/**
 * The deepest independent column the pointer belongs to. The outer lane is chosen first, then the
 * walk descends only through grids hosted by that lane, so a narrower nested grid in a sibling
 * lane never wins by proximity. Gaps belong to the lane on their right.
 */
export function resolvePointerLaneColumn(
  owner: HTMLElement,
  clientX: number,
  clientY: number,
): PointerLaneColumn | null {
  const allGrids = Array.from(owner.querySelectorAll<HTMLElement>(COLUMN_GRID_SELECTOR));
  if (owner.matches(COLUMN_GRID_SELECTOR)) allGrids.unshift(owner);
  const candidatesInside = (container: HTMLElement, parentGrid: HTMLElement | null) => (
    allGrids
      .filter((grid) => container.contains(grid) && grid.parentElement?.closest(COLUMN_GRID_SELECTOR) === parentGrid)
      .map((grid) => ({ grid, rect: grid.getBoundingClientRect() }))
      .filter(({ rect }) => clientY >= rect.top && clientY <= rect.bottom && rect.width > 0)
      .sort((a, b) => (
        horizontalDistanceToRect(a.rect, clientX) - horizontalDistanceToRect(b.rect, clientX)
        || a.rect.width - b.rect.width
      ))
  );

  const outerGrid = owner.parentElement?.closest<HTMLElement>(COLUMN_GRID_SELECTOR) ?? null;
  let current = candidatesInside(owner, outerGrid)[0]?.grid ?? null;
  let resolved: PointerLaneColumn | null = null;
  while (current) {
    const columns = directColumns(current);
    if (columns.length === 0) break;
    const boxes = columns.map((column) => column.getBoundingClientRect());
    const lane = resolveInnerLaneProbe(boxes, clientX, resolved?.firstColumn ?? true);
    if (!lane) break;
    const column = columns[lane.laneIndex];
    resolved = {
      column,
      probeX: lane.probeX,
      laneLeft: lane.laneLeft,
      firstColumn: lane.firstColumn,
      dividerGap: lane.laneIndex > 0 ? boxes[lane.laneIndex].left - boxes[lane.laneIndex - 1].right : null,
    };
    current = candidatesInside(column, current)[0]?.grid ?? null;
  }
  return resolved;
}

export interface PointerLaneColumn {
  column: HTMLElement;
  probeX: number;
  laneLeft: number;
  firstColumn: boolean;
  /** 段の左が列境界のある段間なら、その幅 (画面 px)。1 段目・枠の内側の余白なら null。 */
  dividerGap: number | null;
}

/**
 * Resolve the pointer's outer lane first, then descend only through grids hosted by that lane.
 * This prevents a narrower nested grid in a sibling lane from winning by proximity.
 */
export function resolveInnerAffordanceProbe(
  owner: HTMLElement,
  clientX: number,
  clientY: number,
): { probeX: number; laneLeft: number; firstColumn: boolean; dividerGap?: number | null } | null {
  const lane = resolvePointerLaneColumn(owner, clientX, clientY);
  if (lane) {
    const resolved = { probeX: lane.probeX, laneLeft: lane.laneLeft, firstColumn: lane.firstColumn, dividerGap: lane.dividerGap };
    const list = resolveListProbeInside(lane.column, clientX, clientY);
    return list ? { ...list, firstColumn: resolved.firstColumn, dividerGap: resolved.dividerGap } : resolved;
  }

  const list = resolveListProbeInside(owner, clientX, clientY);
  if (list) return { ...list, firstColumn: true };
  const editors = editorsAtY(owner, clientY, clientX);
  return editors[0]?.rect
    ? {
        probeX: editors[0].rect.left + Math.min(8, editors[0].rect.width / 2),
        laneLeft: editors[0].rect.left,
        firstColumn: true,
      }
    : null;
}

function editorsAtY(root: HTMLElement, clientY: number, clientX: number) {
  return Array.from(root.querySelectorAll<HTMLElement>(".ProseMirror"))
    .flatMap((editor) => {
      const rect = visibleBlockClientRect(editor);
      return rect ? [{ editor, rect }] : [];
    })
    .filter(({ rect }) => clientY >= rect.top && clientY <= rect.bottom && rect.width > 0)
    .sort((a, b) => (
      horizontalDistanceToRect(a.rect, clientX) - horizontalDistanceToRect(b.rect, clientX)
      || a.rect.width - b.rect.width
    ));
}

function resolveListProbeInside(root: HTMLElement, clientX: number, clientY: number) {
  for (const { editor } of editorsAtY(root, clientY, clientX)) {
    const probe = resolveListItemAffordanceProbe(editor, clientX, clientY);
    if (probe) return probe;
  }
  return null;
}

function horizontalDistanceToRect(rect: Pick<DOMRect, "left" | "right">, clientX: number): number {
  if (clientX < rect.left) return rect.left - clientX;
  if (clientX > rect.right) return clientX - rect.right;
  return 0;
}

/**
 * ポインタ位置の落とし先候補。直下 → 段の左端のプローブ → 上下の隙間の順に拾う
 * (グリップのホバーと同じ順序で、同じ相手に解決する)。
 */
export function resolveDragHitAt(
  canvas: HTMLElement,
  document: SigmaDocument,
  index: DragIndex,
  clientX: number,
  clientY: number,
  columnProbeClientX: number,
): DragHit | null {
  const pointed = rawHitAt(canvas, document, index, clientX, clientY);
  const probeX = pointed ? clientX : columnProbeClientX;
  const direct = pointed ?? rawHitAt(canvas, document, index, columnProbeClientX, clientY);
  if (direct) {
    const lane = direct.kind === "unit"
      ? resolveLaneDropRow(canvas, document, index, direct.id, probeX, clientY)
      : null;
    if (lane) {
      return toDragHit(canvas, document, index, { kind: "unit", id: lane.id }, lane.gapEdge, { x: probeX, y: lane.clientY });
    }
    return toDragHit(canvas, document, index, direct, null, { x: probeX, y: clientY });
  }
  const gap = GAP_PROBE_PX * canvasLayoutScale(canvas);
  const above = rawHitAt(canvas, document, index, columnProbeClientX, clientY - gap);
  if (above) {
    return toDragHit(canvas, document, index, above, "bottom", { x: columnProbeClientX, y: clientY - gap });
  }
  const below = rawHitAt(canvas, document, index, columnProbeClientX, clientY + gap);
  return below ? toDragHit(canvas, document, index, below, "top", { x: columnProbeClientX, y: clientY + gap }) : null;
}

/**
 * 多段の段組そのものに当たった (段の中の空白・段間) ときの、ポインタの段の行。
 *
 * 段組の殻に当たったままだと、落とし先は「段組の前後」(全幅の横線) になり、短い段の下へ
 * 足せない。段間は右の段 (グリップのレーンと同じ規則) — その高さの行に当てれば、行の左端の
 * 帯として「ここに段を足す」縦線になる。行の下の空白はその段の最後の行の後ろ。
 */
function resolveLaneDropRow(
  canvas: HTMLElement,
  document: SigmaDocument,
  index: DragIndex,
  sectionId: string,
  clientX: number,
  clientY: number,
): { id: string; gapEdge: "bottom" | null; clientY: number } | null {
  if (index.units.get(sectionId)?.type !== "layoutSection") return null;
  const section = findBlock(document, sectionId);
  if (section?.type !== "layoutSection" || section.layout.columnCount <= 1) return null;
  const grid = blockElements(canvas, sectionId)
    .flatMap((element) => Array.from(element.querySelectorAll<HTMLElement>(COLUMN_GRID_SELECTOR))
      .filter((candidate) => candidate.closest("[data-sigma-doc-id]") === element))
    .find((candidate) => {
      const rect = visibleBlockClientRect(candidate);
      return !!rect && clientY >= rect.top && clientY <= rect.bottom;
    });
  const columns = grid ? directColumns(grid) : [];
  if (columns.length === 0) return null;
  const column = columns[Math.min(columns.length - 1, resolveInnerLaneIndex(
    columns.map((element) => element.getBoundingClientRect()),
    clientX,
  ))];
  const rows = Array.from(column.querySelectorAll<HTMLElement>("[data-sigma-doc-id]"))
    .flatMap((element) => {
      const id = element.getAttribute("data-sigma-doc-id") ?? "";
      const anchor = index.anchors.get(id);
      const rect = anchor?.container.kind === "layout" && anchor.container.ownerId === sectionId
        && !element.closest(DRAG_CHROME_SELECTOR)
        ? visibleBlockClientRect(element)
        : null;
      if (!rect) return [];
      // 段の直下のリストは掴めない入れ物。行としてはポインタに近い項目を使う (直接当てたときと同じ)。
      const rowId = index.units.has(id)
        ? id
        : element.tagName === "UL" || element.tagName === "OL" ? itemIdNearY(element, clientY) : null;
      return rowId && index.units.has(rowId) ? [{ id: rowId, rect }] : [];
    });
  if (rows.length === 0 || clientY < Math.min(...rows.map(({ rect }) => rect.top))) return null;
  const atRow = rows.find(({ rect }) => clientY >= rect.top && clientY <= rect.bottom);
  if (atRow) return { id: atRow.id, gapEdge: null, clientY };
  const last = rows
    .filter(({ rect }) => rect.bottom <= clientY)
    .sort((a, b) => b.rect.bottom - a.rect.bottom)[0];
  return last ? { id: last.id, gapEdge: "bottom", clientY: last.rect.bottom - 1 } : null;
}


const GHOST_STRIPPED_ATTRIBUTES = [
  "id",
  "data-sigma-doc-id",
  "data-problem-id",
  "data-flow-unit-id",
  "data-layout-section-id",
  "data-page-block",
  "contenteditable",
  "tabindex",
];

/**
 * 掴んだ単位の写し。本文の DOM を複製して紙面の中に置くので、フォントも数式もそのまま出る。
 * id と `data-sigma-doc-id` は落とす — 残すと計測やキャレットの経路が写しを本物と取り違える。
 */
export function createDragGhost(
  ownerDocument: Document,
  geometries: readonly DragUnitGeometry[],
): HTMLElement {
  const ghost = ownerDocument.createElement("div");
  ghost.className = "page-block-drag-ghost ProseMirror";
  ghost.setAttribute("aria-hidden", "true");
  const stripIds = (root: HTMLElement) => {
    for (const node of [root, ...Array.from(root.querySelectorAll<HTMLElement>("*"))]) {
      for (const attribute of GHOST_STRIPPED_ATTRIBUTES) {
        node.removeAttribute(attribute);
      }
      node.classList.remove("selected", "has-focus", "ProseMirror-focused");
    }
  };
  /** 連続する項目は元のリストの殻 (マーカーの種類・番号) ごと 1 つのリストに載せる。 */
  let listShell: { source: HTMLElement; clone: HTMLElement } | null = null;
  for (const geometry of geometries.slice(0, GHOST_UNIT_LIMIT)) {
    for (const element of geometry.elements) {
      const clone = element.cloneNode(true) as HTMLElement;
      clone.removeAttribute("style");
      stripIds(clone);
      const parentList = element.tagName === "LI" ? element.parentElement : null;
      if (parentList && (parentList.tagName === "OL" || parentList.tagName === "UL")) {
        if (!listShell || listShell.source !== parentList) {
          const shell = parentList.cloneNode(false) as HTMLElement;
          shell.removeAttribute("style");
          stripIds(shell);
          const position = Array.from(parentList.children).indexOf(element);
          if (parentList.tagName === "OL") {
            const start = Number.parseInt(parentList.getAttribute("start") ?? "1", 10);
            shell.setAttribute("start", String((Number.isFinite(start) ? start : 1) + Math.max(0, position)));
          }
          listShell = { source: parentList, clone: shell };
          ghost.append(shell);
        }
        listShell.clone.append(clone);
      } else {
        listShell = null;
        ghost.append(clone);
      }
    }
  }
  if (geometries.length > GHOST_UNIT_LIMIT) {
    ghost.dataset.more = String(geometries.length - GHOST_UNIT_LIMIT);
  }
  return ghost;
}
