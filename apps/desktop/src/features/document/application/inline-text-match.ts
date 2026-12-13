import type { MathInlineNode, TextInlineNode } from "../model";

/**
 * Which text of a paragraph is still there after it was written anew. Every edit that writes text over text reads it
 * here, so they all agree on what stayed, and on when that cannot be told.
 */

/** A character, or a formula as a whole. */
export interface InlineToken<Node> {
  key: string;
  /** As `key`, but a letter of a word written with letters counts only as part of that whole word. */
  wordKey: string;
  /**
   * The text it goes with, up to itself: a particle, an ending or a full stop says nothing apart from the word it
   * follows. A character that carries meaning stands for itself, and kana at the start of a clause for their own word.
   */
  phrase: string;
  /** The run it is of. */
  node: Node;
  /** Where it starts in the paragraph's text, a formula counted as `$TeX$`. */
  at: number;
}

/** Text that stayed: `length` tokens from `before` on are those from `after` on. */
export interface KeptText {
  before: number;
  after: number;
  length: number;
}

export interface InlineTextMatch<Before, After> {
  before: InlineToken<Before>[];
  after: InlineToken<After>[];
  /** In order. The text between them went, and the text between them in `after` is new. */
  kept: KeptText[];
  /** False when the texts are too long, and too different, to look for what stayed between their common start and end. */
  complete: boolean;
  /**
   * The pairs of tokens of `kept`, and those that are the same token, in the same phrase, in a reading of the text as
   * good, or one character worse. Which of several tokens of `before` one of `after` is, the text does not tell.
   */
  eachReading: (visit: (before: number, after: number) => void) => void;
}

type MatchedNode = Pick<TextInlineNode, "type" | "text"> | Pick<MathInlineNode, "type" | "tex">;

/** Letters that stand in words with spaces between: a part of such a word says nothing of another word. */
const WORD_LETTER = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}]/u;
/** Hiragana, punctuation and spaces are in nearly every sentence: two that share only those share no words. */
const FILLER = /^[\p{Script=Hiragana}ー\p{P}\p{S}\p{Z}\s]$/u;
const PUNCTUATION = /^[\p{P}\p{S}\p{Z}\s]$/u;
const OPENING = /^[\p{Ps}\p{Pi}]$/u;
/** A number, and a formula of one letter or number, are in many texts that are not about the same. */
const SAYS_LITTLE = /^(?:\p{N}|\$\w\$)$/u;
/** Tokens of both texts multiplied. The two tables take two bytes each for every one. */
const MAX_CELLS = 9_000_000;
/** Of longer texts, only what is between their common start and end is read, with this many tokens of those on each side. */
const CONTEXT = 300;

export function readInlineTokens<Node extends MatchedNode>(nodes: readonly Node[]): InlineToken<Node>[] {
  const tokens: InlineToken<Node>[] = [];
  let at = 0;
  for (const node of nodes) {
    if (node.type === "mathInline") {
      const key = `$${node.tex}$`;
      tokens.push({ key, wordKey: key, phrase: key, node, at });
      at += key.length;
      continue;
    }
    for (const key of node.text) {
      tokens.push({ key, wordKey: key, phrase: key, node, at });
      at += key.length;
    }
  }
  for (let start = 0; start < tokens.length; start += 1) {
    let end = start;
    while (end < tokens.length && isWordLetter(tokens[end]!)) end += 1;
    const word = tokens.slice(start, end).map(({ key }) => key).join("");
    for (let index = start; index < end; index += 1) tokens[index]!.phrase = tokens[index]!.wordKey = `${word}#${index - start}`;
    start = Math.max(start, end - 1);
  }
  for (let index = 1; index < tokens.length; index += 1) {
    const [last, token] = [tokens[index - 1]!, tokens[index]!];
    const goesWithTheLast = isFiller(token) && !OPENING.test(token.key) && (PUNCTUATION.test(token.key) || !PUNCTUATION.test(last.key));
    if (goesWithTheLast) token.phrase = `${last.phrase}${token.key}`;
  }
  return tokens;
}

const isWordLetter = ({ key, node }: InlineToken<MatchedNode>) => node.type === "text" && WORD_LETTER.test(key);
const isFiller = ({ key, node }: InlineToken<MatchedNode>) => node.type === "text" && FILLER.test(key);
/** Of a word written with letters, its first stands for all of it. */
const carriesMeaning = (token: InlineToken<MatchedNode>) => !isFiller(token) && (!isWordLetter(token) || token.wordKey.endsWith("#0"));

export function matchInlineText<Before extends MatchedNode, After extends MatchedNode>(
  beforeNodes: readonly Before[],
  afterNodes: readonly After[],
): InlineTextMatch<Before, After> {
  const before = readInlineTokens(beforeNodes);
  const after = readInlineTokens(afterNodes);
  const { start, end } = commonEnds(before, after);
  const isLong = before.length * after.length > MAX_CELLS;
  const head = isLong ? Math.max(0, start - CONTEXT) : 0;
  const tail = isLong ? Math.max(0, Math.min(end, before.length - start, after.length - start) - CONTEXT) : 0;
  const middle = matchTokens(before.slice(head, before.length - tail), after.slice(head, after.length - tail));
  const outside = [{ before: 0, after: 0, length: head }, { before: before.length - tail, after: after.length - tail, length: tail }];
  const kept = [outside[0]!, ...middle.kept.map((piece) => ({ ...piece, before: head + piece.before, after: head + piece.after })), outside[1]!];
  return {
    before,
    after,
    kept: kept.reduce<KeptText[]>((joined, piece) => {
      const last = joined[joined.length - 1];
      if (last && last.before + last.length === piece.before && last.after + last.length === piece.after) last.length += piece.length;
      else if (piece.length > 0) joined.push({ ...piece });
      return joined;
    }, []),
    complete: middle.complete,
    eachReading: (visit) => {
      eachKeptToken(outside, visit);
      middle.eachReading((i, j) => { visit(head + i, head + j); });
    },
  };
}

/** How many tokens the two start with alike, and end with. */
function commonEnds(before: readonly InlineToken<MatchedNode>[], after: readonly InlineToken<MatchedNode>[]): { start: number; end: number } {
  const limit = Math.min(before.length, after.length);
  let start = 0;
  while (start < limit && before[start]!.key === after[start]!.key) start += 1;
  let end = 0;
  while (end < limit && before[before.length - 1 - end]!.key === after[after.length - 1 - end]!.key) end += 1;
  return { start, end };
}

/**
 * Reads what stayed of `before` in `after`. A reading scores a point for every character it keeps and two for a
 * formula, less one for every piece of kept text, so that a character that only happens to be in both counts for
 * nothing, and the words around a repeated one tell it apart. The start and the end of the paragraph are as good as a
 * word beside: a piece there costs nothing.
 */
function matchTokens(
  before: readonly InlineToken<MatchedNode>[],
  after: readonly InlineToken<MatchedNode>[],
): Pick<InlineTextMatch<unknown, unknown>, "kept" | "complete" | "eachReading"> {
  const n = before.length;
  const m = after.length;
  const { start: commonStart, end: commonEnd } = commonEnds(before, after);
  if (n * m > MAX_CELLS) {
    const end = Math.min(commonEnd, n - commonStart, m - commonStart);
    const kept = [{ before: 0, after: 0, length: commonStart }, { before: n - end, after: m - end, length: end }].filter(({ length }) => length > 0);
    return { kept, complete: false, eachReading: (visit) => { eachKeptToken(kept, visit); } };
  }

  const numbers = new Map<string, number>();
  const numberOf = ({ key }: InlineToken<MatchedNode>) => numbers.get(key) ?? (numbers.set(key, numbers.size), numbers.size - 1);
  const beforeKeys = before.map(numberOf);
  const afterKeys = after.map(numberOf);
  const isSame = (i: number, j: number) => beforeKeys[i] === afterKeys[j];
  const worth = before.map(({ node }) => node.type === "mathInline" ? 2 : 1);
  const splitsWord = (tokens: readonly InlineToken<MatchedNode>[], at: number) => (
    at > 0 && at < tokens.length && isWordLetter(tokens[at - 1]!) && isWordLetter(tokens[at]!)
  );
  const beforeSplits = Array.from({ length: n + 1 }, (_, at) => splitsWord(before, at));
  const afterSplits = Array.from({ length: m + 1 }, (_, at) => splitsWord(after, at));
  const canStart = (i: number, j: number) => (!beforeSplits[i] && !afterSplits[j]) || (n - i === m - j && n - i <= commonEnd);
  const canEnd = (i: number, j: number) => (!beforeSplits[i + 1] && !afterSplits[j + 1]) || (i === j && i < commonStart);

  // `closed`: the best of the first i and j tokens. `open`: the same where the last two are one token, or -1.
  const width = m + 1;
  const closed = new Int16Array((n + 1) * width);
  const open = new Int16Array((n + 1) * width).fill(-1);
  /** The score with i and j as the first token of a piece, or -1 where none can start. */
  const startedAt = (i: number, j: number) => i === 0 && j === 0 ? worth[0]! : canStart(i, j) ? closed[i * width + j]! + worth[i]! - 1 : -1;
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < m; j += 1) {
      const cell = (i + 1) * width + j + 1;
      let best = Math.max(closed[cell - width]!, closed[cell - 1]!);
      if (isSame(i, j)) {
        const going = open[cell - width - 1]!;
        const score = Math.max(going < 0 ? -1 : going + worth[i]!, startedAt(i, j));
        open[cell] = score;
        if (score > best && canEnd(i, j)) best = score;
      }
      closed[cell] = best;
    }
  }
  const last = n * width + m;
  const toTheEnd = open[last]! < 0 ? -1 : open[last]! + 1;
  const best = Math.max(closed[last]!, toTheEnd);

  // From the end back. A piece that adds nothing is left out: its tokens went, and are new. Where a piece can end
  // sooner or later (「文1。文3。」 of 「文1。文2。文3。」), it ends late: the full stop is that of the words before it.
  const kept: KeptText[] = [];
  for (let i = n - 1, j = m - 1, inside = toTheEnd > closed[last]!; i >= 0 && j >= 0;) {
    const cell = (i + 1) * width + j + 1;
    if (!inside) {
      if (closed[cell - width] === closed[cell]) i -= 1;
      else if (closed[cell - 1] === closed[cell]) j -= 1;
      else inside = true;
      continue;
    }
    const piece = kept[0];
    if (piece && piece.before === i + 1 && piece.after === j + 1) Object.assign(piece, { before: i, after: j, length: piece.length + 1 });
    else kept.unshift({ before: i, after: j, length: 1 });
    inside = startedAt(i, j) !== open[cell];
    i -= 1;
    j -= 1;
  }

  const eachReading = (visit: (before: number, after: number) => void) => {
    eachKeptToken(kept, visit);
    // The same tables for what follows i and j, one row at a time.
    const none = -32_768;
    let closedBelow = new Int32Array(m + 2);
    let openBelow = new Int32Array(m + 2).fill(none);
    for (let i = n - 1; i >= 0; i -= 1) {
      const closedHere = new Int32Array(m + 2);
      const openHere = new Int32Array(m + 2).fill(none);
      for (let j = m - 1; j >= 0; j -= 1) {
        closedHere[j] = Math.max(closedBelow[j]!, closedHere[j + 1]!);
        if (!isSame(i, j)) continue;
        openHere[j] = Math.max(
          i === n - 1 && j === m - 1 ? worth[i]! : none,
          openBelow[j + 1]! === none ? none : openBelow[j + 1]! + worth[i]!,
          canEnd(i, j) ? closedBelow[j + 1]! + worth[i]! - 1 : none,
        );
        if (openHere[j]! === none) continue;
        if (canStart(i, j)) closedHere[j] = Math.max(closedHere[j]!, openHere[j]!);
        const until = open[(i + 1) * width + j + 1]!;
        if (until >= 0 && until + openHere[j]! + 1 - worth[i]! >= best - 1 && before[i]!.phrase === after[j]!.phrase) visit(i, j);
      }
      closedBelow = closedHere;
      openBelow = openHere;
    }
  };
  return { kept, complete: true, eachReading };
}

export function eachKeptToken(kept: readonly KeptText[], visit: (before: number, after: number) => void): void {
  for (const { before, after, length } of kept) {
    for (let index = 0; index < length; index += 1) visit(before + index, after + index);
  }
}

/**
 * Pairs the tokens of `gone` with the same ones of `added`, stretches of `before` and `after` that are not the same
 * text: one by one where they carry meaning or stand in the same phrase, and whole words of kana.
 */
export function eachTokenAgain<Before extends MatchedNode, After extends MatchedNode>(
  before: readonly InlineToken<Before>[],
  gone: readonly { from: number; to: number }[],
  after: readonly InlineToken<After>[],
  added: readonly { from: number; to: number }[],
  visit: (before: number, after: number) => void,
): void {
  const found = new Map<string, number[]>();
  const note = (name: string, index: number) => { found.set(name, [...found.get(name) ?? [], index]); };
  const kanaWords = (tokens: readonly InlineToken<MatchedNode>[], parts: readonly { from: number; to: number }[]) => (
    parts.length === 0 ? [] : [...readWordEnds(tokens)].map(([from, to]) => ({ from, to })).filter(({ from, to }) => (
      to - from > 1 && tokens.slice(from, to).every((token) => isFiller(token) && !PUNCTUATION.test(token.key))
      && parts.some((part) => part.from <= from && to <= part.to)
    ))
  );
  const nameOf = (tokens: readonly InlineToken<MatchedNode>[], { from, to }: { from: number; to: number }) => `word ${tokens.slice(from, to).map(({ key }) => key).join("")}`;
  for (const { from, to } of gone) for (let index = from; index < to; index += 1) note(before[index]!.phrase, index);
  for (const word of kanaWords(before, gone)) note(nameOf(before, word), word.from);
  for (const { from, to } of added) {
    for (let index = from; index < to; index += 1) for (const other of found.get(after[index]!.phrase) ?? []) visit(other, index);
  }
  if (found.size === 0) return;
  for (const word of kanaWords(after, added)) {
    for (const other of found.get(nameOf(after, word)) ?? []) {
      for (let index = 0; index < word.to - word.from; index += 1) visit(other + index, word.from + index);
    }
  }
}

/**
 * Finds text of `run`, neighbouring tokens `from`–`to` of `before`, that stands somewhere in `after`, and calls `visit`
 * for every token of it. It is the same wording, and not a coincidence, when it has two of the run's characters that
 * carry meaning, or all there are (of a run without any, more than half), or is a word by itself in both texts.
 */
export function eachMovedToken(
  before: readonly InlineToken<MatchedNode>[],
  run: { from: number; to: number },
  gone: { from: number; to: number },
  after: readonly InlineToken<MatchedNode>[],
  added: { from: number; to: number },
  visit: (before: number, after: number) => void,
): void {
  const runTokens = before.slice(run.from, run.to);
  const meaning = runTokens.filter(carriesMeaning).length;
  const isSameWording = (start: number, end: number, shift: number) => {
    const piece = before.slice(start, end);
    if (meaning === 0) return piece.length * 2 > runTokens.length;
    if (piece.filter(carriesMeaning).length >= Math.min(2, meaning)) return true;
    const wordEnds = readWordEnds(after);
    return piece.some((token, index) => {
      const to = readWordEnds(before).get(start + index);
      return to !== undefined && to <= end && wordEnds.get(start + index + shift) === to + shift
        && before.slice(start + index, to).some((letter) => carriesMeaning(letter) && !SAYS_LITTLE.test(letter.key));
    });
  };
  // The longest pieces the two share, wherever they stand.
  let above = new Int32Array(added.to - added.from + 1);
  for (let i = gone.from; i < gone.to; i += 1) {
    const here = new Int32Array(above.length);
    for (let j = added.from; j < added.to; j += 1) {
      if (before[i]!.wordKey !== after[j]!.wordKey) continue;
      const length = above[j - added.from]! + 1;
      here[j - added.from + 1] = length;
      const goesOn = i + 1 < gone.to && j + 1 < added.to && before[i + 1]!.wordKey === after[j + 1]!.wordKey;
      if (goesOn || !isSameWording(i + 1 - length, i + 1, j - i)) continue;
      for (let index = 0; index < length; index += 1) visit(i - index, j - index);
    }
    above = here;
  }
}

const knownWordEnds = new WeakMap<readonly InlineToken<MatchedNode>[], Map<number, number>>();
/** The words of a paragraph: where each starts, and where it ends. */
function readWordEnds(tokens: readonly InlineToken<MatchedNode>[]): Map<number, number> {
  const known = knownWordEnds.get(tokens);
  if (known) return known;
  const ends = new Map<number, number>();
  let index = 0;
  // A formula stands between words, as one character that is in none.
  for (const word of segmentWords(tokens.map(({ key, node }) => node.type === "mathInline" ? "\uFFFC" : key).join(""))) {
    const from = index;
    index += Array.from(word).length;
    ends.set(from, index);
  }
  knownWordEnds.set(tokens, ends);
  return ends;
}

/**
 * 日本語の分かち書きにIntl.Segmenter(word粒度)を使う。未対応の実行環境向けに、
 * 空白の連続/英数字の連続/それ以外の1文字ずつへ分ける簡易フォールバックを用意する。
 */
export function segmentWords(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  const segmenterCtor = (Intl as { Segmenter?: new (
    locale: string,
    options: { granularity: string },
  ) => { segment(input: string): Iterable<{ segment: string }> } }).Segmenter;
  if (typeof segmenterCtor === "function") {
    try {
      const segmenter = new segmenterCtor("ja", { granularity: "word" });
      return Array.from(segmenter.segment(text), (entry) => entry.segment).filter((segment) => segment.length > 0);
    } catch {
      // ロケール未対応などで構築に失敗した場合はフォールバックへ。
    }
  }
  return text.match(/\s+|[A-Za-z0-9_]+|./gu) ?? [];
}
