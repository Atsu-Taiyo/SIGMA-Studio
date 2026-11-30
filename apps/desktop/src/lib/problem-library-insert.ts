import {
  documentFontReferences,
  inlineNodesToPlainText,
  isWhiteboardPageLayout,
  normalizeOverlaySnapshot,
  normalizePageLayout,
  type DocumentBlockClock,
  type DocumentFontReference,
  type InlineNode,
  type OverlayShape,
  type OverlaySnapshot,
  type SigmaBlock,
  type SigmaDocument,
} from "@/features/document";
import { getFirstContentLineTitleNodes } from "@/lib/document-title";
import { cloneDocumentBlocksForPaste, cloneOverlayShapesForPaste, createOverlayClipboardPayload } from "@/lib/editor-clipboard";
import type { Translate } from "@/lib/i18n";
import { collectMaterialBlockIds } from "@/lib/materials";
import { withoutSolutions } from "@/lib/problem-library-provider";
import { getProblemNumberMap } from "@/lib/problem-numbering";

/**
 * 問題ライブラリの問題を、いま開いている教材の本文へ差し込む。
 *
 * ライブラリの問題は 1 問で 1 つの教材として届く。新しい教材として開くときはそのまま使えるが、
 * 既存の教材へ入れるには (1) id を振り直し、(2) 図形を本文と一緒に運び、(3) 書体の参照を
 * 引き継ぐ必要がある。ここは文書だけを扱い、画面・計測・保存には触れない。
 */

/** 本文のどこへ入れるか。`after` の相手が消えていたら末尾に入れる。 */
export type ProblemInsertPosition =
  | { at: "start" }
  | { at: "end" }
  | { at: "after"; blockId: string };

/** 取り込み先の教材の、本文の並びの 1 行。間に差し込む位置を選ぶための目印。 */
export interface ProblemInsertRow {
  id: string;
  type: SigmaBlock["type"];
  /** 種別と番号 (「問題 2」「見出し」など)。 */
  title: string;
  /** 中身の冒頭の 1 行を素の文字にしたもの (数式は `$tex$`)。読み上げ用の名前にも使う。無いブロックもある。 */
  excerpt?: string;
  /** 同じ 1 行の表示用。数式を含むときだけ持ち、`inlineNodesToPlainText` すると `excerpt` になる。 */
  excerptNodes?: InlineNode[];
}

export interface ProblemInsertTarget {
  rows: ProblemInsertRow[];
  /** 既定の位置。選択中のブロックがあればその後、無ければ末尾。 */
  defaultPosition: ProblemInsertPosition;
}

export interface PreparedProblemInsertion {
  blocks: SigmaBlock[];
  shapes: OverlayShape[];
  assets: OverlaySnapshot["assets"];
  fontReferences: DocumentFontReference[];
}

const FONT_REFERENCES_KEY = "sigma.font-references";
/** `documentFontReferences` はこれを超えた配列を丸ごと無効にする。足して超えるなら足さない。 */
const MAX_FONT_REFERENCES = 32;

/** 本文へ差し込める教材か。ホワイトボードと、紙面の座標が正本の取り込み (PDF・PowerPoint) には本文の並びが無い。 */
export function canInsertProblemsInto(document: SigmaDocument): boolean {
  return !isWhiteboardPageLayout(normalizePageLayout(document.pageLayout))
    && document.metadata?.source?.layoutMode !== "fixedOverlay";
}

export function problemInsertPositionKey(position: ProblemInsertPosition): string {
  return position.at === "after" ? `after:${position.blockId}` : position.at;
}

/**
 * 取り込み先の本文を、位置を選ぶための行にする。見出し・本文・箱・区切り線など、問題でないブロックも
 * 行にするので、その前後へも入れられる。空の段落だけは目印にならないので行にしない
 * (空行のあたりへは、その上の行を選べば入る)。
 */
export function describeProblemInsertTarget(
  document: SigmaDocument,
  selectedBlockId: string | null,
  t: Translate<"editor">,
): ProblemInsertTarget {
  const rows: ProblemInsertRow[] = [];
  // 番号は紙面に出ているものと同じにする (番号を出さない問題は数えず、指定された番号はそのまま)。
  const problemNumbers = getProblemNumberMap(document.content);
  let selectedRowId: string | null = null;
  let lastRowId: string | null = null;
  let selectionSeen = false;
  for (const block of document.content) {
    const row = describeBlock(document, block, problemNumbers.get(block.id), t);
    if (row) {
      rows.push(row);
      lastRowId = row.id;
    }
    if (!selectionSeen && selectedBlockId && blockContainsId(block, selectedBlockId)) {
      selectionSeen = true;
      // 空の段落を選んでいるときは、その直前の行の後 (= その空行のあたり) に入れる。
      selectedRowId = lastRowId;
    }
  }
  const defaultPosition: ProblemInsertPosition = !selectionSeen || rows.length === 0 ? { at: "end" }
    : selectedRowId === null ? { at: "start" }
      : selectedRowId === rows[rows.length - 1].id ? { at: "end" }
        : { at: "after", blockId: selectedRowId };
  return { rows, defaultPosition };
}

/**
 * ライブラリの教材を、差し込める部品にする。id はすべて振り直すので、同じ問題を 2 回入れても衝突しない。
 *
 * 図形は本文のブロックへ繋がっている前提 (`connectLibraryFigures` を先に通す)。繋がっていない図形は
 * 元の紙面の座標しか持たず、別の教材では意味を成さないので、最初のブロックへ繋ぎ直す。
 * `includeSolution: false` では解答と、解答に繋がった図形を運ばない。
 */
export function prepareProblemInsertion(
  source: SigmaDocument,
  options: { includeSolution: boolean },
): PreparedProblemInsertion {
  const sourceContent = options.includeSolution ? source.content : withoutSolutions(source).content;
  const keptIds = new Set(collectMaterialBlockIds(sourceContent));
  const droppedIds = new Set(collectMaterialBlockIds(source.content).filter((id) => !keptIds.has(id)));

  const blocks = cloneDocumentBlocksForPaste(sourceContent);
  const sourceIds = collectMaterialBlockIds(sourceContent);
  const clonedIds = collectMaterialBlockIds(blocks);
  const blockIdMap: Record<string, string> = {};
  sourceIds.forEach((id, index) => {
    if (clonedIds[index]) blockIdMap[id] = clonedIds[index];
  });
  remapColumnStartIds(blocks, blockIdMap);

  const snapshot = normalizeOverlaySnapshot(source.pageLayout?.overlay?.overlaySnapshot);
  const carried = dropShapesOfRemovedBlocks(snapshot.shapes, droppedIds);
  const usedAssetIds = new Set(carried.flatMap(shapeAssetIds));
  const pasted = cloneOverlayShapesForPaste(
    createOverlayClipboardPayload(carried, Object.fromEntries(
      Object.entries(snapshot.assets).filter(([assetId]) => usedAssetIds.has(assetId)),
    )),
    { x: 0, y: 0 },
    { anchorBlockIdMap: blockIdMap, dropBlockAnchors: true },
  );
  const firstBlockId = blocks[0]?.id;
  const pastedIds = new Set(pasted.shapes.map((shape) => shape.id));
  const shapes = pasted.shapes.map((shape): OverlayShape => {
    const connected = shape.anchor?.type === "block" || (shape.anchor?.type === "shape" && pastedIds.has(shape.anchor.shapeId));
    if (connected || !firstBlockId) return shape;
    return { ...shape, anchor: { type: "block", blockId: firstBlockId, dx: 0, dy: 0 } } as OverlayShape;
  });

  return { blocks, shapes, assets: pasted.assets, fontReferences: documentFontReferences(snapshot) };
}

/** 差し込む部品を教材へ入れる。入れた最上位ブロックの id も返す (選択と表示位置に使う)。 */
export function insertPreparedProblem(
  document: SigmaDocument,
  prepared: PreparedProblemInsertion,
  position: ProblemInsertPosition,
  clock: DocumentBlockClock,
): { document: SigmaDocument; insertedBlockIds: string[] } {
  if (prepared.blocks.length === 0) return { document, insertedBlockIds: [] };
  const content = [...document.content];
  content.splice(resolveInsertIndex(content, position), 0, ...prepared.blocks);
  const now = clock.now();
  let next: SigmaDocument = { ...document, content, updatedAt: now };

  const hasOverlayParts = prepared.shapes.length > 0 || Object.keys(prepared.assets).length > 0;
  const currentSnapshotInput = document.pageLayout?.overlay?.overlaySnapshot;
  const fontReferences = mergeFontReferences(currentSnapshotInput, prepared.fontReferences);
  if (hasOverlayParts || fontReferences) {
    const pageLayout = normalizePageLayout(document.pageLayout);
    const current = normalizeOverlaySnapshot(pageLayout.overlay?.overlaySnapshot);
    next = {
      ...next,
      pageLayout: {
        ...pageLayout,
        overlay: {
          ...pageLayout.overlay,
          overlaySnapshot: {
            ...current,
            shapes: [...current.shapes, ...prepared.shapes],
            assets: { ...current.assets, ...prepared.assets },
            ...(fontReferences ? { extensions: { ...current.extensions, [FONT_REFERENCES_KEY]: fontReferences } } : {}),
          },
          updatedAt: now,
        },
      },
    };
  }
  return { document: next, insertedBlockIds: prepared.blocks.map((block) => block.id) };
}

function resolveInsertIndex(content: readonly SigmaBlock[], position: ProblemInsertPosition): number {
  if (position.at === "start") return 0;
  if (position.at === "after") {
    const index = content.findIndex((block) => block.id === position.blockId);
    if (index >= 0) return index + 1;
  }
  // 末尾: 最後の空行でないブロックの直後。教材の終わりに残してある空行は終わりのままにする。
  for (let index = content.length - 1; index >= 0; index -= 1) {
    if (!isBlankLine(content[index])) return index + 1;
  }
  // 空行しか無い教材 (作ったばかり) では先頭へ入れ、空行は入力の続きとして下に残す。
  return 0;
}

/** すでにある参照は残し、まだ無い書体だけ足す。足すものが無ければ undefined (教材に触れない)。 */
function mergeFontReferences(
  currentSnapshot: OverlaySnapshot | undefined,
  incoming: readonly DocumentFontReference[],
): unknown[] | undefined {
  if (incoming.length === 0) return undefined;
  const raw = currentSnapshot?.extensions?.[FONT_REFERENCES_KEY];
  const existing: unknown[] = Array.isArray(raw) ? raw : [];
  const known = new Set(documentFontReferences(currentSnapshot).map((reference) => reference.family));
  const added: DocumentFontReference[] = [];
  for (const reference of incoming) {
    if (known.has(reference.family) || existing.length + added.length >= MAX_FONT_REFERENCES) continue;
    known.add(reference.family);
    added.push({ family: reference.family, resourceId: reference.resourceId });
  }
  return added.length > 0 ? [...existing, ...added] : undefined;
}

/** 運ばないブロックに繋がった図形と、その図形に付いている図形 (グループの部品・図形への錨) を外す。 */
function dropShapesOfRemovedBlocks(shapes: readonly OverlayShape[], droppedBlockIds: ReadonlySet<string>): OverlayShape[] {
  if (droppedBlockIds.size === 0) return [...shapes];
  const dropped = new Set(shapes
    .filter((shape) => shape.anchor?.type === "block" && droppedBlockIds.has(shape.anchor.blockId))
    .map((shape) => shape.id));
  for (let changed = dropped.size > 0; changed;) {
    changed = false;
    for (const shape of shapes) {
      if (dropped.has(shape.id)) continue;
      const followsDropped = (shape.parentId !== undefined && dropped.has(shape.parentId))
        || (shape.anchor?.type === "shape" && dropped.has(shape.anchor.shapeId));
      if (followsDropped) {
        dropped.add(shape.id);
        changed = true;
      }
    }
  }
  return shapes.filter((shape) => !dropped.has(shape.id));
}

function shapeAssetIds(shape: OverlayShape): string[] {
  if (shape.type === "image") return [shape.props.assetId];
  if (shape.type === "graph3dShape" && shape.props.previewAssetId) return [shape.props.previewAssetId];
  return [];
}

/** 段組は段の先頭を id で持つ。振り直した id へ合わせないと段の切れ目を失う。 */
function remapColumnStartIds(value: unknown, blockIdMap: Readonly<Record<string, string>>): void {
  if (Array.isArray(value)) {
    value.forEach((item) => remapColumnStartIds(item, blockIdMap));
    return;
  }
  if (!value || typeof value !== "object") return;
  const node = value as { type?: unknown; layout?: { columnStartIds?: unknown } };
  if (node.type === "layoutSection" && Array.isArray(node.layout?.columnStartIds)) {
    node.layout.columnStartIds = node.layout.columnStartIds.map((id) => typeof id === "string" ? blockIdMap[id] ?? id : id);
  }
  for (const child of Object.values(value)) remapColumnStartIds(child, blockIdMap);
}

function describeBlock(document: SigmaDocument, block: SigmaBlock, problemNumber: number | undefined, t: Translate<"editor">): ProblemInsertRow | null {
  if (isBlankLine(block)) return null;
  // 冒頭の 1 行は教材名を本文から導くときと同じ正規化で取る (装飾を落とし、数式は割らない)。
  const nodes = getFirstContentLineTitleNodes({ ...document, content: [block] });
  return {
    id: block.id,
    type: block.type,
    title: blockKindLabel(block, problemNumber, t),
    ...(nodes ? {
      excerpt: inlineNodesToPlainText(nodes),
      ...(nodes.some((node) => node.type === "mathInline") ? { excerptNodes: nodes } : {}),
    } : {}),
  };
}

function blockKindLabel(block: SigmaBlock, problemNumber: number | undefined, t: Translate<"editor">): string {
  switch (block.type) {
    case "problem": return problemNumber === undefined ? t("block.problem") : t("outline.problem", { number: problemNumber });
    case "section": return t("block.section");
    case "heading": return t("block.heading");
    case "layoutSection": return t("block.columns", { columns: block.layout.columnCount });
    case "list": return t("outline.list");
    case "boxBlock": return t("outline.box");
    case "quote": return t("block.quote");
    case "codeBlock": return t("block.code");
    case "divider": return t("slash.block.divider.displayName");
    default: return t("outline.paragraph");
  }
}

/** 空の段落。位置の目印にも、末尾の判定にも使わない。 */
function isBlankLine(block: SigmaBlock): boolean {
  return block.type === "paragraph" && plainText(block.children).trim() === "";
}

/** 文字と数式 (TeX) を文書順に拾う。ブロックの種別を知らなくても読めるよう、構造を素直に辿る。 */
function plainText(value: unknown): string {
  const parts: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (record.type === "text" && typeof record.text === "string") {
      parts.push(record.text);
      return;
    }
    if (record.type === "mathInline" && typeof record.tex === "string") {
      parts.push(record.tex);
      return;
    }
    for (const child of Object.values(record)) {
      if (child && typeof child === "object") walk(child);
    }
  };
  walk(value);
  return parts.join("");
}

function blockContainsId(block: SigmaBlock, id: string): boolean {
  return block.id === id || collectMaterialBlockIds([block]).includes(id);
}
