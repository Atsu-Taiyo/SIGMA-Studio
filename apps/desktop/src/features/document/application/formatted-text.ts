import type { InlineNode } from "../model";
import { FORMULA_MARKS, presentationKey, presentationOf, TEXT_ONLY_FIELDS, type WrittenInlineNode } from "./inline-presentation";
import { isFiller, matchInlineText, type InlineTextMatch, type InlineToken } from "./inline-text-match";

/**
 * All the formatted text of a material, place by place, and what a rewrite leaves of it. Every edit that writes over
 * text is judged here, and by one rule: formatted text is still where it was with the formatting it had, or what is
 * written in its place says otherwise. How often something is formatted, or linked, says nothing of where. What is
 * neither is lost: a reference, or the formatting of text that is still there, only when its writer says so. To take
 * formatted text away is to take its formatting away too, and of that the writer is told.
 */

/** A property that holds runs: the `children` of a paragraph, the `title` of a box, the `label` of a trend. */
export interface InlineField {
  name: string;
  /** The entity whose property it is. */
  ownerId: string | undefined;
  nodes: readonly InlineNode[];
}

const INLINE_CONTENT: Readonly<Record<InlineNode["type"], string>> = { text: "text", mathInline: "tex" };
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isInlineNode = (value: unknown): value is InlineNode => {
  const content: unknown = isRecord(value) ? INLINE_CONTENT[value.type as InlineNode["type"]] : undefined;
  return typeof content === "string" && typeof (value as Record<string, unknown>)[content] === "string";
};
const lastOf = <Item>(items: readonly Item[]): Item | undefined => items[items.length - 1];

/**
 * The properties of `value`, and of everything in it, that hold runs, in the order of the material. It knows them by
 * the runs in them and not by name, so one that the model gains is among them.
 */
export function listInlineFields(value: unknown): InlineField[] {
  if (Array.isArray(value)) return value.flatMap(listInlineFields);
  if (!isRecord(value)) return [];
  const ownerId = typeof value.id === "string" ? value.id : undefined;
  return Object.entries(value).flatMap(([name, held]) => (
    Array.isArray(held) && held.length > 0 && held.every(isInlineNode) ? [{ name, ownerId, nodes: held }] : listInlineFields(held)
  ));
}

/** Neighbouring tokens of one property that present their text alike in `aspect`: a field, or one of the marks. */
interface FormattedText {
  aspect: string;
  field: string;
  value: string;
  from: number;
  to: number;
}

/** Stands between two fields that are read as one text. */
const FIELD_END = "\u2029";
export const isFieldEnd = ({ key }: Pick<InlineToken<unknown>, "key">) => key === FIELD_END;

/** Every way in which a node presents its text, by name, the marks one by one. */
function readAspects(node: WrittenInlineNode): Map<string, { field: string; value: string }> {
  const aspects = new Map<string, { field: string; value: string }>();
  for (const [field, value] of Object.entries(presentationOf(node))) {
    if (Array.isArray(value)) for (const item of value) aspects.set(`${field} ${item}`, { field, value: String(item) });
    else if (presentationKey(value) !== "") aspects.set(field, { field, value: presentationKey(value) });
  }
  return aspects;
}

function createAspectReader(): (node: WrittenInlineNode) => ReturnType<typeof readAspects> {
  const known = new Map<WrittenInlineNode, ReturnType<typeof readAspects>>();
  return (node) => {
    const aspects = known.get(node) ?? readAspects(node);
    known.set(node, aspects);
    return aspects;
  };
}

/**
 * All the formatted text of `tokens`. A formula ends what it cannot have itself: the references on its two sides are
 * two, also when they lead to the same place.
 */
function listFormattedText(tokens: readonly InlineToken<InlineNode>[], read: ReturnType<typeof createAspectReader>): FormattedText[] {
  const texts: FormattedText[] = [];
  let open = new Map<string, FormattedText>();
  tokens.forEach((token, index) => {
    const next = new Map<string, FormattedText>();
    if (!isFieldEnd(token)) {
      for (const [aspect, { field, value }] of read(token.node)) {
        const last = open.get(aspect);
        const text = last?.value === value ? last : { aspect, field, value, from: index, to: index };
        if (text !== last) texts.push(text);
        text.to = index + 1;
        next.set(aspect, text);
      }
    }
    open = next;
  });
  return texts;
}

/** A part of a paragraph's text, and fields of its presentation; of the marks each one: `marks bold`. */
export interface InlineTextFields {
  text: string;
  fields: string[];
}

/** What a rewrite takes off formatted text without saying so. */
export interface FormattingLoss {
  /** References that went, and formatting that went from text that is still there: these are for the writer to say. */
  dropped: InlineTextFields[];
  /** Formatting that went with its text, or with text that may have gone. */
  gone: InlineTextFields[];
}

/** Neighbouring tokens with the same fields as one text. */
export function joinTokenFields(tokens: readonly InlineToken<unknown>[], fieldsOf: (index: number) => Iterable<string> | undefined): InlineTextFields[] {
  const joined: (InlineTextFields & { end: number })[] = [];
  tokens.forEach((token, index) => {
    const fields = isFieldEnd(token) ? [] : [...new Set(fieldsOf(index) ?? [])].sort();
    if (fields.length === 0) return;
    const last = joined[joined.length - 1];
    if (last && last.end === index && last.fields.join() === fields.join()) Object.assign(last, { text: last.text + token.key, end: index + 1 });
    else joined.push({ text: token.key, fields, end: index + 1 });
  });
  return joined.map(({ text, fields }) => ({ text, fields }));
}

/** A piece of a rewritten text: what stayed, or what went (`before`–`beforeEnd`) and what is written there. */
export interface TextPiece {
  kept: boolean;
  before: number;
  beforeEnd: number;
  after: number;
  afterEnd: number;
}

export function listPieces(match: InlineTextMatch<unknown, unknown>): TextPiece[] {
  const pieces: TextPiece[] = [];
  let before = 0;
  let after = 0;
  for (const kept of [...match.kept, { before: match.before.length, after: match.after.length, length: 0 }]) {
    if (kept.before > before || kept.after > after) pieces.push({ kept: false, before, beforeEnd: kept.before, after, afterEnd: kept.after });
    before = kept.before + kept.length;
    after = kept.after + kept.length;
    if (kept.length > 0) pieces.push({ kept: true, before: kept.before, beforeEnd: before, after: kept.after, afterEnd: after });
  }
  return pieces;
}

/** Tokens `from` up to `to`. */
export interface TextRange {
  from: number;
  to: number;
}

/** A word of a formatted text, or what is between its words, in the new text. */
interface Stayed extends TextRange {
  isWord: boolean;
  /** Where the text is read as it is first, not in another reading as good. */
  isFirst: boolean;
}

/** What is left of a formatted text in the new one. */
interface Remains {
  text: FormattedText;
  /** The writer said of the text in its place what is to be with the field. */
  isSettled: boolean;
  hadWords: boolean;
  stayed: Stayed[];
  /** The new text in its place. */
  written: TextRange[];
  /** Words that went from their place and are in another one, with what they had. */
  moved: TextRange[];
  lost: number[];
  /** Those of its tokens that are in the new text without what they had. */
  bare: Set<number>;
}

/**
 * The formatted text of `match.before` that a rewrite takes formatting off, and the fields it loses. None is lost when
 * - what stayed of it has in `now`, the new text as it is written, what it had, or its writer states that field there;
 * - and where a part of it was replaced, the new text in that place has it, its own words first, or states the field
 *   all over;
 * - and something of it, or in its place, is left, which is not what is left of another one.
 * Words that went from elsewhere in the text and are formatted alike now are not in its place: that is formatting
 * added to them. With `mayReformat`, only a field with the text it had has its formatting `dropped`.
 */
export function findFormattingLoss(
  match: InlineTextMatch<InlineNode, WrittenInlineNode>,
  now: readonly InlineToken<InlineNode>[],
  isStated: (index: number, field: string, aspect: string) => boolean,
  mayReformat = false,
): FormattingLoss {
  const { before } = match;
  const read = createAspectReader();
  const texts = listFormattedText(before, read);
  if (texts.length === 0) return { dropped: [], gone: [] };

  const readings = new Map<number, number[]>();
  const readingsOfNow = new Map<number, number[]>();
  match.eachReading((index, other) => {
    readings.set(index, [...readings.get(index) ?? [], other]);
    readingsOfNow.set(other, [...readingsOfNow.get(other) ?? [], index]);
  });
  const pieces = listPieces(match);
  const pieceAt: TextPiece[] = [];
  for (const piece of pieces) for (let index = piece.before; index < piece.beforeEnd; index += 1) pieceAt[index] = piece;
  const findWord = createWordFinder(now, pieces);
  const placeOf = createPlaceFinder(before, now);
  const countGone = (from: number, to: number) => {
    const counts = new Map<string, number>();
    for (let index = from; index < to; index += 1) if (!pieceAt[index]!.kept) counts.set(before[index]!.wordKey, (counts.get(before[index]!.wordKey) ?? 0) + 1);
    return counts;
  };
  const allGone = countGone(0, before.length);
  const goneOf = new Map(pieces.map((piece) => [piece, countGone(piece.before, piece.beforeEnd)]));
  const isInSameField = createSameFieldFinder(before, now, pieceAt);
  const findMoved = createMovedWordFinder(before, now, pieces);

  const remains = texts.map((text): Remains => {
    const { aspect, field, value, from, to } = text;
    const speaks = (index: number) => read(now[index]!.node).get(aspect)?.value === value;
    const isAnswered = (index: number) => speaks(index) || isStated(index, field, aspect);
    const canHave = (index: number) => now[index]!.node.type === "text" || !(TEXT_ONLY_FIELDS.has(field) || (field === "marks" && !FORMULA_MARKS.has(value)));
    const left: Remains = { text, isSettled: false, hadWords: before.slice(from, to).some((token) => !isFiller(token)), stayed: [], written: [], moved: [], lost: [], bare: new Set() };
    // Not by chance: a word or more of the text around it stayed as well, and it is no other one that reads alike.
    const isKeptBare = (index: number) => (isInSameField(index) || (!mayReformat && saysMoreThanOne(before, pieceAt[index]!)))
      && readings.get(index)!.every((other) => readingsOfNow.get(other)!.every((alike) => read(before[alike]!.node).get(aspect)?.value === value));
    // The same word is written in its place without what it had, so it is not the one that stayed elsewhere.
    const isWrittenBare = (index: number) => !pieceAt[index]!.kept && !isFiller(before[index]!)
      && placeOf(pieceAt[index]!, index).some((other) => now[other]!.wordKey === before[index]!.wordKey && !isAnswered(other));
    const ownGone = countGone(from, to);
    const gone: TextRange[] = [];
    const stayed: { before: number; after: number; isFirst: boolean }[] = [];
    for (let index = from; index < to; index += 1) {
      const answered = readings.get(index)?.filter(isAnswered) ?? [];
      if (answered.length > 0 && !isWrittenBare(index)) {
        const { kept, before: start, after: startNow } = pieceAt[index]!;
        stayed.push(...answered.filter(speaks).map((after) => ({ before: index, after, isFirst: kept && after - startNow === index - start })));
        left.isSettled ||= !answered.some(speaks);
      } else if (pieceAt[index]!.kept) {
        left.lost.push(index);
        if (isKeptBare(index)) left.bare.add(index);
      }
      else if (lastOf(gone)?.to === index) lastOf(gone)!.to = index + 1;
      else gone.push({ from: index, to: index + 1 });
    }
    const unformatted = new Set(left.lost);
    for (const word of listWords(before, text)) {
      const ofWord = listIndexes(word).filter((index) => unformatted.has(index));
      if (ofWord.some((index) => left.bare.has(index))) for (const index of ofWord) left.bare.add(index);
    }
    // A particle alone is in most texts.
    for (const { from, to } of joinRanges([...left.bare].sort((one, other) => one - other))) {
      if (before.slice(from, to).every(isFiller)) for (const index of listIndexes({ from, to })) if (!isInSameField(index)) left.bare.delete(index);
    }
    left.stayed = joinStayed(before, stayed);
    for (const part of gone) {
      const words = match.complete ? listWords(before, part) : [];
      const hasMoved = new Set<TextRange>();
      // Of text in kana alone, all of it is its word: one of its letters is in any text.
      for (const word of left.hadWords || !match.complete ? words : part.to - part.from > 1 ? [part] : []) {
        const places = findMoved(word);
        const withIt = places.filter((place) => listIndexes(place).every(speaks));
        if (withIt.length > 0) hasMoved.add(word);
        left.moved.push(...withIt);
        // A single character, or a part of a longer word, may be there by chance.
        const alike = places.filter((place) => isWholeWord(now, place));
        const isBare = !mayReformat && left.hadWords && (word.to - word.from > 1 || before[word.from]!.node.type !== "text")
          && alike.length > 0 && !alike.some((place) => isAnswered(place.from));
        if (isBare) for (const index of listIndexes(word)) left.bare.add(index);
      }
      const piece = pieceAt[part.from]!;
      const was = new Set(before.slice(part.from, part.to).map(({ wordKey }) => wordKey));
      const ownHere = countGone(Math.max(piece.before, from), Math.min(piece.beforeEnd, to));
      const isBeside = ({ wordKey }: InlineToken<InlineNode>) => goneOf.get(piece)!.get(wordKey)! > (ownHere.get(wordKey) ?? 0);
      // Not what went from elsewhere in the text, and may have come here from there.
      const isOwn = (index: number) => {
        const { wordKey } = now[index]!;
        return was.has(wordKey) || (allGone.get(wordKey) ?? 0) === (ownGone.get(wordKey) ?? 0);
      };
      const all = placeOf(piece, part.from);
      const place = all.filter(canHave);
      // A word of it is in the new text and has it no more.
      const isPlain = words.some((range) => {
        if (hasMoved.has(range)) return false;
        const word = before.slice(range.from, range.to);
        if (word.every(isBeside)) return false;
        return findWord(word, place, field !== "reference" && isWholeWord(before, range)).some((places) => places.length > 0 && !places.some(isAnswered));
      });
      if (!isPlain && all.length > 0 && !place.some(speaks) && (place.length > 0 ? place : all).every((index) => isStated(index, field, aspect))) {
        left.isSettled = true;
        continue;
      }
      if (hasMoved.size > 0 && !isPlain) continue;
      // Nothing is there, or what was beside it, or a formula that cannot have it.
      if (match.complete && !isPlain && !place.some(isOwn)) continue;
      const written = match.complete ? place.filter((index) => speaks(index) && isOwn(index)) : place.every(isAnswered) ? place : [];
      if (written.length === 0 || isPlain) for (const index of listIndexes(part)) left.lost.push(index);
      else left.written.push(...joinRanges(written));
    }
    return left;
  });

  const dropped = new Map<number, string[]>();
  const wentWithText = new Map<number, string[]>();
  const isLeft = findLeft(remains, now, read);
  for (const each of remains) {
    const { text: { aspect, field, from, to }, lost, bare } = each;
    const missing = isLeft.has(each) ? lost : listIndexes({ from, to });
    for (const index of missing) {
      const isDropped = field === "reference" || bare.has(index);
      const aspects = isDropped ? dropped : wentWithText;
      aspects.set(index, [...aspects.get(index) ?? [], aspect]);
    }
  }
  return { dropped: joinTokenFields(before, (index) => dropped.get(index)), gone: joinTokenFields(before, (index) => wentWithText.get(index)) };
}

/** Whether a piece of text holds more than one character that is no particle, ending or punctuation, or a formula. */
function saysMoreThanOne(tokens: readonly InlineToken<InlineNode>[], { before, beforeEnd }: TextPiece): boolean {
  const words = tokens.slice(before, beforeEnd).filter((token) => !isFiller(token));
  return words.length > 1 || words.some(({ node }) => node.type !== "text");
}

/** Finds whether a token of `before` is in a field that has the same text in `now`. */
function createSameFieldFinder(before: readonly InlineToken<InlineNode>[], now: readonly InlineToken<InlineNode>[], pieceAt: readonly TextPiece[]) {
  const isEnd = (tokens: readonly InlineToken<InlineNode>[], index: number) => index < 0 || index >= tokens.length || isFieldEnd(tokens[index]!);
  const isSame: boolean[] = [];
  for (let from = 0; from < before.length;) {
    let to = from;
    while (!isEnd(before, to)) to += 1;
    const piece = pieceAt[from]!;
    const shift = piece.after - piece.before;
    const isWhole = piece.kept && to <= piece.beforeEnd && isEnd(now, from + shift - 1) && isEnd(now, to + shift);
    for (let index = from; index < to; index += 1) isSame[index] = isWhole;
    from = to + 1;
  }
  return (index: number) => isSame[index] === true;
}

/** Finds the places in which a word that went from its own is written. One that was in the text more than once may be another. */
function createMovedWordFinder(before: readonly InlineToken<InlineNode>[], now: readonly InlineToken<InlineNode>[], pieces: readonly TextPiece[]) {
  const listStarts = (tokens: readonly InlineToken<InlineNode>[], ranges: readonly TextRange[]) => {
    const starts = new Map<string, number[]>();
    for (const { from, to } of ranges) for (let index = from; index < to; index += 1) starts.set(tokens[index]!.wordKey, [...starts.get(tokens[index]!.wordKey) ?? [], index]);
    return starts;
  };
  const starts = {
    before: listStarts(before, [{ from: 0, to: before.length }]),
    now: listStarts(now, pieces.filter(({ kept }) => !kept).map(({ after, afterEnd }) => ({ from: after, to: afterEnd }))),
  };
  return ({ from, to }: TextRange): TextRange[] => {
    const word = before.slice(from, to);
    const find = (tokens: readonly InlineToken<InlineNode>[], known: ReadonlyMap<string, number[]>) => (
      (known.get(word[0]!.wordKey) ?? []).filter((at) => word.every(({ wordKey }, index) => tokens[at + index]?.wordKey === wordKey))
    );
    return find(before, starts.before).length === 1 ? find(now, starts.now).map((at) => ({ from: at, to: at + word.length })) : [];
  };
}

const listIndexes = ({ from, to }: TextRange): number[] => Array.from({ length: to - from }, (_, index) => from + index);

function joinRanges(indexes: readonly number[]): TextRange[] {
  const ranges: TextRange[] = [];
  for (const index of indexes) {
    if (lastOf(ranges)?.to === index) lastOf(ranges)!.to = index + 1;
    else ranges.push({ from: index, to: index + 1 });
  }
  return ranges;
}

/** Where the words of a text that stayed are now, each as a whole, and where what is between its words. */
function joinStayed(before: readonly InlineToken<InlineNode>[], stayed: readonly { before: number; after: number; isFirst: boolean }[]): Stayed[] {
  const all: (Stayed & { last: number })[] = [];
  const going = new Map<number, Stayed & { last: number }>();
  for (const { before: index, after, isFirst } of stayed) {
    const isWord = !isFiller(before[index]!);
    const word = going.get(after - index);
    if (word && word.last === index - 1 && word.isWord === isWord && word.isFirst === isFirst) Object.assign(word, { last: index, to: after + 1 });
    else {
      const next = { isWord, isFirst, from: after, to: after + 1, last: index };
      going.set(after - index, next);
      all.push(next);
    }
  }
  return all;
}

/** The words in a part of `tokens`: what is between particles, endings and punctuation, and each formula. */
export function listWords(tokens: readonly InlineToken<WrittenInlineNode>[], { from, to }: TextRange): TextRange[] {
  const words: TextRange[] = [];
  for (let index = from; index < to; index += 1) {
    if (isFiller(tokens[index]!)) continue;
    const last = lastOf(words);
    if (last?.to === index && isOfWord(tokens[index - 1]) && isOfWord(tokens[index])) last.to = index + 1;
    else words.push({ from: index, to: index + 1 });
  }
  return words;
}

const isOfWord = (token: InlineToken<WrittenInlineNode> | undefined) => token?.node.type === "text" && !isFiller(token);
/** Whether a part of `tokens` is no part of a longer word. */
export const isWholeWord = (tokens: readonly InlineToken<WrittenInlineNode>[], { from, to }: TextRange) => (
  tokens[from]!.node.type !== "text" || !(isOfWord(tokens[from - 1]) || isOfWord(tokens[to]))
);

/**
 * Finds a word in what was written anew: each of its characters in its place, where one is enough to know it by, and
 * the whole word anywhere, a single character as no part of another word unless `alsoInWords`.
 */
function createWordFinder(now: readonly InlineToken<InlineNode>[], pieces: readonly TextPiece[]) {
  const written = new Map<string, number[]>();
  for (const { kept, after, afterEnd } of pieces) {
    if (!kept) for (let index = after; index < afterEnd; index += 1) written.set(now[index]!.wordKey, [...written.get(now[index]!.wordKey) ?? [], index]);
  }
  return (word: readonly InlineToken<InlineNode>[], place: readonly number[], alsoInWords: boolean): number[][] => [
    ...word.map(({ wordKey }) => place.filter((index) => now[index]!.wordKey === wordKey)),
    (written.get(word[0]!.wordKey) ?? []).filter((at) => (
      word.every(({ wordKey }, index) => now[at + index]?.wordKey === wordKey)
      && (word.length > 1 || alsoInWords || isWholeWord(now, { from: at, to: at + 1 }))
    )),
  ];
}

const isOver = (one: TextRange) => (other: TextRange) => one.from < other.to && other.from < one.to;

/**
 * The formatted texts of which something is left. What is left of one is not also what is left of another: of two
 * that were formatted alike, as two references to one material, only one is there when one is.
 */
function findLeft(remains: readonly Remains[], now: readonly InlineToken<InlineNode>[], read: ReturnType<typeof createAspectReader>): Set<Remains> {
  const left = new Set(remains.filter(({ isSettled }) => isSettled));
  const groups = new Map<string, Remains[]>();
  for (const each of remains) {
    const name = `${each.text.aspect} ${each.text.value}`;
    groups.set(name, [...groups.get(name) ?? [], each]);
  }
  const formatted = listFormattedText(now, read);
  for (const group of groups.values()) {
    const taken: TextRange[] = [];
    const wordsOfText = ({ hadWords, stayed }: Remains) => stayed.filter(({ isWord }) => isWord || !hadWords);
    const has = ({ from, to }: TextRange, isSought: (token: InlineToken<InlineNode>) => boolean) => now.slice(from, to).some(isSought);
    const hasWord = (range: TextRange) => has(range, (token) => !isFiller(token));
    for (const each of group) {
      const words = [...wordsOfText(each).filter(({ isFirst }) => isFirst), ...each.moved];
      if (words.length === 0) continue;
      // What is written in the place of its other words is its own as well.
      taken.push(...words, ...each.written);
      left.add(each);
    }
    let end = 0;
    for (const each of group) {
      if (left.has(each)) continue;
      // They are in the order of the text, so the one that ends first leaves the most to the next.
      const next = [...wordsOfText(each), ...each.written.filter((range) => !each.hadWords || hasWord(range))].filter((range) => range.from >= end && !taken.some(isOver(range)))
        .reduce<TextRange | undefined>((first, range) => first && first.to <= range.to ? first : range, undefined);
      if (!next) continue;
      end = next.to;
      taken.push(next);
      left.add(each);
    }
    // What is written in the place of one whose words all went may be kana alone, or beside a particle of it that
    // stayed, if it is not that of another one.
    for (const each of group) {
      const own = left.has(each) || wordsOfText(each).length > 0 ? undefined : [...each.written, ...each.stayed].find((range) => {
        if (!has(range, ({ key }) => key.trim().length > 0)) return false;
        const around = formatted.find(({ aspect, from, to }) => aspect === each.text.aspect && from <= range.from && range.from < to);
        return around && !taken.some(isOver(around)) && (each.written.includes(range) || hasWord(around));
      });
      if (!own) continue;
      taken.push(own);
      left.add(each);
    }
  }
  return left;
}

/**
 * Finds the new text in the place of what went at `index`, in `piece`. Where more than one field was rewritten, that is the
 * text of the field that now stands where the old one stood, counted from the text that stayed on either side.
 */
function createPlaceFinder(before: readonly InlineToken<unknown>[], now: readonly InlineToken<unknown>[]) {
  // The field of each token of `before`, by number.
  const fieldAt: number[] = [0];
  before.forEach((token, index) => { fieldAt.push(fieldAt[index]! + (isFieldEnd(token) ? 1 : 0)); });
  const known = new Map<TextPiece, number[][]>();
  const linesOf = (piece: TextPiece) => {
    const lines: number[][] = known.get(piece) ?? [[]];
    if (!known.has(piece)) {
      for (let at = piece.after; at < piece.afterEnd; at += 1) {
        if (isFieldEnd(now[at]!)) lines.push([]);
        else lastOf(lines)!.push(at);
      }
      known.set(piece, lines);
    }
    return lines;
  };
  return (piece: TextPiece, index: number): number[] => {
    const lines = linesOf(piece);
    const line = fieldAt[index]! - fieldAt[piece.before]!;
    const last = fieldAt[piece.beforeEnd]! - fieldAt[piece.before]!;
    if (last === lines.length - 1) return lines[line]!;
    return [...(line === 0 ? lines[0]! : []), ...(line === last ? lastOf(lines)! : [])];
  };
}

/** The runs of several fields as one text. Between two that are presented alike, their end is too. */
export function joinFields<Node extends WrittenInlineNode>(fields: readonly (readonly Node[])[]): Node[] {
  return fields.flatMap((nodes, index) => {
    if (index === 0) return [...nodes];
    const beside = [lastOf(fields[index - 1]!), nodes[0]].map((node) => node ? presentationOf(node) : {});
    const shared = Object.entries(beside[0]!).filter(([field, value]) => presentationKey(value) === presentationKey(beside[1]![field]));
    return [{ ...Object.fromEntries(shared), type: "text", text: FIELD_END } as Node, ...nodes];
  });
}

/** The fields that `joinFields` made one text of. */
export function splitFields(nodes: readonly InlineNode[]): InlineNode[][] {
  const fields: InlineNode[][] = [[]];
  for (const node of nodes) {
    if (node.type !== "text") {
      lastOf(fields)!.push(node);
      continue;
    }
    node.text.split(FIELD_END).forEach((text, index) => {
      if (index > 0) fields.push([]);
      if (text.length > 0) lastOf(fields)!.push({ ...node, text });
    });
  }
  return fields;
}

/**
 * What `after`, written in place of `before` and stating all it has, takes off formatted text. With `mayReformat`, the
 * writer of new text in a paragraph need not say again how it was formatted.
 */
export function findLossOfRewrite(before: unknown, after: unknown, mayReformat = false): FormattingLoss {
  const [old, next] = [listInlineFields(before), listInlineFields(after)];
  const losses = [...new Set(old.map(({ name }) => name))].flatMap((name) => (
    compareFields(old.filter((field) => field.name === name), next.filter((field) => field.name === name), mayReformat)
  ));
  return { dropped: losses.flatMap(({ dropped }) => dropped), gone: losses.flatMap(({ gone }) => gone) };
}

interface FieldPair {
  old: number;
  next: number;
}

/** A field is compared with the one of the same entity, and with those beside it that are new or went. */
function compareFields(old: readonly InlineField[], next: readonly InlineField[], mayReformat: boolean): FormattingLoss[] {
  const nextById = new Map(next.map((field, index) => [field.ownerId, index]));
  const pairs = old.flatMap(({ ownerId }, index) => {
    const other = ownerId === undefined ? undefined : nextById.get(ownerId);
    return other === undefined ? [] : [{ old: index, next: other }];
  });
  const isPaired = { old: new Set(pairs.map((pair) => pair.old)), next: new Set(pairs.map((pair) => pair.next)) };
  const inOrder = longestInOrder(pairs);

  const groups = pairs.filter((pair) => !inOrder.includes(pair)).map((pair) => ({ old: [pair.old], next: [pair.next], pairs: [{ old: 0, next: 0 }] }));
  let group: typeof groups[number] = { old: [], next: [], pairs: [] };
  let last: FieldPair = { old: -1, next: -1 };
  for (const pair of [...inOrder, { old: old.length, next: next.length }]) {
    const went = old.flatMap((_, index) => index > last.old && index < pair.old && !isPaired.old.has(index) ? [index] : []);
    const came = next.flatMap((_, index) => index > last.next && index < pair.next && !isPaired.next.has(index) ? [index] : []);
    if (went.length + came.length === 0) {
      groups.push(group);
      group = { old: [], next: [], pairs: [] };
    }
    group.old.push(...went);
    group.next.push(...came);
    if (pair.old < old.length) {
      group.pairs.push({ old: group.old.length, next: group.next.length });
      group.old.push(pair.old);
      group.next.push(pair.next);
    }
    last = pair;
  }
  groups.push(group);
  return groups.filter((each) => each.old.length > 0).sort((one, other) => one.old[0]! - other.old[0]!).map((each) => (
    compareText(each.old.map((index) => old[index]!), each.next.map((index) => next[index]!), each.pairs, mayReformat)
  ));
}

/** The most pairs that stand in the same order on both sides. */
function longestInOrder(pairs: readonly FieldPair[]): FieldPair[] {
  // `ends[length]`: the pair with the earliest end of a run of that many more than one.
  const ends: number[] = [];
  const previous: number[] = [];
  pairs.forEach((pair, index) => {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[ends[middle]!]!.next < pair.next) low = middle + 1;
      else high = middle;
    }
    previous[index] = low > 0 ? ends[low - 1]! : -1;
    ends[low] = index;
  });
  const longest: FieldPair[] = [];
  for (let index = lastOf(ends) ?? -1; index >= 0; index = previous[index]!) longest.unshift(pairs[index]!);
  return longest;
}

function compareText(old: readonly InlineField[], next: readonly InlineField[], pairs: readonly FieldPair[], mayReformat: boolean): FormattingLoss {
  if (!old.some(({ nodes }) => nodes.some((node) => readAspects(node).size > 0))) return { dropped: [], gone: [] };
  const read = createAspectReader();
  const losses = matchFields(old.map(({ nodes }) => nodes), next.map(({ nodes }) => nodes), pairs).map((match) => (
    // Another value is the writer's word. A mark has none, and what is not there is not said.
    findFormattingLoss(match, match.after, (index, _field, aspect) => read(match.after[index]!.node).has(aspect), mayReformat)
  ));
  const lengthOf = (texts: readonly InlineTextFields[]) => texts.reduce((length, { text, fields }) => length + text.length * fields.length, 0);
  const pickMost = (of: (loss: FormattingLoss) => InlineTextFields[]) => losses.reduce((most, loss) => lengthOf(of(loss)) > lengthOf(of(most)) ? loss : most);
  const worst = pickMost(({ dropped }) => dropped);
  if (losses.every(({ dropped }) => dropped.length > 0)) return worst;
  if (worst.dropped.length === 0) return pickMost(({ gone }) => gone);
  // Read in the other way, its text went.
  const select = (isSought: (field: string) => boolean) => worst.dropped.map(({ text, fields }) => ({ text, fields: fields.filter(isSought) })).filter(({ fields }) => fields.length > 0);
  return { dropped: select((field) => field === "reference"), gone: [...select((field) => field !== "reference"), ...worst.gone] };
}

type FieldMatch = InlineTextMatch<InlineNode, InlineNode>;

/**
 * What stayed of the text of several fields, of which `pairs` are the same ones. Each of those is read by itself first,
 * and what is not found there is looked for in the fields beside it: a paragraph that is cut in two goes on under a new
 * id. Or all are read as one text, where that finds more; both where they find as much, as either may be what was meant.
 */
function matchFields(old: readonly (readonly InlineNode[])[], next: readonly (readonly InlineNode[])[], pairs: readonly FieldPair[]): FieldMatch[] {
  const asOne = matchInlineText(joinFields(old), joinFields(next));
  if (pairs.length === 0 || (old.length === 1 && next.length === 1)) return [asOne];
  const { before, after } = asOne;
  const startsOf = (tokens: readonly InlineToken<InlineNode>[]) => [0, ...tokens.flatMap((token, index) => isFieldEnd(token) ? [index + 1] : [])];
  const starts = { old: startsOf(before), next: startsOf(after) };
  const found = pairs.map((pair) => ({ match: matchInlineText(old[pair.old]!, next[pair.next]!), before: starts.old[pair.old]!, after: starts.next[pair.next]! }));
  const countWords = (kept: FieldMatch["kept"]) => kept.reduce((count, piece) => (
    count + before.slice(piece.before, piece.before + piece.length).filter((token) => !isFiller(token)).length
  ), 0);
  const keptIn = (part: typeof found[number]) => part.match.kept.map((piece) => ({ ...piece, before: part.before + piece.before, after: part.after + piece.after }));
  // A full stop alone does not say where a text was cut.
  const kept = found.flatMap(keptIn).filter((piece) => countWords([piece]) > 0);

  const nodesOf = (tokens: readonly InlineToken<InlineNode>[]) => tokens.map(({ key, node }): InlineNode => node.type === "text" ? { ...node, text: key } : node);
  let from = { before: 0, after: 0 };
  for (const piece of [...kept, { before: before.length, after: after.length, length: 0 }]) {
    if (piece.before > from.before && piece.after > from.after) {
      const part = { ...from, match: matchInlineText(nodesOf(before.slice(from.before, piece.before)), nodesOf(after.slice(from.after, piece.after))) };
      found.push(part);
      kept.push(...keptIn(part));
    }
    from = { before: piece.before + piece.length, after: piece.after + piece.length };
  }
  const byField: FieldMatch = {
    before,
    after,
    kept: kept.sort((one, other) => one.before - other.before),
    complete: found.every(({ match }) => match.complete),
    eachReading: (visit) => { for (const part of found) part.match.eachReading((index, other) => { visit(part.before + index, part.after + other); }); },
  };
  const more = asOne.complete ? countWords(asOne.kept) - countWords(byField.kept) : -1;
  return [...(more <= 0 ? [byField] : []), ...(more >= 0 ? [asOne] : [])];
}
