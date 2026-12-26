import type { FixedLine, FixedLineEntry, SigmaBlock } from "../model/blocks";
import type { InlineNode } from "../model/rich-text";

/**
 * 固定行 (`ParagraphNode.fixedLine`) の正規化。
 *
 * 固定行は「段落の各行を、決めた文字で改行し、各行の基準線を指定したページ・段の本文上端から
 * `baselinePx` の位置に置く」組版の指定。行の位置を計算済みの紙面を、測って合わせる処理なしで
 * 計算どおりの位置に置くためのもの。改行は描くときだけ入れ (文字は変えない)、位置はページ割りの
 * エンジン (`features/rendering/core/pagination`) だけが読む。
 *
 * 壊れた値は issue を上げずに落とす (`spaceAfterPx` と同じ方針)。落とせば普通の段落に戻り、
 * 自然な流れで組まれるだけで、教材は開ける。
 */
export const FIXED_LINE_MAX_PAGE = 10_000;
export const FIXED_LINE_MAX_COLUMN = 16;
export const FIXED_LINE_MAX_BASELINE_PX = 20_000;
export const FIXED_LINE_MAX_LINES = 1_000;

const isInteger = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

function normalizeEntry(value: unknown): FixedLineEntry | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { start, page, column = 0, baselinePx } = value as Record<string, unknown>;
  if (!isInteger(start, 0, Number.MAX_SAFE_INTEGER)) return undefined;
  if (!isInteger(page, 0, FIXED_LINE_MAX_PAGE) || !isInteger(column, 0, FIXED_LINE_MAX_COLUMN)) return undefined;
  if (typeof baselinePx !== "number" || !Number.isFinite(baselinePx)
    || baselinePx < -FIXED_LINE_MAX_BASELINE_PX || baselinePx > FIXED_LINE_MAX_BASELINE_PX) {
    return undefined;
  }
  // 保存値を揃えて往復で揺れないようにする。置く位置は印刷の整数 px に寄せる (`snapFixedBaseline`) ので、
  // 指定は寄せ先を正しく選べる細かさ (1/1024 px) で持つ。1/64 px に丸めると、端数がちょうど 0.5 付近の
  // 行で遠い側へ寄り、指定から 0.5px を超えてずれる。
  const snapped = Math.round(baselinePx * 1024) / 1024;
  return column === 0 ? { start, page, baselinePx: snapped } : { start, page, column, baselinePx: snapped };
}

/**
 * 形だけを確かめる (中身との突き合わせは `settleFixedLines`)。1 行目は 0 から始まり、行の始まりは
 * 増えていき、中身の長さを超えない。1 つでも外れたら固定ごと落とす (一部の行だけ固定した段落は作らない)。
 */
export function normalizeFixedLine(value: unknown): FixedLine | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { length, lines } = value as Record<string, unknown>;
  if (!isInteger(length, 0, Number.MAX_SAFE_INTEGER) || !Array.isArray(lines)) return undefined;
  if (lines.length === 0 || lines.length > FIXED_LINE_MAX_LINES) return undefined;
  const entries: FixedLineEntry[] = [];
  for (const line of lines) {
    const entry = normalizeEntry(line);
    if (!entry) return undefined;
    const previous = entries[entries.length - 1];
    if (previous ? entry.start <= previous.start || entry.start >= length : entry.start !== 0) return undefined;
    entries.push(entry);
  }
  return { length, lines: entries };
}

/** 固定行の数え方での中身の長さ: 文字は 1 字 (コードポイント) で 1、数式は 1 つで 1。 */
export function fixedLineContentLength(children: readonly InlineNode[]): number {
  let length = 0;
  for (const child of children) length += child.type === "text" ? countCodePoints(child.text) : 1;
  return length;
}

function countCodePoints(text: string): number {
  let count = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) index += 1;
    }
    count += 1;
  }
  return count;
}

/** 固定が中身と合っているか (固定を保ったまま本文だけが変わっていないか)。 */
export function fixedLineMatchesContent(fixedLine: FixedLine, children: readonly InlineNode[]): boolean {
  return fixedLine.length === fixedLineContentLength(children);
}

/**
 * 中身と合わない固定を外す。同時編集で片方が本文を直し (固定を外す)、もう片方が固定を保っても、
 * 三者マージは項目ごとに合わさるので固定は外れる。本文の直し方が固定を外さない経路 (古い書き出し、
 * 手で書いた JSON など) でも、長さが変われば読み込みでここが外す。変わらない配列はそのまま返す。
 */
export function settleFixedLines<T extends SigmaBlock>(content: readonly T[]): T[] {
  let changed = false;
  const settle = (value: unknown): unknown => {
    if (!value || typeof value !== "object") return value;
    if (Array.isArray(value)) {
      let next: unknown[] | null = null;
      value.forEach((item, index) => {
        const settled = settle(item);
        if (settled !== item) {
          next ??= value.slice();
          next[index] = settled;
        }
      });
      return next ?? value;
    }
    const record = value as Record<string, unknown>;
    if (record.type === "paragraph") {
      const fixedLine = record.fixedLine as FixedLine | undefined;
      if (!fixedLine || fixedLineMatchesContent(fixedLine, record.children as InlineNode[])) return value;
      changed = true;
      const rest = { ...record };
      delete rest.fixedLine;
      return rest;
    }
    let next: Record<string, unknown> | null = null;
    for (const [key, child] of Object.entries(record)) {
      if (!child || typeof child !== "object") continue;
      const settled = settle(child);
      if (settled !== child) {
        next ??= { ...record };
        next[key] = settled;
      }
    }
    return next ?? value;
  };
  const settled = settle(content) as T[];
  return changed ? settled : content as T[];
}

/**
 * 固定した行の始まりで中身を切る (2 行目以降の始まりごとに 1 か所)。描く側は切れ目ごとに改行を入れる。
 * 文字は変えないので、保存される本文に改行は増えない。中身と合わない固定では切らない。
 */
export function splitAtFixedLineStarts(
  children: readonly InlineNode[],
  fixedLine: FixedLine | undefined,
): InlineNode[][] {
  if (!fixedLine || fixedLine.lines.length < 2 || !fixedLineMatchesContent(fixedLine, children)) return [children.slice()];
  const starts = fixedLine.lines.slice(1).map((line) => line.start);
  const segments: InlineNode[][] = [[]];
  let offset = 0;
  let next = 0;
  const cut = () => {
    segments.push([]);
    next += 1;
  };
  for (const child of children) {
    if (child.type !== "text") {
      while (next < starts.length && starts[next] === offset) cut();
      segments[segments.length - 1].push(child);
      offset += 1;
      continue;
    }
    const chars = Array.from(child.text);
    let from = 0;
    for (let index = 0; index <= chars.length; index += 1) {
      if (next < starts.length && starts[next] === offset + index && index < chars.length) {
        if (index > from) segments[segments.length - 1].push({ ...child, text: chars.slice(from, index).join("") });
        cut();
        from = index;
      }
    }
    if (chars.length > from) segments[segments.length - 1].push({ ...child, text: chars.slice(from).join("") });
    offset += chars.length;
  }
  return segments;
}

export function sameFixedLine(a: FixedLine | undefined, b: FixedLine | undefined): boolean {
  if (!a || !b) return a === b;
  return a.length === b.length && a.lines.length === b.lines.length && a.lines.every((line, index) => {
    const other = b.lines[index];
    return line.start === other.start && line.page === other.page
      && (line.column ?? 0) === (other.column ?? 0) && line.baselinePx === other.baselinePx;
  });
}
