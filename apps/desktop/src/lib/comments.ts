import type {
  SigmaBlock,
  SigmaCommentAnchor,
  SigmaCommentThread,
  SigmaDocument,
  InlineNode,
} from "@/features/document";
import { collectBlocksById, findBlock } from "@/lib/document-tree";
import { createTranslator, DEFAULT_LOCALE, type Translate } from "@/lib/i18n";

export const DEFAULT_COMMENT_COLOR = "#f2b705";

/** コメントの一覧に出すもの。`mentions` は、宛先のある未解決のものだけ。 */
export type CommentView = "open" | "mentions" | "all";

/**
 * 宛先のあるスレッドか。自分が誰か分かれば自分宛てだけを、分からないとき (サインインしていないファイル) は宛先を問わず数える。
 */
export function commentThreadMentions(thread: SigmaCommentThread, userId?: string): boolean {
  return thread.messages.some((message) => message.body.some((node) => (
    node.type === "text" && Boolean(node.mentionUserId) && (!userId || node.mentionUserId === userId)
  )));
}

/** それぞれの見せ方で出るスレッドの数。 */
export function countCommentThreads(threads: readonly SigmaCommentThread[] = [], userId?: string): Record<CommentView, number> {
  const open = threads.filter((thread) => !thread.resolved);
  return { open: open.length, mentions: open.filter((thread) => commentThreadMentions(thread, userId)).length, all: threads.length };
}

/** 選べる見せ方。`open` しか無いときは、切り替えを出さなくてよい。 */
export function commentViewsFor(counts: Record<CommentView, number>): CommentView[] {
  return (["open", "mentions", "all"] as const).filter((view) => view === "open" || counts[view] > (view === "all" ? counts.open : 0));
}

/** 選んであった見せ方が、もう選べなければ (宛先のあるコメントが無くなったなど) 未解決に戻る。 */
export function shownCommentView(view: CommentView, counts: Record<CommentView, number>): CommentView {
  return commentViewsFor(counts).includes(view) ? view : "open";
}

/** その見せ方で一覧に出るスレッド。選んでいるものは、どの見せ方でも出したままにする。 */
export function visibleCommentThreads(
  threads: readonly SigmaCommentThread[] = [],
  { activeThreadId, view = "open", userId }: { activeThreadId?: string | null; view?: CommentView; userId?: string } = {},
): SigmaCommentThread[] {
  const shown = shownCommentView(view, countCommentThreads(threads, userId));
  return threads.filter((thread) => (
    thread.id === activeThreadId ||
    shown === "all" ||
    (!thread.resolved && (shown === "open" || commentThreadMentions(thread, userId)))
  ));
}

export function isInlineBodyEmpty(children: readonly InlineNode[]): boolean {
  return children.every((child) => {
    if (child.type === "text") {
      return child.text.trim().length === 0;
    }
    return child.tex.trim().length === 0;
  });
}

export function inlineNodesToCommentText(children: readonly InlineNode[]): string {
  return children
    .map((child) => child.type === "text" ? child.text : `$${child.tex}$`)
    .join("")
    .trim();
}

export function getCommentAnchorQuote(anchor: SigmaCommentAnchor): string {
  if (anchor.type === "textRange") {
    return anchor.quote;
  }
  if (anchor.type === "inlineMath" || anchor.type === "overlayMath") {
    return anchor.quote || anchor.tex || "";
  }
  return anchor.quote ?? "";
}

/**
 * コメントが何に付いているかの表示名。
 *
 * `t` は任意。省略時は日本語で解決する — 既存の呼び出しとテストを無傷にするため
 * (表示する側は必ず `useT("editor")` の `t` を渡すこと)。
 */
export function getCommentAnchorLabel(
  anchor: SigmaCommentAnchor,
  document?: SigmaDocument,
  t: Translate<"editor"> = createTranslator(DEFAULT_LOCALE, "editor"),
): string {
  if (document && isCommentAnchorOrphan(document, anchor)) {
    return t("comment.anchor.orphan");
  }

  if (anchor.type === "textRange") {
    return t("comment.anchor.textRange");
  }
  if (anchor.type === "inlineMath") {
    return t("comment.anchor.inlineMath");
  }
  if (anchor.type === "overlayMath") {
    return t("comment.anchor.overlayMath");
  }
  if (anchor.type === "canvasRegion") return t("comment.anchor.canvasRegion");
  if (anchor.type === "document") return t("comment.anchor.document");
  if (anchor.type === "overlayShape") {
    return anchor.shapeIds.length > 1
      ? t("comment.anchor.shapes", { shapes: anchor.shapeIds.length })
      : t("comment.anchor.shape");
  }
  return t("comment.anchor.block");
}

export function getCommentThreadsForBlock(
  threads: readonly SigmaCommentThread[],
  blockId: string,
): SigmaCommentThread[] {
  return threads.filter((thread) => {
    const anchor = thread.anchor;
    if (anchor.type === "block") {
      return anchor.blockId === blockId;
    }
    if (anchor.type === "inlineMath") {
      return anchor.blockId === blockId;
    }
    if (anchor.type === "textRange") {
      return anchor.start.blockId === blockId || anchor.end.blockId === blockId;
    }
    return false;
  });
}

export function getCommentThreadsForInlineMath(
  threads: readonly SigmaCommentThread[],
  mathInlineId: string,
): SigmaCommentThread[] {
  return threads.filter((thread) => thread.anchor.type === "inlineMath" && thread.anchor.mathInlineId === mathInlineId);
}

export function getCommentThreadsForOverlayShape(
  threads: readonly SigmaCommentThread[],
  shapeId: string,
): SigmaCommentThread[] {
  return threads.filter((thread) => (
    (thread.anchor.type === "overlayShape" && thread.anchor.shapeIds.includes(shapeId)) ||
    (thread.anchor.type === "overlayMath" && thread.anchor.shapeId === shapeId)
  ));
}

export function isCommentAnchorOrphan(document: SigmaDocument, anchor: SigmaCommentAnchor): boolean {
  if (anchor.type === "block") {
    return !hasBlock(document, anchor.blockId);
  }
  if (anchor.type === "textRange") {
    return !hasBlock(document, anchor.start.blockId) || !hasBlock(document, anchor.end.blockId);
  }
  if (anchor.type === "inlineMath") {
    return !hasInlineMath(document, anchor.blockId, anchor.mathInlineId);
  }
  if (anchor.type === "overlayMath") {
    return anchor.shapeId ? !hasOverlayShape(document, anchor.shapeId) : false;
  }
  if (anchor.type === "canvasRegion" || anchor.type === "document") return false;
  return !anchor.shapeIds.some((shapeId) => hasOverlayShape(document, shapeId));
}

/**
 * 文字の範囲の `offset` は、`$tex$` を含む平文の文字数。段落の中の改行 (`\n`) は数えない — 編集面では
 * 改行が文字ではなく `<br>` で、選択も本文の印も文字だけを数える。`text` の中の位置を `offset` に直す。
 */
export function commentOffsetAt(text: string, index: number): number {
  return text.slice(0, index).replaceAll("\n", "").length;
}

/**
 * `commentOffsetAt` の逆。`offset` が指す `text` の中の位置を返す。改行の前と後ろは同じ `offset` なので、
 * 範囲の始まりは改行の後ろ、終わりは改行の前に取る (選んだ文字だけを囲む)。
 */
export function commentTextIndexAt(text: string, offset: number, side: "start" | "end"): number {
  let index = 0;
  for (let seen = 0; index < text.length && seen < offset; index += 1) {
    if (text[index] !== "\n") seen += 1;
  }
  if (side === "start") {
    while (text[index] === "\n") index += 1;
  }
  return index;
}

export function createTextCommentAnchor(input: {
  endBlockId: string;
  endOffset: number;
  mathInlineIds?: string[];
  mathTex?: string[];
  quote: string;
  startBlockId: string;
  startOffset: number;
}): SigmaCommentAnchor {
  return {
    type: "textRange",
    start: {
      blockId: input.startBlockId,
      offset: Math.max(0, Math.floor(input.startOffset)),
    },
    end: {
      blockId: input.endBlockId,
      offset: Math.max(0, Math.floor(input.endOffset)),
    },
    quote: input.quote,
    mathInlineIds: uniqueNonEmpty(input.mathInlineIds),
    mathTex: uniqueNonEmpty(input.mathTex),
  };
}

function hasBlock(document: SigmaDocument, blockId: string): boolean {
  return findBlock(document, blockId) !== null;
}

function hasInlineMath(document: SigmaDocument, blockId: string, mathInlineId: string): boolean {
  const block = findBlock(document, blockId);
  if (!block) {
    return false;
  }
  const root: SigmaBlock = block.type === "listItem"
    ? { type: "list", id: blockId, listType: "bullet", items: [block] }
    : block;
  return [...collectBlocksById([root]).values()].some((candidate) => (
    "children" in candidate
    && candidate.children.some((child) => child.type === "mathInline" && child.id === mathInlineId)
  ));
}

function hasOverlayShape(document: SigmaDocument, shapeId: string): boolean {
  const shapes = document.pageLayout?.overlay?.overlaySnapshot?.shapes;
  return Array.isArray(shapes) && shapes.some((shape) => shape && typeof shape === "object" && "id" in shape && shape.id === shapeId);
}

function uniqueNonEmpty(values: readonly string[] | undefined): string[] | undefined {
  const unique = Array.from(new Set((values ?? []).map((value) => value.trim()).filter(Boolean)));
  return unique.length ? unique : undefined;
}
