import { finishTextPointerSelection } from "../text-pointer-selection";
import type { Editor } from "@tiptap/core";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import type { MouseEvent as ReactMouseEvent } from "react";

import type { CaretAddress } from "@/features/text-editing";

import {
  getCaretSurface,
  getCaretSurfaces,
  subscribeCaretSurfaceUnregister,
  type CaretSurfaceHandle,
} from "./caret-router";
import { posAtClientPoint } from "./pos-at-client-point";
import { retainedSelectionFingerprint } from "./retained-selection-fingerprint";

const SELECTION_SYNC_META = "sigmaBoxFragmentSelectionSync";
/** 枠の続きへ選択を写しただけの操作。利用者が選び直したのではないので「今いるブロック」を変えない。 */
export const SELECTION_MIRROR_META = "sigmaBoxFragmentSelectionMirror";

/** 断片跨ぎ選択が面に求めるもの。面そのものは `caret-router` が持つ。 */
type BoxFragmentSelectionHandle = CaretSurfaceHandle;

interface ActiveBoxFragmentSelection {
  canvas: Element | null;
  anchor: CaretAddress;
  boxId: string;
  head: CaretAddress;
  fingerprint: string;
}

const listeners = new Set<() => void>();
let activeSelection: ActiveBoxFragmentSelection | null = null;

subscribeCaretSurfaceUnregister((handle) => {
  if (activeSelection && handle.boxIds.includes(activeSelection.boxId)) {
    refreshBoxFragmentSelectionSurfaces();
  }
});

let refreshQueued = false;

/** Replica churn must not discard the logical selection. Resolve it after the commit. */
export function refreshBoxFragmentSelectionSurfaces(): void {
  if (!activeSelection || refreshQueued) return;
  refreshQueued = true;
  queueMicrotask(() => {
    refreshQueued = false;
    if (!activeSelection) return;
    const selection = activeSelection;
    const { boxId, anchor, head, fingerprint } = selection;
    const handles = boxHandles(boxId);
    const owner = handles.find(handle => handle.surface.kind !== "fragmentReplica") ?? handles[0];
    if (!owner || handles.some(handle =>
      retainedSelectionFingerprint([handle.editor.state.doc], anchor, head) !== fingerprint)) {
      clearBoxFragmentSelection();
      return;
    }
    const anchorPos = owner.posFor(anchor);
    const headPos = owner.posFor(head);
    const nextAnchor = anchorPos == null ? null : owner.addressAt(anchorPos);
    const nextHead = headPos == null ? null : owner.addressAt(headPos);
    if (!nextAnchor || !nextHead) {
      clearBoxFragmentSelection();
      return;
    }
    syncSelection(selection, owner, false);
  });
}

/** Keep fixed logical endpoints only while the selected blocks retain their content. */
export function validateBoxFragmentSelectionTransaction(editor: Editor, transaction: Transaction): void {
  const surface = getCaretSurface(editor);
  if (!activeSelection || !surface || (!surface.boxIds.includes(activeSelection.boxId) && !surface.ownsBlock(activeSelection.boxId))
    || (activeSelection.canvas && !activeSelection.canvas.contains(editor.view.dom))) return;
  if (!transaction.docChanged) {
    if (transaction.selectionSet && editor.isFocused && !transaction.getMeta(SELECTION_SYNC_META)) {
      const anchor = surface.posFor(activeSelection.anchor);
      const head = surface.posFor(activeSelection.head);
      if (anchor === null || head === null
        || transaction.selection.from !== Math.min(anchor, head)
        || transaction.selection.to !== Math.max(anchor, head)) clearBoxFragmentSelection();
    }
    return;
  }
  if (retainedSelectionFingerprint([transaction.doc], activeSelection.anchor, activeSelection.head) !== activeSelection.fingerprint) {
    clearBoxFragmentSelection();
    return;
  }
  refreshBoxFragmentSelectionSurfaces();
}

export function subscribeBoxFragmentSelection(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function clearBoxFragmentSelection(): void {
  if (!activeSelection) {
    return;
  }
  const handles = boxHandles(activeSelection.boxId);
  activeSelection = null;
  for (const handle of handles) {
    const editor = handle.editor;
    editor.view.dom.removeAttribute("data-box-fragment-span");
    if (!editor.isDestroyed && !editor.isFocused && !editor.state.selection.empty) {
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(editor.state.selection.head)))
        .setMeta(SELECTION_SYNC_META, true));
    }
  }
  listeners.forEach((listener) => listener());
}

export function clearBoxFragmentSelectionForCanvas(canvas: Element | null): void {
  if (canvas && activeSelection?.canvas === canvas) clearBoxFragmentSelection();
}

export function clearBoxFragmentSelectionOnOutsideFocus(editor: Editor): void {
  const surface = getCaretSurface(editor);
  if (activeSelection && ((!surface?.boxIds.includes(activeSelection.boxId) && !surface?.ownsBlock(activeSelection.boxId))
    || (activeSelection.canvas && !activeSelection.canvas.contains(editor.view.dom)))) {
    clearBoxFragmentSelection();
  }
}

export function startBoxFragmentPointerSelection(
  event: ReactMouseEvent<HTMLElement>,
  editor: Editor,
): boolean {
  if (event.button !== 0 || event.defaultPrevented || event.target instanceof Element === false) {
    return false;
  }
  const boxId = getFragmentedBoxId(event.target);
  const participants = boxId ? boxHandles(boxId, editor.view.dom.closest(".page-canvas")) : [];
  const startHandle = getCaretSurface(editor);
  if (!boxId || !startHandle || participants.length <= 1) {
    return false;
  }
  const startPosition = positionAtPoint(startHandle, event.clientX, event.clientY);
  const anchor = startPosition === null ? null : startHandle.addressAt(startPosition);
  if (!anchor) {
    return false;
  }

  event.preventDefault();
  editor.view.focus();
  applySelection(boxId, anchor, anchor, startHandle);
  const origin = { x: event.clientX, y: event.clientY };
  const ownerWindow = editor.view.dom.ownerDocument.defaultView ?? window;

  const update = (clientX: number, clientY: number) => {
    const target = handleAtPoint(participants, boxId, clientX, clientY) ?? startHandle;
    const position = positionAtPoint(target, clientX, clientY);
    const head = position === null ? null : target.addressAt(position);
    if (head) {
      applySelection(boxId, anchor, head, startHandle);
    }
  };
  let dragging = false;
  const onMouseMove = (moveEvent: MouseEvent) => {
    dragging ||= Math.abs(moveEvent.clientX - origin.x) > 2 || Math.abs(moveEvent.clientY - origin.y) > 2;
    if (dragging) {
      moveEvent.preventDefault();
      update(moveEvent.clientX, moveEvent.clientY);
    }
  };
  const onMouseUp = (upEvent: MouseEvent) => {
    update(upEvent.clientX, upEvent.clientY);
    if (dragging || Math.abs(upEvent.clientX - origin.x) > 2 || Math.abs(upEvent.clientY - origin.y) > 2) {
      // All replicas carry the same logical range; the first selected replica owns its start.
      const first = participants.find(handle => !handle.editor.state.selection.empty);
      finishTextPointerSelection(first?.editor ?? editor, upEvent);
    }
    ownerWindow.removeEventListener("mousemove", onMouseMove);
  };
  ownerWindow.addEventListener("mousemove", onMouseMove);
  ownerWindow.addEventListener("mouseup", onMouseUp, { once: true });
  return true;
}

/**
 * ページ・段をまたぐ枠の中に収まる選択。正本と続きの複製のすべてに同じ範囲を張る。
 * 枠の外まで伸びる選択は本文の連なり (`text-run-span.ts`) が持つ。
 */
export function selectWithinBoxFragments(
  boxId: string,
  anchor: CaretAddress,
  head: CaretAddress,
  focused: CaretSurfaceHandle,
): void {
  applySelection(boxId, anchor, head, focused);
}

/** 2 点がどちらも、続きの複製を持つ同じ枠の中にあるなら、その枠の id。 */
export function commonFragmentedBoxId(
  owner: CaretSurfaceHandle,
  anchor: CaretAddress,
  head: CaretAddress,
): string | null {
  return fragmentReplicasOf(owner).find((replica) => (
    replica.ownsBlock(anchor.blockId) && replica.ownsBlock(head.blockId)
  ))?.surface.blockId ?? null;
}

/** 正本の面が持つ枠の、続きの複製。 */
export function fragmentReplicasOf(owner: CaretSurfaceHandle): CaretSurfaceHandle[] {
  const canvas = owner.editor.view.dom.closest(".page-canvas");
  return getCaretSurfaces().filter((handle) => (
    handle.surface.kind === "fragmentReplica"
    && handle.surface.blockId !== undefined
    && owner.ownsBlock(handle.surface.blockId)
    && (!canvas || canvas.contains(handle.editor.view.dom))
  ));
}

/** 続きの複製が写している、本文の面。複製でなければ null。 */
export function fragmentReplicaOwner(replica: CaretSurfaceHandle): CaretSurfaceHandle | null {
  const { kind, blockId } = replica.surface;
  if (kind !== "fragmentReplica" || blockId === undefined) return null;
  const canvas = replica.editor.view.dom.closest(".page-canvas");
  return getCaretSurfaces().find((handle) => (
    handle.textRun !== null && handle.ownsBlock(blockId)
    && (!canvas || canvas.contains(handle.editor.view.dom))
  )) ?? null;
}

const mirroredReplicas = new Set<Editor>();

/**
 * 枠の外まで伸びる選択を、枠の続きの複製にも写す。正本の続きの部分は切り抜かれて見えないので、
 * 写さないと、選ばれているのに次のページの枠の中だけ色が付かない。
 */
export function syncFragmentMirrors(): Range[] {
  const ranges: Range[] = [];
  const mirrored = new Set<Editor>();
  for (const replica of getCaretSurfaces()) {
    if (replica.surface.kind !== "fragmentReplica" || replica.editor.view.hasFocus()) continue;
    const boxId = replica.surface.blockId;
    const owner = fragmentReplicaOwner(replica);
    if (!boxId || !owner || activeSelection?.boxId === boxId || !showsSelection(owner.editor)) continue;
    const range = mirroredRange(owner.editor, replica.editor, boxId);
    if (!range) continue;
    try {
      const { doc, selection } = replica.editor.state;
      const next = TextSelection.between(doc.resolve(range.from), doc.resolve(range.to));
      if (next.empty) continue;
      if (!next.eq(selection)) {
        replica.editor.view.dispatch(replica.editor.state.tr.setSelection(next).setMeta(SELECTION_MIRROR_META, true));
      }
      const start = replica.editor.view.domAtPos(next.from);
      const end = replica.editor.view.domAtPos(next.to);
      const domRange = replica.editor.view.dom.ownerDocument.createRange();
      domRange.setStart(start.node, start.offset);
      domRange.setEnd(end.node, end.offset);
      ranges.push(domRange);
      replica.editor.view.dom.setAttribute("data-text-run-span", "");
      replica.editor.view.dom.setAttribute("data-selection-mirror", "");
      mirrored.add(replica.editor);
    } catch {
      // ページ割りの途中で入れ替わる複製。次の更新で写し直す。
    }
  }
  for (const editor of mirroredReplicas) {
    if (mirrored.has(editor) || editor.isDestroyed) continue;
    editor.view.dom.removeAttribute("data-text-run-span");
    editor.view.dom.removeAttribute("data-selection-mirror");
    const { doc, selection, tr } = editor.state;
    if (!editor.view.hasFocus() && !selection.empty && !editor.view.dom.hasAttribute("data-box-fragment-span")) {
      editor.view.dispatch(tr.setSelection(TextSelection.near(doc.resolve(selection.head))).setMeta(SELECTION_MIRROR_META, true));
    }
  }
  mirroredReplicas.clear();
  mirrored.forEach((editor) => mirroredReplicas.add(editor));
  return ranges;
}

/** 写しを作り直す必要があるか。枠がページをまたがない教材では何もしない。 */
export function hasFragmentMirrorWork(): boolean {
  return mirroredReplicas.size > 0
    || getCaretSurfaces().some((handle) => handle.surface.kind === "fragmentReplica");
}

function showsSelection(editor: Editor): boolean {
  const dom = editor.view.dom;
  return !editor.state.selection.empty
    && (editor.view.hasFocus() || dom.hasAttribute("data-text-run-span") || dom.hasAttribute("data-held-body-selection"));
}

/** 正本の選択のうち枠に入る部分を、複製の位置に直す。 */
function mirroredRange(owner: Editor, replica: Editor, boxId: string): { from: number; to: number } | null {
  const source = blockRange(owner, boxId);
  const copy = blockRange(replica, boxId);
  if (!source || !copy || source.to - source.from !== copy.to - copy.from) return null;
  const { from, to } = owner.state.selection;
  const start = Math.max(from, source.from);
  const end = Math.min(to, source.to);
  return end > start ? { from: start - source.from + copy.from, to: end - source.from + copy.from } : null;
}

function blockRange(editor: Editor, blockId: string): { from: number; to: number } | null {
  let range: { from: number; to: number } | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (range) return false;
    if (node.attrs.sigmaDocId === blockId) range = { from: pos, to: pos + node.nodeSize };
    return !range && !node.isTextblock;
  });
  return range;
}

export function getBoxFragmentSelectionRanges(): Range[] {
  return getBoxFragmentSelectionPieces().map(({ range }) => range);
}

/** 枠の断片ごとの範囲。 */
export function getBoxFragmentSelectionPieces(): Array<{ editor: Editor; range: Range }> {
  if (!activeSelection) {
    return [];
  }
  const ranges: Array<{ editor: Editor; range: Range }> = [];
  for (const handle of boxHandles(activeSelection.boxId)) {
    const anchor = handle.posFor(activeSelection.anchor);
    const head = handle.posFor(activeSelection.head);
    if (anchor === null || head === null || anchor === head) {
      continue;
    }
    try {
      const from = handle.editor.view.domAtPos(Math.min(anchor, head));
      const to = handle.editor.view.domAtPos(Math.max(anchor, head));
      const range = handle.editor.view.dom.ownerDocument.createRange();
      range.setStart(from.node, from.offset);
      range.setEnd(to.node, to.offset);
      ranges.push({ editor: handle.editor, range });
    } catch {
      // A replica may be lazily unmounted while scrolling; the remaining visible
      // replicas still paint the logical selection.
    }
  }
  return ranges;
}

function applySelection(
  boxId: string,
  anchorPoint: CaretAddress,
  headPoint: CaretAddress,
  focused: BoxFragmentSelectionHandle,
  focusEditor = true,
): void {
  if (anchorPoint.blockId === headPoint.blockId && anchorPoint.offset === headPoint.offset) {
    const position = focused.posFor(anchorPoint);
    if (position !== null) {
      try {
        const selection = TextSelection.near(focused.editor.state.doc.resolve(position), 1);
        focused.editor.view.dispatch(focused.editor.state.tr.setSelection(selection).setMeta(SELECTION_SYNC_META, true));
        if (focusEditor && !focused.editor.view.hasFocus()) {
          focused.editor.view.focus();
        }
      } catch {
        // A pagination commit may replace this replica between down and up.
      }
    }
    clearBoxFragmentSelection();
    return;
  }
  const fingerprint = retainedSelectionFingerprint([focused.editor.state.doc], anchorPoint, headPoint);
  if (fingerprint === null) {
    clearBoxFragmentSelection();
    return;
  }
  activeSelection = { anchor: anchorPoint, boxId, head: headPoint, fingerprint, canvas: focused.editor.view.dom.closest(".page-canvas") };
  syncSelection(activeSelection, focused, focusEditor);
}

function syncSelection(selection: ActiveBoxFragmentSelection, focused: BoxFragmentSelectionHandle, focusEditor: boolean): void {
  const { boxId, anchor: anchorPoint, head: headPoint } = selection;
  for (const handle of boxHandles(boxId)) {
    const anchor = handle.posFor(anchorPoint);
    const head = handle.posFor(headPoint);
    if (anchor === null || head === null) {
      continue;
    }
    try {
      const selection = TextSelection.between(
        handle.editor.state.doc.resolve(anchor),
        handle.editor.state.doc.resolve(head),
      );
      if (!selection.eq(handle.editor.state.selection)) {
        handle.editor.view.dispatch(handle.editor.state.tr.setSelection(selection).setMeta(SELECTION_SYNC_META, true));
      }
      handle.editor.view.dom.toggleAttribute("data-box-fragment-span", !selection.empty);
    } catch {
      // Ignore a stale replica during a pagination re-render.
    }
  }
  if (focusEditor && !focused.editor.view.hasFocus()) {
    focused.editor.view.focus();
  }
  listeners.forEach((listener) => listener());
}

function boxHandles(boxId: string, canvas = activeSelection?.canvas): BoxFragmentSelectionHandle[] {
  return getCaretSurfaces().filter(handle => (
    (handle.boxIds.includes(boxId) || handle.ownsBlock(boxId))
    && (!canvas || canvas.contains(handle.editor.view.dom))
  ));
}

function getFragmentedBoxId(target: Element): string | null {
  return target.closest<HTMLElement>("[data-box-fragment-source-id]")?.dataset.boxFragmentSourceId
    ?? target.closest<HTMLElement>(".editor-box-fragment-viewport[data-box-source-id]")?.dataset.boxSourceId
    ?? null;
}

function handleAtPoint(
  participants: readonly BoxFragmentSelectionHandle[],
  boxId: string,
  x: number,
  y: number,
): BoxFragmentSelectionHandle | null {
  let nearest: { distance: number; handle: BoxFragmentSelectionHandle } | null = null;
  for (const handle of participants) {
    const rect = visibleBoxRect(handle, boxId);
    if (!rect) {
      continue;
    }
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
      return handle;
    }
    const distance = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
    if (!nearest || distance < nearest.distance) {
      nearest = { distance, handle };
    }
  }
  return nearest?.handle ?? null;
}

export function visibleBoxRect(
  handle: BoxFragmentSelectionHandle,
  boxId: string,
): { bottom: number; left: number; right: number; top: number } | null {
  const viewport = handle.editor.view.dom.closest<HTMLElement>(
    `.editor-box-fragment-viewport[data-box-source-id="${CSS.escape(boxId)}"]`,
  );
  if (viewport) {
    return viewport.getBoundingClientRect();
  }
  const source = handle.editor.view.dom.querySelector<HTMLElement>(
    `[data-box-fragment-source-id="${CSS.escape(boxId)}"]`,
  );
  if (!source) {
    return null;
  }
  const rect = source.getBoundingClientRect();
  const visibleHeight = Number.parseFloat(
    getComputedStyle(source).getPropertyValue("--text-flow-box-fragment-visible-height"),
  );
  if (!Number.isFinite(visibleHeight)) {
    return { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left };
  }
  // 可視高さはズーム前の canvas px、矩形は client px。実寸との比で倍率を取る
  // (`clip-path` は `offsetHeight` を変えないので、比は純粋な表示倍率になる)。
  const scale = source.offsetHeight > 0 ? rect.height / source.offsetHeight : 1;
  const zoomScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return {
    top: rect.top,
    right: rect.right,
    bottom: Math.min(rect.bottom, rect.top + Math.max(0, visibleHeight) * zoomScale),
    left: rect.left,
  };
}

function positionAtPoint(handle: BoxFragmentSelectionHandle, x: number, y: number): number | null {
  return posAtClientPoint(handle.editor.view, x, y);
}
