import type { Editor } from "@tiptap/core";

import {
  resolveRunEditorAtPoint,
  type TextRunPointerHit,
} from "@/components/editor/page-canvas/text-run-selection";

import { fragmentReplicaOwner, fragmentReplicasOf, visibleBoxRect } from "./box-fragment-selection";
import { getCaretSurface, type CaretSurfaceHandle } from "./caret-router";
import { getEditorVisualRects } from "./editor-visual-rects";
import { posAtClientPoint } from "./pos-at-client-point";
import type { TextRunEditorHandle } from "./text-run-span";

interface DrawnRect {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** 画面に描かれているブロック 1 つ分。枠の続きは、写しの面に描かれている部分も数える。 */
interface DrawnBlock {
  handle: TextRunEditorHandle;
  /** 実際に描いている面。枠の続きなら複製、それ以外は本文の面。 */
  editor: Editor;
  rect: DrawnRect;
  /** 切り抜かれて一部だけ見えている。見える部分の外の高さは、隠れた本文を指してしまう。 */
  clipped: boolean;
}

export interface TextRunPointerTarget extends TextRunPointerHit {
  handle: TextRunEditorHandle;
  /** 実際に描いている面 (枠の続きなら複製)。 */
  editor: Editor;
  rect: DrawnRect;
}

/**
 * 画面の点を本文の位置へ直す唯一の入口。押した所も動かした先も必ずここを通すので、同じ点は
 * どちらの端になっても同じ所を指す。
 *
 * 点が描かれた本文の外なら、いちばん近いブロックへ寄せる。
 */
export function textRunTargetAtPoint(
  runEditors: readonly TextRunEditorHandle[],
  x: number,
  y: number,
): TextRunPointerTarget | null {
  const block = drawnBlockAtPoint(runEditors, x, y);
  if (!block) return null;
  const { rect } = block;
  const localY = block.clipped ? Math.min(Math.max(y, rect.top + 1), rect.bottom - 1) : y;
  const drawn = hitRangeAtPoint(block.editor, x, localY);
  const hit = drawn && toOwnerRange(block, drawn);
  return hit ? { unitId: block.handle.unitId, handle: block.handle, editor: block.editor, rect, ...hit } : null;
}

/** 押した面の中の点。複製の上なら本文の面の位置へ直す。 */
export function textRunTargetInEditor(editor: Editor, x: number, y: number): TextRunPointerTarget | null {
  const surface = getCaretSurface(editor);
  const handle = surface?.textRun ?? (surface && fragmentReplicaOwner(surface)?.textRun);
  if (!handle) return null;
  const block = { handle, editor };
  const drawn = hitRangeAtPoint(editor, x, y);
  const hit = drawn && toOwnerRange(block, drawn);
  return hit ? { unitId: handle.unitId, handle, editor, rect: editor.view.dom.getBoundingClientRect(), ...hit } : null;
}

/** 点が、描かれた本文の左右どちらの余白にあるか。本文の上下や本文の上なら null。 */
export function textRunMarginSide(target: TextRunPointerTarget, x: number, y: number): "left" | "right" | null {
  const { rect } = target;
  if (y < rect.top || y > rect.bottom) return null;
  return x < rect.left ? "left" : x > rect.right ? "right" : null;
}

function drawnBlockAtPoint(runEditors: readonly TextRunEditorHandle[], x: number, y: number): DrawnBlock | null {
  const blocks = runEditors.flatMap(drawnBlocks);
  const ownerDocument = runEditors[0]?.editor.view.dom.ownerDocument;
  const hitDom = ownerDocument?.elementFromPoint?.(x, y)?.closest(".ProseMirror") ?? null;
  const hitBlocks = hitDom ? blocks.filter((block) => block.editor.view.dom === hitDom) : [];
  const candidates = hitBlocks.length > 0 ? hitBlocks : blocks;
  const nearest = resolveRunEditorAtPoint(candidates.map(({ rect }, index) => ({ unitId: String(index), rect })), x, y);
  return nearest === null ? null : candidates[Number(nearest)] ?? null;
}

function drawnBlocks(handle: TextRunEditorHandle): DrawnBlock[] {
  const { editor } = handle;
  const surface = getCaretSurface(editor);
  const replicas = surface ? fragmentReplicasOf(surface) : [];
  if (!surface || replicas.length === 0) {
    return getEditorVisualRects(editor.view).map((rect) => ({ handle, editor, rect, clipped: false }));
  }
  const blocks: DrawnBlock[] = [];
  for (const child of Array.from(editor.view.dom.children)) {
    const full = child.getBoundingClientRect();
    if (full.width <= 0 || full.height <= 0) continue;
    const boxId = child instanceof HTMLElement ? child.dataset.boxFragmentSourceId : undefined;
    const visible = boxId ? visibleBoxRect(surface, boxId) : null;
    blocks.push({ handle, editor, rect: visible ?? full, clipped: visible !== null });
  }
  for (const replica of replicas) {
    const rect = visibleBoxRect(replica, replica.surface.blockId!);
    if (rect && rect.right > rect.left && rect.bottom > rect.top) {
      blocks.push({ handle, editor: replica.editor, rect, clipped: true });
    }
  }
  return blocks;
}

/** 数式の上なら数式を丸ごと、文字の上なら文字の間の 1 点。 */
function hitRangeAtPoint(editor: Editor, x: number, y: number): { from: number; to: number } | null {
  const { view } = editor;
  const formula = view.dom.ownerDocument.elementFromPoint?.(x, y)?.closest(".inline-math-node");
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
