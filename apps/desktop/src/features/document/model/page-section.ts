import { sha256Hex } from "./sha256";
import type { PageSectionBlock, SigmaBlock, SigmaBodyBlock } from "./blocks";

export type { PageSectionBlock } from "./blocks";

/** 区間の開始の ID の頭。決まった作り方の ID もこの頭を持つ。 */
export const PAGE_SECTION_ID_PREFIX = "page_section_";

export function isPageSection(block: { type: string } | undefined | null): block is PageSectionBlock {
  return block?.type === "pageSection";
}

export interface SectionRun {
  section: PageSectionBlock;
  /** この開始から次の開始の直前までのブロック。空なら空の紙。 */
  blocks: SigmaBodyBlock[];
}

/**
 * 本文の並びを区間ごとに分ける (docs/sigma-doc-schema.md「区間」)。所属は並びだけで決まる。
 * 区間を持たない本文は空の配列。先頭が開始でない本文 (読み込みで直す前の形) は、先頭の開始より前のブロックを含めない。
 */
export function sectionsOf(content: readonly SigmaBlock[]): SectionRun[] {
  const runs: SectionRun[] = [];
  for (const block of content) {
    if (isPageSection(block)) runs.push({ section: block, blocks: [] });
    else runs.at(-1)?.blocks.push(block);
  }
  return runs;
}

/** 最上位のブロック ID → 区間の ID。区間を持たない本文では空。 */
export function sectionOfBlocks(content: readonly SigmaBlock[]): Map<string, string> {
  const owners = new Map<string, string>();
  let current: string | undefined;
  for (const block of content) {
    if (isPageSection(block)) current = block.id;
    else if (current) owners.set(block.id, current);
  }
  return owners;
}

export function hasPageSections(content: readonly SigmaBlock[]): boolean {
  return content.some(isPageSection);
}

/** 区間の開始を除いた本文。区間を知らない処理 (検索・書き出しの文章など) に渡す。 */
export function bodyBlocks(content: readonly SigmaBlock[]): SigmaBodyBlock[] {
  return content.filter((block): block is SigmaBodyBlock => !isPageSection(block));
}

/** 決まった作り方の区間の開始の ID。二つの端末が同時に作っても同じになる。 */
export function derivedSectionId(kind: "lead" | "empty" | "first" | "break", ...parts: string[]): string {
  return PAGE_SECTION_ID_PREFIX + sha256Hex([kind, ...parts].join("\0")).slice(0, 16);
}

export interface SectionRepair {
  content: SigmaBlock[];
  /** 直したこと。復旧と合流の報告に出す。 */
  repairs: Array<"lead" | "empty">;
}

/**
 * 区間の整った形を保つ (docs/sigma-doc-schema.md「整った形を保つ決まり」)。何度通しても結果は変わらない。
 * - 区間を持つのに先頭が開始でない → 先頭のブロックから決まる開始を入れる。その開始が既に後ろにあれば先頭へ動かす。
 * - 2.1 の (ホワイトボードでない) 本文が空 → 教材から決まる空の区間を 1 つ入れる (最後の紙は消えない)。
 */
export function settleSections(
  content: readonly SigmaBlock[],
  context: { docId: string; version: string; whiteboard: boolean },
): SectionRepair {
  if (context.whiteboard) return { content: content as SigmaBlock[], repairs: [] };
  if (content.length === 0) {
    if (context.version !== "2.1") return { content: content as SigmaBlock[], repairs: [] };
    return { content: [{ type: "pageSection", id: derivedSectionId("empty", context.docId) }], repairs: ["empty"] };
  }
  if (isPageSection(content[0]) || !content.some(isPageSection)) return { content: content as SigmaBlock[], repairs: [] };
  const id = derivedSectionId("lead", content[0].id);
  const existing = content.find((block): block is PageSectionBlock => isPageSection(block) && block.id === id);
  const rest = existing ? content.filter((block) => block !== existing) : content;
  return { content: [existing ?? { type: "pageSection", id }, ...rest], repairs: ["lead"] };
}
