import { documentSearchLines, type DocumentSearchLine, type InlineNode, type SigmaDocument } from "@/features/document";

import { compileTerms, firstTermMatch, normalizeSearchText, searchTerms } from "./workspace-body-search";

/** 本文検索で最初に見つかる所: それを描いているものと、その中の文字か数式。 */
export interface SearchPlace extends Omit<DocumentSearchLine, "children"> {
  /** 見つかった文字。教材に書かれたままの形で、数式の外にある。 */
  text?: string;
  /** 見つかった数式。 */
  formula?: { id: string; tex: string };
}

/**
 * 一覧の抜粋が見せている所を、開いた教材の本文から探す。読む行 (`documentSearchLines`) も、語のどれかが最初に
 * 当たる所を選ぶ規則 (`firstTermMatch`) も一覧の検索と同じなので、抜粋と同じ所になる。無くなっていれば null。
 */
export function findSearchPlace(document: SigmaDocument, query: string): SearchPlace | null {
  const matchers = compileTerms(searchTerms(query));
  for (const { children, ...line } of documentSearchLines(document)) {
    for (const run of runsOf(children)) {
      const match = firstTermMatch(normalizeSearchText(run.text), matchers);
      if (match) return { ...line, ...(run.formula ? { formula: run.formula } : { text: writtenText(run.text, match) }) };
    }
  }
  return null;
}

/** 行を、続いた文字と、1 つずつの数式に分ける。語は空白を含まないので、文字と数式にまたがって当たることはない。 */
function runsOf(children: readonly InlineNode[]): { text: string; formula?: SearchPlace["formula"] }[] {
  const runs: { text: string; formula?: SearchPlace["formula"] }[] = [];
  let open = false;
  for (const node of children) {
    if (node?.type === "mathInline") {
      runs.push({ text: node.tex, formula: { id: node.id, tex: node.tex } });
      open = false;
    } else if (node?.type === "text") {
      if (open) runs[runs.length - 1].text += node.text;
      else runs.push({ text: node.text });
      open = true;
    }
  }
  return runs;
}

/** 書き分けを寄せた文字列 (NFKC) の中の範囲を、元の文字に戻す。「㈱」や半角の濁点のように長さが変わる字は、字ごと入れる。 */
function writtenText(written: string, { index, length }: { index: number; length: number }): string {
  if (normalizeSearchText(written) === written) return written.slice(index, index + length);
  let at = 0;
  let start = -1;
  for (const { segment, index: from } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(written)) {
    at += normalizeSearchText(segment).length;
    if (start < 0 && at > index) start = from;
    if (at >= index + length) return written.slice(start, from + segment.length);
  }
  return written.slice(Math.max(0, start));
}
