import { PROBLEM_AREA_ORDER } from "@/features/document";
import type { ProblemAreaBlock, ProblemNode } from "@/features/document";

/**
 * 固定行を編集でどこから外すか。
 *
 * 固定行 (`ParagraphNode.fixedLine`) は、紙面の計算済みの位置。編集で行の高さや
 * 並びが変わったら、**編集した行から下だけ** を同じ問題の中で流し直す: 問題の中の
 * ブロックを lead → prompt → hints → solution の順に並べ、前後で最初に食い違った位置
 * (中身が変わった・挿入・削除・分割・結合) から後ろの固定行を外す。外れた段落は直前の行の後ろへ
 * 自然な流れで続く。食い違いより前の行と、ほかの問題の行は固定のまま (動かない)。
 *
 * Undo は文書の履歴が編集と同じまとまりで戻すので、外した固定も一緒に戻る。
 *
 * `sameContent` は固定行を除いた 2 つのブロックが中身として同じかを答える。読み込んだ文書と
 * 編集面から戻った文書ではキーの順が違うので、呼び出し側が構造の比較を渡す。
 */
export function releaseEditedFixedLines(
  previous: ProblemNode,
  next: ProblemNode,
  sameContent: (left: ProblemAreaBlock, right: ProblemAreaBlock) => boolean,
): ProblemNode {
  const before = flatten(previous);
  const after = flatten(next);
  if (!after.some((entry) => entry.block.type === "paragraph" && entry.block.fixedLine)) return next;
  let first = 0;
  while (first < before.length && first < after.length && sameEntry(before[first], after[first], sameContent)) first += 1;
  if (first === before.length && first === after.length) return next;
  const release = new Set(after.slice(first).filter((entry) => entry.block.type === "paragraph" && entry.block.fixedLine).map((entry) => entry.block));
  if (release.size === 0) return next;
  const result: ProblemNode = { ...next };
  for (const area of PROBLEM_AREA_ORDER) {
    const blocks = next[area];
    if (!blocks.some((block) => release.has(block))) continue;
    result[area] = blocks.map((block) => release.has(block) ? withoutFixedLine(block) : block);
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

function sameEntry(a: Entry, b: Entry, sameContent: (left: ProblemAreaBlock, right: ProblemAreaBlock) => boolean): boolean {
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
