import { fixedLineContentLength, PROBLEM_AREA_ORDER } from "@/features/document";
import type { FixedLine, InlineNode, ParagraphNode, ProblemAreaBlock, ProblemNode } from "@/features/document";

/** 固定行を除いた 2 つの値が中身として同じか。読み込んだ文書と編集面から戻った文書ではキーの順が違う。 */
export type SameContent = (left: unknown, right: unknown) => boolean;

/**
 * 固定行を編集でどこから外すか。
 *
 * 固定行 (`ParagraphNode.fixedLine`) は、紙面の計算済みの行の位置。編集で行の高さや並びが変わったら、
 * **編集した行から下だけ** を同じ問題の中で流し直す: 問題の中のブロックを lead → prompt → hints →
 * solution の順に並べ、前後で最初に食い違ったブロック (中身が変わった・挿入・削除・分割・結合) を探す。
 *
 * - 食い違った段落が同じ段落のままなら、最初に食い違った文字を含む行から後ろの固定を外し、その前の
 *   行は固定のまま残す (長さは編集後の中身に付け直す)。残った最後の行の後ろは普通に折り返す。
 * - それより後ろの段落の固定はすべて外す。外れた段落は直前の行の後ろへ自然な流れで続く。
 * - 食い違いより前の段落と、ほかの問題の行は固定のまま (動かない)。
 *
 * Undo は文書の履歴が編集と同じまとまりで戻すので、外した固定も一緒に戻る。
 */
export function releaseEditedFixedLines(previous: ProblemNode, next: ProblemNode, sameContent: SameContent): ProblemNode {
  const before = flatten(previous);
  const after = flatten(next);
  if (!after.some((entry) => entry.block.type === "paragraph" && entry.block.fixedLine)) return next;
  let first = 0;
  while (first < before.length && first < after.length && sameEntry(before[first], after[first], sameContent)) first += 1;
  if (first === before.length && first === after.length) return next;
  const replaced = new Map<ProblemAreaBlock, ProblemAreaBlock>();
  after.slice(first).forEach((entry, index) => {
    const block = entry.block;
    if (block.type !== "paragraph" || !block.fixedLine) return;
    const old = index === 0 ? before[first] : undefined;
    const kept = old && old.area === entry.area && old.block.id === block.id && old.block.type === "paragraph"
      ? keptLines(old.block, block, sameContent)
      : undefined;
    replaced.set(block, kept ? { ...block, fixedLine: kept } : withoutFixedLine(block));
  });
  if (replaced.size === 0) return next;
  const result: ProblemNode = { ...next };
  for (const area of PROBLEM_AREA_ORDER) {
    const blocks = next[area];
    if (!blocks.some((block) => replaced.has(block))) continue;
    result[area] = blocks.map((block) => replaced.get(block) ?? block);
  }
  return result;
}

/** 同じ段落を直したとき、最初に食い違った文字より前で終わる行の固定。1 行も残らなければ undefined。 */
function keptLines(previous: ParagraphNode, next: ParagraphNode, sameContent: SameContent): FixedLine | undefined {
  const fixed = next.fixedLine;
  if (!fixed) return undefined;
  const settings = (paragraph: ParagraphNode) => ({ ...paragraph, fixedLine: undefined, children: undefined });
  // 段落そのものの設定 (揃え・行間) が変われば、すべての行が変わる。
  if (!sameContent(settings(previous), settings(next))) return undefined;
  const changedAt = firstDifference(previous.children, next.children, sameContent);
  // 行 i が残るのは、次の行の始まり (= 行 i の終わり) までに食い違いが無いとき。
  let count = 0;
  while (count < fixed.lines.length) {
    const end = fixed.lines[count + 1]?.start ?? fixed.length;
    if (end > changedAt) break;
    count += 1;
  }
  return count === 0 ? undefined : { length: fixedLineContentLength(next.children), lines: fixed.lines.slice(0, count) };
}

/** 最初に食い違った位置 (`FixedLine` の数え方: 文字は 1 字で 1、数式は 1 つで 1)。 */
function firstDifference(left: readonly InlineNode[], right: readonly InlineNode[], sameContent: SameContent): number {
  const a = tokens(left);
  const b = tokens(right);
  let index = 0;
  while (index < a.length && index < b.length) {
    const x = a[index];
    const y = b[index];
    if (x.char !== y.char || (x.node !== y.node && !sameContent(x.format, y.format))) break;
    index += 1;
  }
  return index;
}

interface Token {
  /** 文字。数式は undefined (書式の比較で中身ごと比べる)。 */
  char?: string;
  node: InlineNode;
  /** 文字は文字を除いた書式、数式はノードそのもの。 */
  format: unknown;
}

function tokens(children: readonly InlineNode[]): Token[] {
  const result: Token[] = [];
  for (const node of children) {
    if (node.type !== "text") {
      result.push({ node, format: node });
      continue;
    }
    const format = { ...node, text: "" };
    for (const char of node.text) result.push({ char, node, format });
  }
  return result;
}

interface Entry {
  area: string;
  block: ProblemAreaBlock;
}

function flatten(problem: ProblemNode): Entry[] {
  return PROBLEM_AREA_ORDER.flatMap((area) => problem[area].map((block) => ({ area, block })));
}

function sameEntry(a: Entry, b: Entry, sameContent: SameContent): boolean {
  if (a.area !== b.area || a.block.id !== b.block.id) return false;
  if (a.block === b.block) return true;
  return sameContent(withoutFixedLine(a.block), withoutFixedLine(b.block));
}

function withoutFixedLine(block: ProblemAreaBlock): ProblemAreaBlock {
  if (block.type !== "paragraph" || !block.fixedLine) return block;
  const rest = { ...block };
  delete rest.fixedLine;
  return rest;
}
