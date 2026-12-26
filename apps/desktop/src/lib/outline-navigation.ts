import type { SigmaDocument } from "@/features/document";
import { isOverlayRichTextShape } from "@/features/drawing";
import { createTranslator, DEFAULT_LOCALE, type Translate } from "@/lib/i18n";
import { collectOutline } from "@/lib/document-tree";

/** 字下げの段数の上限。見出しは 3 段、その下の問題でもう 1 段。 */
export const OUTLINE_NAVIGATION_MAX_DEPTH = 3;

export interface OutlineNavigationItem {
  /** 本文のブロック id。`document.getElementById` でそのまま飛べる。文字の箱の見出し (`box`) では一覧の中での名前。 */
  id: string;
  title: string;
  kind: "section" | "heading" | "problem";
  /** 字下げの段 (0 始まり)。教材で使われている最も大きい見出しを 0 とする。 */
  depth: number;
  /** 見出し番号 (`document.metadata.headingNumbering` が有効なときだけ)。 */
  number?: string;
  /** 紙に置いた文字の箱の見出しなら、その箱と、箱の中で何番目の見出しか (0 始まり)。箱の中のブロックは id なしで描かれる。 */
  box?: { id: string; index: number };
}

export interface OutlineNavigationOptions {
  /** ブロック種別の表示名を引く翻訳関数。省略時は日本語。 */
  t?: Translate<"editor">;
  /** `getHeadingNumberMap` の結果。 */
  headingNumbers?: ReadonlyMap<string, string>;
  /** 紙に置いた文字の箱の見出しも、本文の項目の後に足す。紙の上の順に並べるのは、箱の位置を知っている画面 (`NotebookOutline`)。 */
  boxes?: boolean;
}

/**
 * 画面のアウトライン (キャンバス左上の OutlineDock) に出す、見出し・節・問題の一覧。
 *
 * 範囲は `collectOutline(document, { includeLayoutHeadings: true })` と同じで、段組みの入れ物
 * そのもの (「2段組み」) だけ除く — 飛び先にしても本文の位置が分かるだけで、見出しではない。
 * `collectOutline` は AI / MCP も使うので戻り値の形は変えず、字下げに要る見出しの段はここで
 * 本文から引き直す。
 */
export function buildOutlineNavigation(
  document: SigmaDocument,
  options: OutlineNavigationOptions = {},
): OutlineNavigationItem[] {
  const t = options.t ?? createTranslator(DEFAULT_LOCALE, "editor");
  const entries = collectOutline(document, { t, includeLayoutHeadings: true });
  const levels = collectHeadingLevels(document);
  const boxHeadings = options.boxes ? collectBoxHeadings(document) : [];

  let shallowestLevel = 3;
  for (const level of [...levels.values(), ...boxHeadings.map((heading) => heading.level)]) {
    if (level < shallowestLevel) {
      shallowestLevel = level;
    }
  }

  const items: OutlineNavigationItem[] = [];
  // 直前の見出しの段。問題はその 1 段下に置く (見出しが無ければ左端)。
  let headingDepth = -1;
  for (const entry of entries) {
    if (entry.type === "problem") {
      items.push({
        id: entry.id,
        title: entry.title,
        kind: "problem",
        depth: Math.min(headingDepth + 1, OUTLINE_NAVIGATION_MAX_DEPTH),
      });
      continue;
    }
    if (entry.type !== "section" && entry.type !== "heading") {
      continue;
    }
    const depth = Math.max(0, (levels.get(entry.id) ?? 1) - shallowestLevel);
    headingDepth = depth;
    const number = options.headingNumbers?.get(entry.id);
    items.push({
      id: entry.id,
      title: entry.title,
      kind: entry.type,
      depth,
      ...(number ? { number } : {}),
    });
  }
  for (const { box, title, level } of boxHeadings) {
    items.push({ id: `${box.id}#${box.index}`, title: title || t("block.heading"), kind: "heading", depth: level - shallowestLevel, box });
  }
  return items;
}

function collectBoxHeadings(document: SigmaDocument) {
  const shapes = document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
  return shapes.flatMap((shape) => isOverlayRichTextShape(shape) && !shape.hidden
    ? shape.props.blocks.filter((block) => block.type === "heading").map((block, index) => ({
      box: { id: shape.id, index },
      title: block.children.map((child) => ("text" in child ? child.text : "")).join(""),
      level: block.level,
    }))
    : []);
}

/** 節 (section) は H1 と同じ段として数える (見出し番号の振り方と同じ)。 */
function collectHeadingLevels(document: SigmaDocument): Map<string, 1 | 2 | 3> {
  const levels = new Map<string, 1 | 2 | 3>();
  for (const block of document.content) {
    if (block.type === "section") {
      levels.set(block.id, 1);
    } else if (block.type === "heading") {
      levels.set(block.id, block.level);
    } else if (block.type === "layoutSection") {
      for (const child of block.children) {
        if (child.type === "heading") {
          levels.set(child.id, child.level);
        }
      }
    }
  }
  return levels;
}
