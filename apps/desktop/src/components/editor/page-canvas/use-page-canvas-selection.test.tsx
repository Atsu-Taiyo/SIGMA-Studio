// @vitest-environment happy-dom
import { act, useLayoutEffect, type RefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Editor } from "@tiptap/core";
import { Schema } from "@tiptap/pm/model";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";

import type { SigmaCommentAnchor } from "@/features/document";
import type { OverlayShape } from "@/components/editor/overlay-canvas/types";
import type { OverlayModeStatus, OverlaySelectionSummary } from "@/components/editor/page-overlay-types";
import { createBlankDocument } from "@/lib/blank-document";

import { registerCaretSurface, type CaretSurfaceHandle } from "../text-flow/caret-router";
import type { PageCanvasSelectionExtension } from "./editor-extension";
import { usePageCanvasSelectionActions } from "./use-page-canvas-selection";

const shape = { id: "shape-1", type: "geo", x: 300, y: 400, props: { w: 100, h: 50, geo: "rectangle" } } as unknown as OverlayShape;
const selection = { selectedCount: 1, selectedShapeIds: ["shape-1"], selectedShapes: [shape] } as unknown as OverlaySelectionSummary;
/** 図形の真上の回転ハンドル (ズーム 100%)。 */
const ROTATE_HANDLE = { x: 329, y: 358, w: 42, h: 42 };
const extension: PageCanvasSelectionExtension = { createAction: () => ({ key: "ai", render: () => null }) };
const document_ = createBlankDocument();

let root: Root;
let owner: ReturnType<typeof usePageCanvasSelectionActions>;
const canvas = document.createElement("div");
canvas.getBoundingClientRect = () => new DOMRect(0, 0, 2000, 4000);
const canvasRef: RefObject<HTMLDivElement | null> = { current: canvas };

function Probe({ isWhiteboard = true, suppressed, status = null, selected = selection, math = null, layoutRevision = 1, selectionExtension = extension, comments = false, selectedId = null, overlayEditing = !math, blockHandleSelected, onCandidate, sigmaDocument = document_, zoom = 100, panX = 0, panY = 0 }: {
  sigmaDocument?: typeof document_;
  suppressed: boolean;
  isWhiteboard?: boolean;
  selectedId?: string | null;
  overlayEditing?: boolean;
  blockHandleSelected?: boolean;
  onCandidate?: (anchor: SigmaCommentAnchor | null) => void;
  status?: OverlayModeStatus | null;
  zoom?: number;
  panX?: number;
  panY?: number;
  selected?: OverlaySelectionSummary;
  math?: { id: string; tex: string; blockId: string; getCanonicalTex?: () => string } | null;
  selectionExtension?: PageCanvasSelectionExtension;
  comments?: boolean;
  layoutRevision?: number;
}) {
  const current = usePageCanvasSelectionActions({
    overlaySelection: selected,
    suppressSelectionActions: suppressed,
    pageOverlayEditing: overlayEditing,
    selectionExtension,
    selectedId,
    document: sigmaDocument,
    bodyOverlayModeStatus: status,
    overlayCommentAnchor: null,
    canvasRef,
    zoom,
    isWhiteboard,
    whiteboardPanX: panX,
    whiteboardPanY: panY,
    onCommentAnchorCandidateChange: onCandidate,
    isOverlayEditing: overlayEditing,
    onCommentAnchorRequest: comments ? () => {} : undefined,
    renderSelectionActions: undefined,
    selectedInlineMath: math,
    totalHeight: 4000,
    layoutRevision,
    blockHandleSelected,
  });
  useLayoutEffect(() => { owner = current; });
  return null;
}

async function render(props: Parameters<typeof Probe>[0]) {
  await act(async () => {
    root.render(<Probe {...props} />);
    // ポップオーバーの位置は次のフレームで測る。
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.createElement("div"));
});
afterEach(async () => { await act(async () => root.unmount()); });

it("gives floating content the shape popover's area only while the popover is shown", async () => {
  await render({ suppressed: false });
  expect(owner.selectionActionPopover).not.toBeNull();
  expect(owner.selectionControlsRects).toMatchObject([{ y: 400 - 80, h: 80 }, ROTATE_HANDLE]);

  // ⌘K を開いている間 (ポップオーバーを出さない) は、見えない帯を避けない。
  await render({ suppressed: true });
  expect(owner.selectionActionPopover).toBeNull();
  expect(owner.selectionControlsRects).toEqual([]);

  // 画像の切り抜き中もポップオーバーは出ない。
  await render({ suppressed: false, status: { id: "overlay.imageCropping" } as OverlayModeStatus });
  expect(owner.selectionControlsRects).toEqual([]);
});

// 図形を選んだまま道具を持つ・切り抜きを始めると、押したい所にカードが重なる。選択は残るので、終えたら戻す。
it.each<OverlayModeStatus>([
  { id: "overlay.graphEditing", labelId: "graphEditing" },
  { id: "overlay.originPicking", labelId: "originPicking" },
  { id: "overlay.graphFillPicking", labelId: "fillPicking" },
  { id: "overlay.curveDrawing", labelId: "polyline" },
  { id: "overlay.insertDrag", labelId: "placeShape" },
  { id: "overlay.select", labelId: "insert" },
])("puts the shape card away while the next press works on the paper ($id, $labelId)", async (status) => {
  await render({ suppressed: false, status: { id: "overlay.select", labelId: "select" } });
  expect(owner.selectionActionPopover).not.toBeNull();
  await render({ suppressed: false, status });
  expect(owner.selectionActionPopover).toBeNull();
  expect(owner.selectionControlsRects).toEqual([]);
  await render({ suppressed: false, status: { id: "overlay.select", labelId: "select" } });
  expect(owner.selectionActionPopover).not.toBeNull();
});

/** 図形のカードを置いたマウスの位置 (公開の型は left/top だけなので、中身を読む)。 */
const pointerOf = () => (owner.selectionActionPopover?.position as { pointer?: { x: number; y: number } } | undefined)?.pointer;

it.each([true, false])("anchors the shape menu to the bounds on whiteboards and to the pointer on paper (whiteboard=%s)", async (isWhiteboard) => {
  const target = document.createElement("div");
  canvas.append(target);
  document.body.append(canvas);
  try {
    await render({ isWhiteboard, suppressed: false, selected: { ...selection, selectedShapeIds: [], selectedCount: 0, selectedShapes: [] } });
    // 図形を押して選ぶ (押した瞬間に選択が変わる)。
    await act(async () => {
      target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 330, clientY: 420 }));
    });
    await render({ isWhiteboard, suppressed: false, selected: { ...selection, selectedShapeIds: ["shape-1", "pointer"] } });
    if (isWhiteboard) {
      expect(pointerOf()).toBeUndefined();
      expect(owner.selectionControlsRects).toMatchObject([{ y: 320, h: 80 }, ROTATE_HANDLE]);
    } else {
      expect(owner.selectionActionPopover?.position).toMatchObject({ pointer: { x: 330, y: 420 }, left: 342, top: 436 });
      // カードはマウスのそばに出る。図形の上に残る回転ハンドルも、別に避ける。
      expect(owner.selectionControlsRects).toMatchObject([{ x: 342, y: 436 }, ROTATE_HANDLE]);
    }

    // 用紙だけは、離した点へカードが移る。
    await act(async () => {
      target.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: 500, clientY: 600 }));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(pointerOf()).toEqual(isWhiteboard ? undefined : { x: 500, y: 600 });

    // カードそのものを押しても、カードは動かない。
    const card = document.createElement("div");
    card.className = "selection-action-popover";
    const button = document.createElement("button");
    card.append(button);
    canvas.append(card);
    await act(async () => {
      button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 900, clientY: 900 }));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(pointerOf()).toEqual(isWhiteboard ? undefined : { x: 500, y: 600 });
    card.remove();

    // マウスを使わずに (しばらく経ってから) 選択が変わったら、従来どおり図形の上に出す。
    await new Promise((resolve) => setTimeout(resolve, 600));
    await render({ isWhiteboard, suppressed: false });
    expect(pointerOf()).toBeUndefined();
    expect(owner.selectionControlsRects).toMatchObject([{ y: 400 - 80, h: 80 }, ROTATE_HANDLE]);
  } finally {
    target.remove();
    canvas.remove();
  }
});

it("projects the placed card's full bounds through zoom and pan and keeps the same rect while nothing moves", async () => {
  const props = { suppressed: false, zoom: 200, panX: 12, panY: -20 };
  await render(props);
  const bounds = { left: 300, top: 240, width: 360, height: 125 };
  await act(async () => owner.onOverlayCardBoundsChange?.(bounds));
  const first = owner.selectionControlsRects;
  expect(first[0]).toEqual({ x: 144, y: 130, w: 180, h: 62.5 });

  // 選択の要約が作り直されても (同じ図形・同じ位置)、同じ矩形を渡す。
  await render({ ...props, selected: { ...selection } });
  await act(async () => owner.onOverlayCardBoundsChange?.(bounds));
  expect(owner.selectionControlsRects).toBe(first);
});

it("reanchors selected math after a committed layout changes position without changing height", async () => {
  const node = document.createElement("span");
  node.className = "inline-math-node";
  node.dataset.id = "m1";
  let top = 220;
  node.getBoundingClientRect = () => new DOMRect(400, top, 40, 25);
  canvas.append(node);
  const math = { id: "m1", tex: "x", blockId: "p1" };
  try {
    await render({ suppressed: false, math, layoutRevision: 1 });
    expect(owner.selectionActionPopover?.position.top).toBe(174);
    top = 360;
    await render({ suppressed: false, math, layoutRevision: 2 });
    expect(owner.selectionActionPopover?.position.top).toBe(314);
    top = 440;
    await act(async () => {
      window.dispatchEvent(new Event("scroll"));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(owner.selectionActionPopover?.position.top).toBe(394);
    top = 520;
    await act(async () => {
      window.dispatchEvent(new Event("resize"));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(owner.selectionActionPopover?.position.top).toBe(474);
  } finally {
    node.remove();
  }
});

/** 紙面を縦に動かせる形で、選んだものを 1 つ置く。`moveTo` のあとの測り直しは、呼ぶ側が起こす。 */
async function withMovablePaper(kind: "figure" | "math" | "text", run: (paper: {
  viewport: HTMLElement;
  props: Parameters<typeof Probe>[0];
  moveTo: (y: number) => void;
  /** 本文の選択は、少し待ってから測る。 */
  settle: (change?: () => void) => Promise<void>;
}) => Promise<void>) {
  let paperTop = 0;
  const rect = () => new DOMRect(400, paperTop + 220, 40, 25);
  const still = canvas.getBoundingClientRect;
  canvas.getBoundingClientRect = () => new DOMRect(0, paperTop, 2000, 4000);
  const viewport = document.createElement("section");
  viewport.className = "editor-canvas";
  const block = document.createElement("p");
  block.dataset.sigmaDocId = "p1";
  block.textContent = "hello world";
  const math = document.createElement("span");
  math.className = "inline-math-node";
  math.dataset.id = "m1";
  math.getBoundingClientRect = rect;
  block.append(math);
  canvas.append(block);
  viewport.append(canvas);
  document.body.append(viewport);
  if (kind === "text") {
    const range = document.createRange();
    range.selectNodeContents(block);
    range.getClientRects = () => [rect()] as unknown as DOMRectList;
    range.getBoundingClientRect = rect;
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  }
  const props = {
    figure: { suppressed: false },
    math: { suppressed: false, math: { id: "m1", tex: "x", blockId: "p1" } },
    text: { suppressed: false, overlayEditing: false },
  }[kind];
  try {
    await run({
      viewport,
      props,
      moveTo: (y) => { paperTop = y; },
      settle: (change) => act(async () => {
        change?.();
        await new Promise((resolve) => setTimeout(resolve, 200));
      }),
    });
  } finally {
    window.getSelection()!.removeAllRanges();
    canvas.getBoundingClientRect = still;
    block.remove(); canvas.remove(); viewport.remove();
  }
}

it.each(["figure", "math", "text"] as const)("follows the paper when a pocket or a sidebar resizes only its visible area: %s", async (kind) => {
  // 窓の大きさもスクロールも変わらない。届くのは、紙面の見える範囲の大きさの知らせだけ。
  const watched = new Map<Element, Set<() => void>>();
  vi.stubGlobal("ResizeObserver", class {
    readonly notify: () => void;
    constructor(notify: () => void) { this.notify = notify; }
    observe(target: Element) { watched.set(target, (watched.get(target) ?? new Set()).add(this.notify)); }
    unobserve() {}
    disconnect() { watched.forEach((listeners) => listeners.delete(this.notify)); }
  });
  try {
    await withMovablePaper(kind, async ({ viewport, props, moveTo, settle }) => {
      await render(props);
      await settle();
      const before = owner.selectionActionPopover!.position.top;
      moveTo(88);
      await settle(() => watched.get(viewport)?.forEach((notify) => notify()));
      expect(owner.selectionActionPopover!.position.top).toBe(before + 88);
      await act(async () => root.render(null));
      expect(watched.get(viewport)?.size).toBe(0);
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([["the zoom", { zoom: 125 }], ["the layout of the body", { layoutRevision: 2 }]])("follows the selected text when %s moves it without touching the selection", async (_, change) => {
  await withMovablePaper("text", async ({ props, moveTo, settle }) => {
    await render(props);
    await settle();
    const before = owner.selectionActionPopover!.position.top;
    moveTo(60);
    await render({ ...props, ...change });
    await settle();
    expect(owner.selectionActionPopover!.position.top).toBe(before + 60);
  });
});

it("hands a retained range back to the editing math's current draft", async () => {
  const block = document.createElement("p");
  block.dataset.sigmaDocId = "p1";
  const node = document.createElement("span");
  node.className = "inline-math-node";
  node.dataset.id = "m1";
  node.dataset.sigmaDocMathInline = "";
  node.dataset.tex = "old";
  node.textContent = "old";
  node.getBoundingClientRect = () => new DOMRect(400, 220, 40, 25);
  block.append(node); canvas.append(block); document.body.append(canvas);
  let draft = "old";
  const math = { id: "m1", tex: "old", blockId: "p1", getCanonicalTex: () => draft };
  const selectionExtension: PageCanvasSelectionExtension = {
    createAction: (source) => ({ key: source.kind, render: () => null }),
  };
  try {
    await render({ suppressed: false, math, selectionExtension, comments: true });
    const range = document.createRange();
    range.selectNode(node);
    range.getClientRects = () => [node.getBoundingClientRect()] as unknown as DOMRectList;
    range.getBoundingClientRect = () => node.getBoundingClientRect();
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    await act(async () => {
      document.dispatchEvent(new Event("selectionchange"));
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(owner.selectionActionPopover?.extensionAction?.key).toBe("textRange");
    node.classList.add("editing");
    draft = String.raw`\boldsymbol{new}`;
    await render({ suppressed: false, math: { ...math, tex: "new" }, selectionExtension, comments: true });
    await act(async () => {
      document.dispatchEvent(new Event("selectionchange"));
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    await render({ suppressed: false, math: { ...math, tex: "new" }, selectionExtension, comments: true });
    expect(owner.selectionActionPopover?.extensionAction?.key).toBe("inlineMath");
    expect(owner.selectionActionPopover?.commentAnchor).toMatchObject({ type: "inlineMath", tex: draft, quote: `$${draft}$` });
  } finally {
    window.getSelection()!.removeAllRanges(); block.remove(); canvas.remove();
  }
});

// カーソルを置いただけでは何も浮かべない。画像などを丸ごと選んだとき・つまみで選んだブロックは今までどおり。
const bodySchema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "text*", attrs: { sigmaDocId: { default: "" } } },
    figure: { group: "block", atom: true, selectable: true, attrs: { sigmaDocId: { default: "" } } },
    text: {},
  },
});
const bodyState = () => EditorState.create({
  doc: bodySchema.node("doc", null, [
    bodySchema.node("paragraph", { sigmaDocId: "p1" }, [bodySchema.text("hello world")]),
    bodySchema.node("figure", { sigmaDocId: "fig1" }),
    bodySchema.node("paragraph", { sigmaDocId: "p2" }, [bodySchema.text("second")]),
  ]),
});
const trailingAnchor = () => (owner.selectionActionPopover?.position as { trailing?: unknown } | undefined)?.trailing;
const caretAt = (position: number) => {
  const state = bodyState();
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, position)));
};
const textSelected = (from: number, to: number) => {
  const state = bodyState();
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
};
const nodeSelected = () => {
  const state = bodyState();
  return state.apply(state.tr.setSelection(NodeSelection.create(state.doc, state.doc.child(0).nodeSize)));
};

interface BodyEditor { state: EditorState; isFocused: boolean }

async function withBodyBlocks(run: (editor: BodyEditor) => Promise<void>, state: EditorState, isFocused = true) {
  const paragraph = document.createElement("p");
  paragraph.dataset.sigmaDocId = "p1";
  paragraph.getBoundingClientRect = () => new DOMRect(100, 200, 400, 24);
  const figure = document.createElement("div");
  figure.dataset.sigmaDocId = "fig1";
  figure.getBoundingClientRect = () => new DOMRect(100, 300, 200, 100);
  const view = document.createElement("div");
  view.append(paragraph, figure);
  canvas.append(view);
  document.body.append(canvas);
  const editor = { isDestroyed: false, isFocused, state, view: { dom: view, hasFocus: (): boolean => editor.isFocused } };
  const unregister = registerCaretSurface({ editor: editor as unknown as Editor, addressAt: () => null } as unknown as CaretSurfaceHandle);
  try {
    await run(editor);
  } finally {
    unregister();
    view.remove();
    canvas.remove();
  }
}

const bodyDocument = { ...document_, content: [
  { type: "paragraph", id: "p1", children: [{ type: "text", text: "hello world" }] },
  { type: "paragraph", id: "fig1", children: [{ type: "text", text: "" }] },
  { type: "paragraph", id: "p2", children: [{ type: "text", text: "second" }] },
] } as typeof document_;

it("floats no AI/comment chip for a caret alone, but still offers the block as the comment candidate", async () => {
  const candidates: Array<SigmaCommentAnchor | null> = [];
  await withBodyBlocks(async () => {
    const props = { suppressed: false, sigmaDocument: bodyDocument, selectedId: "p1", overlayEditing: false, comments: true, onCandidate: (anchor: SigmaCommentAnchor | null) => candidates.push(anchor) };
    await render(props);
    expect(owner.selectionActionPopover).toBeNull();
    // コメント欄の「コメントを追加」は、カーソルのあるブロックを付け先にする (浮かぶ操作だけを消す)。
    expect(candidates.at(-1)).toMatchObject({ type: "block", blockId: "p1" });
  }, caretAt(3));
});

it("keeps the trailing chip for a whole-block (node) selection and for a block picked with the handle", async () => {
  await withBodyBlocks(async () => {
    await render({ suppressed: false, sigmaDocument: bodyDocument, selectedId: "fig1", overlayEditing: false, comments: true });
    expect(owner.selectionActionPopover?.extensionAction?.key).toBe("ai");
    expect(trailingAnchor()).toBeDefined();
    expect(owner.selectionActionPopover?.commentAnchor).toMatchObject({ type: "block", blockId: "fig1" });
  }, nodeSelected());

  // つまみで選ぶとフォーカスは外れるが、編集面の選択はカーソルのまま残る。それでもチップは出す。
  await withBodyBlocks(async () => {
    await render({ suppressed: false, sigmaDocument: bodyDocument, selectedId: "p1", overlayEditing: false, comments: true });
    expect(owner.selectionActionPopover).toBeNull();
    await render({ suppressed: false, sigmaDocument: bodyDocument, selectedId: "p1", overlayEditing: false, comments: true, blockHandleSelected: true });
    expect(trailingAnchor()).toBeDefined();
    await render({ suppressed: false, sigmaDocument: bodyDocument, selectedId: "p1", overlayEditing: false, comments: true, blockHandleSelected: false });
    expect(owner.selectionActionPopover).toBeNull();
  }, caretAt(3));
});

it("re-reads the editor selection when it moves without the selected block changing", async () => {
  await withBodyBlocks(async (editor) => {
    await render({ suppressed: false, sigmaDocument: bodyDocument, selectedId: "p1", overlayEditing: false, comments: true });
    expect(owner.selectionActionPopover).toBeNull();
    // 同じ p1 を選んだまま、カーソルが別のブロックへ移った (選んだブロックはカーソルのあるブロックではなくなる)。
    editor.state = caretAt(20);
    await act(async () => {
      document.dispatchEvent(new Event("selectionchange"));
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    expect(trailingAnchor()).toBeDefined();
    // カーソルが p1 へ戻れば、また浮かべない。
    editor.state = caretAt(2);
    await act(async () => {
      document.dispatchEvent(new Event("selectionchange"));
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    expect(owner.selectionActionPopover).toBeNull();
  }, caretAt(3));
});

// 書式のカードは選び終えてから出す。それまでの間 (ドラッグの間ずっと)、ブロックのチップを代わりに見せない。
it("floats no whole-block chip while text of the block is being selected", async () => {
  await withBodyBlocks(async (editor) => {
    const props = { suppressed: false, sigmaDocument: bodyDocument, selectedId: "p1", overlayEditing: false, comments: true };
    await render(props);
    for (const to of [4, 6, 9]) {
      editor.state = textSelected(2, to);
      await act(async () => {
        document.dispatchEvent(new Event("selectionchange"));
        await new Promise((resolve) => setTimeout(resolve, 80));
      });
      expect(owner.selectionActionPopover).toBeNull();
    }
    // つまみでブロックごと選べば、文の選択が残っていてもチップを出す。
    await render({ ...props, blockHandleSelected: true });
    expect(trailingAnchor()).toBeDefined();
  }, caretAt(2));
});

// 開いた直後の `selectedId` はアプリが入れた最初の本文で、触っていない編集面の選択はそれと同じ所とは限らない
// (教材が囲みで始まれば題の中、区切り線で始まれば区切り線そのもの)。食い違っても、まだ何も選んでいない。
const freshPage = { suppressed: false, sigmaDocument: bodyDocument, selectedId: "p1", overlayEditing: false, comments: true };
const focusMoved = () => act(async () => {
  document.dispatchEvent(new Event("focusin"));
  await new Promise((resolve) => setTimeout(resolve, 80));
});

it.each([
  ["a caret in another block", () => caretAt(20)],
  ["a whole block", nodeSelected],
])("floats nothing on a freshly opened page whose untouched editor holds %s", async (_, state) => {
  const candidates: Array<SigmaCommentAnchor | null> = [];
  await withBodyBlocks(async () => {
    await render({ ...freshPage, onCandidate: (anchor) => candidates.push(anchor) });
    await focusMoved();
    expect(owner.selectionActionPopover).toBeNull();
    expect(candidates.at(-1)).toMatchObject({ type: "block", blockId: "p1" });
    // つまみで選んだら出し、選び終えたら元へ戻る。
    await render({ ...freshPage, blockHandleSelected: true });
    expect(trailingAnchor()).toBeDefined();
    await render({ ...freshPage, blockHandleSelected: false });
    expect(owner.selectionActionPopover).toBeNull();
  }, state(), false);
});

it("floats the chip once the untouched editor's whole block is really picked", async () => {
  await withBodyBlocks(async (editor) => {
    await render({ ...freshPage, selectedId: "fig1" });
    expect(owner.selectionActionPopover).toBeNull();
    // 押して選んでも編集面の選択は前と同じなので、フォーカスが来たことだけで見分ける。
    editor.isFocused = true;
    await focusMoved();
    expect(trailingAnchor()).toBeDefined();
    // AI の入力欄などへ移っても、選んだものは選んだまま。
    editor.isFocused = false;
    await focusMoved();
    expect(trailingAnchor()).toBeDefined();
  }, nodeSelected(), false);
});

it("floats the chip for a block picked by its frame on a freshly opened page", async () => {
  await withBodyBlocks(async () => {
    await render(freshPage);
    expect(owner.selectionActionPopover).toBeNull();
    // 問題や囲みの枠を押すと、本文にフォーカスは来ないまま、選んだブロックだけが変わる。
    await render({ ...freshPage, selectedId: "fig1" });
    expect(trailingAnchor()).toBeDefined();
  }, caretAt(3), false);
});
