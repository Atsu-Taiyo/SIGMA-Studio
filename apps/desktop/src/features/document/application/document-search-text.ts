import { normalizeOverlaySnapshot } from "../overlay-snapshot";
import { overlayTextBlockInlineRuns } from "../overlay-inline-projection";
import type { InlineNode, ListItemContinuationNode, ListNode, PageOverlay, SigmaDocument } from "../model";
import { listItemBodyBlocks } from "../model/blocks";

/** 本文検索の 1 行と、それを描いているもの。 */
export interface DocumentSearchLine {
  /** 行の中の連なり。題やタグのような飾りの無い文字は、1 つの文字にして入れる。 */
  children: readonly InlineNode[];
  /** 行を描いているブロック・リストの項目・問題・図形の ID。検証前の JSON で無ければ空。 */
  id: string;
  /** 図形の中の行か。`cellId` は表のセル。 */
  shape?: { cellId?: string };
  /** ヘッダー・フッターの中の行か。`page` はそのページ専用の文字。 */
  region?: { kind: "header" | "footer"; page?: number };
}

type Place = Pick<DocumentSearchLine, "region">;

/**
 * 教材の中で人が読む文字を、文書の順に 1 本の文字列へ並べる (ワークスペースの本文検索の索引)。
 *
 * ブロックの境目は改行にするので、検索語がブロックをまたいで一致することはない。
 */
export function documentSearchText(document: SigmaDocument): string {
  return documentSearchLines(document).map(({ children }) => lineText(children)).filter(Boolean).join("\n");
}

/**
 * 本文検索が読む行を、文書の順に返す。
 *
 * 本文のブロック・問題 (前文・問い・ヒント・解答とタグ)・枠・段組・引用・コード、紙面に置いた
 * 文字図形・吹き出し・表、ヘッダーとフッターを拾う。数式は TeX のまま入れる (「sin」「\sqrt」でも
 * 引けるように)。題名とコメントは入れない — 題名は一覧の題名検索が、コメントはコメント一覧が受け持つ。
 *
 * 読み込んだだけの JSON (検証前) を渡されても投げないよう、配列と文字列は必ず確かめてから読む。
 */
export function documentSearchLines(document: SigmaDocument): DocumentSearchLine[] {
  const lines: DocumentSearchLine[] = [];
  const content = Array.isArray(document?.content)
    ? document.content
    : legacyChapterContent(document);
  collectBlocks(content, lines);
  const pageLayout = document?.pageLayout;
  for (const kind of ["header", "footer"] as const) {
    const region = pageLayout?.[kind];
    if (!region) continue;
    collectBlocks(region.blocks, lines, { region: { kind } });
    // ページ専用の文字も引ける (共通の文字と同じ扱い)。
    if (Array.isArray(region.pageContents)) {
      for (const content of region.pageContents) collectBlocks(content?.blocks, lines, { region: { kind, page: content?.page } });
    }
    collectOverlay(region.overlay, lines, { region: { kind } });
  }
  collectOverlay(pageLayout?.overlay, lines);
  return lines;
}

/** 章立てを持っていた古い教材は、章の中身を順につないだものが本文 (`parseSigmaDocument` と同じ読み方)。 */
function legacyChapterContent(document: unknown): unknown[] {
  const chapters = (document as { chapters?: unknown } | null)?.chapters;
  if (!Array.isArray(chapters)) return [];
  return chapters.flatMap((chapter) => {
    const content = (chapter as { content?: unknown } | null)?.content;
    return Array.isArray(content) ? content : [];
  });
}

function collectBlocks(blocks: unknown, lines: DocumentSearchLine[], place?: Place): void {
  if (!Array.isArray(blocks)) return;
  for (const block of blocks) collectBlock(block, lines, place);
}

function collectBlock(value: unknown, lines: DocumentSearchLine[], place?: Place): void {
  if (typeof value !== "object" || value === null) return;
  const block = value as Record<string, unknown>;
  const line = { id: idOf(block), ...place };
  switch (block.type) {
    case "section":
      pushText(lines, line, typeof block.title === "string" ? block.title : "");
      return;
    case "heading":
    case "paragraph":
    case "codeBlock":
      pushInline(lines, line, block.children);
      return;
    case "list":
      collectListItems(block.items, lines, place);
      return;
    case "quote":
    case "boxBlock":
      if (block.type === "boxBlock") {
        pushInline(lines, line, block.title);
        pushInline(lines, line, block.subtitle);
      }
      collectBlocks(block.blocks, lines, place);
      return;
    case "layoutSection":
      collectBlocks(block.children, lines, place);
      return;
    case "problem":
      if (Array.isArray(block.tags)) pushText(lines, line, block.tags.filter((tag) => typeof tag === "string").join(" "));
      for (const area of ["lead", "prompt", "hints", "solution"] as const) collectBlocks(block[area], lines, place);
      return;
    default:
      // 区切り線など、文字を持たないブロック。
      return;
  }
}

function collectListItems(items: unknown, lines: DocumentSearchLine[], place?: Place): void {
  if (!Array.isArray(items)) return;
  for (const value of items) {
    if (typeof value !== "object" || value === null) continue;
    const item = value as Record<string, unknown>;
    pushInline(lines, { id: idOf(item), ...place }, item.children);
    // 続きブロックは見出し・段落・区切り線だけなので、ブロックとして読めば区切り線は自然に飛ぶ。
    // 入れ子のリストとの順は描く順 (`listItemBody`)。
    const body = listItemBodyBlocks({
      continuations: Array.isArray(item.continuations) ? item.continuations as ListItemContinuationNode[] : undefined,
      nested: Array.isArray(item.nested) ? item.nested as ListNode[] : undefined,
      nestedAfter: Array.isArray(item.nestedAfter) ? item.nestedAfter as number[] : undefined,
    });
    for (const block of body) {
      if (block !== null && typeof block === "object" && block.type === "list") {
        collectListItems((block as { items?: unknown }).items, lines, place);
      } else {
        collectBlocks([block], lines, place);
      }
    }
  }
}

function collectOverlay(overlay: PageOverlay | undefined, lines: DocumentSearchLine[], place?: Place): void {
  const snapshot = overlay?.overlaySnapshot;
  if (!snapshot) return;
  for (const shape of normalizeOverlaySnapshot(snapshot).shapes) {
    if (shape.type === "text" || shape.type === "callout") {
      for (const block of shape.props.blocks) pushInline(lines, { id: shape.id, shape: {}, ...place }, overlayTextBlockInlineRuns(block));
    } else if (shape.type === "tableShape") {
      for (const cell of shape.props.table.cells) {
        for (const content of cell.content) {
          pushInline(lines, { id: shape.id, shape: { cellId: cell.id }, ...place }, content.type === "trend" ? content.label : content.children);
        }
      }
    }
  }
}

function idOf(value: Record<string, unknown>): string {
  return typeof value.id === "string" ? value.id : "";
}

function pushText(lines: DocumentSearchLine[], line: Omit<DocumentSearchLine, "children">, text: string): void {
  pushInline(lines, line, [{ type: "text", text }]);
}

function pushInline(lines: DocumentSearchLine[], line: Omit<DocumentSearchLine, "children">, nodes: unknown): void {
  if (Array.isArray(nodes)) lines.push({ children: nodes as InlineNode[], ...line });
}

/** 1 つの行 (段落など) の中の連なり。書式で分かれた文字はそのままつなぎ、数式は前後に空白を置く。 */
function lineText(nodes: readonly InlineNode[]): string {
  let line = "";
  for (const node of nodes) {
    if (node?.type === "text" && typeof node.text === "string") line += node.text;
    else if (node?.type === "mathInline" && typeof node.tex === "string") line += ` ${node.tex} `;
  }
  return line.replace(/\s+/g, " ").trim();
}
