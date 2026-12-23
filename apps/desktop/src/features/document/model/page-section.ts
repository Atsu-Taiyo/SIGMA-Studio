import { isNotebookVersion } from "./version";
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
 * - 2.1 以上の (ホワイトボードでない) 本文が空 → 教材から決まる空の区間を 1 つ入れる (最後の紙は消えない)。
 */
export function settleSections(
  content: readonly SigmaBlock[],
  context: { docId: string; version: string; whiteboard: boolean },
): SectionRepair {
  if (context.whiteboard) return { content: content as SigmaBlock[], repairs: [] };
  if (content.length === 0) {
    if (!isNotebookVersion(context.version)) return { content: content as SigmaBlock[], repairs: [] };
    return { content: [{ type: "pageSection", id: derivedSectionId("empty", context.docId) }], repairs: ["empty"] };
  }
  if (isPageSection(content[0]) || !content.some(isPageSection)) return { content: content as SigmaBlock[], repairs: [] };
  const id = derivedSectionId("lead", content[0].id);
  const existing = content.find((block): block is PageSectionBlock => isPageSection(block) && block.id === id);
  const rest = existing ? content.filter((block) => block !== existing) : content;
  return { content: [existing ?? { type: "pageSection", id }, ...rest], repairs: ["lead"] };
}

/**
 * 書き足しの時点の区間の記録 (docs/sigma-doc-schema.md「区間」の「書き足しの時点の区間の記録」)。共有の文書の
 * 取り消し対象外の表 (`placedIn`) に置き、SigmaDoc のファイルには書かない。`after` は同じ区間で前にあったブロック。
 */
export interface PlacedIn { section: string; after?: string }

/** 最上位のブロックごとの、属する区間と、同じ区間で前にあるブロック。 */
function placesOf(content: readonly { id: string; type: string }[]): Map<string, PlacedIn> {
  const places = new Map<string, PlacedIn>();
  let section: string | undefined, after: string | undefined;
  for (const block of content) {
    if (isPageSection(block)) { section = block.id; after = undefined; continue; }
    if (section !== undefined) places.set(block.id, after === undefined ? { section } : { section, after });
    after = block.id;
  }
  return places;
}

/**
 * 書き込み 1 回の記録の変更。新しく最上位に入れたブロックは、その時の区間を記録する。区間を移されたブロックと
 * 消されたブロックの記録は捨てる (区間ごと動いたブロックは区間が同じなので残す)。
 */
export function placedInChanges(
  before: readonly { id: string; type: string }[],
  after: readonly { id: string; type: string }[],
  recorded: (id: string) => boolean,
): { set: [string, PlacedIn][]; remove: string[] } {
  const was = placesOf(before), now = placesOf(after);
  const oldIds = new Set(before.map((block) => block.id));
  const set: [string, PlacedIn][] = [], remove: string[] = [];
  for (const [id, place] of now) {
    if (!oldIds.has(id)) set.push([id, place]);
    else if (recorded(id) && was.get(id)?.section !== place.section) remove.push(id);
  }
  for (const id of oldIds) if (!now.has(id) && recorded(id)) remove.push(id);
  return { set, remove };
}

/**
 * 合流の後の整え: 書き足した区間が残っているのに、別の区間に入ったブロックを書き足した区間へ戻す
 * (同時に区間を動かされても、書いたものは区間と一緒に動く)。記録の前のブロックがその区間にあればその後ろ、
 * 無ければ区間の始まり。決まった並びで動かすので、二つの端末で同じ結果になる。動かさなければ同じ配列。
 */
export function keepPlacedBlocks<T extends { id: string; type: string }>(content: readonly T[], placedIn: ReadonlyMap<string, PlacedIn>): readonly T[] {
  if (!placedIn.size) return content;
  const sections = new Set(content.filter(isPageSection).map((block) => block.id));
  let result = content as T[];
  for (const block of content) {
    const record = placedIn.get(block.id);
    if (!record || isPageSection(block) || !sections.has(record.section)) continue;
    if (placesOf(result).get(block.id)?.section === record.section) continue;
    const rest = result.filter((each) => each !== block);
    const places = placesOf(rest);
    const anchor = record.after !== undefined && places.get(record.after)?.section === record.section
      ? rest.findIndex((each) => each.id === record.after)
      : rest.findIndex((each) => each.id === record.section);
    result = [...rest.slice(0, anchor + 1), block, ...rest.slice(anchor + 1)];
  }
  return result;
}
