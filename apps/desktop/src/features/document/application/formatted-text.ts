import type { InlineNode } from "../model";
import { FORMULA_MARKS, presentationKey, presentationOf, TEXT_ONLY_FIELDS, type WrittenInlineNode } from "./inline-presentation";
import { isFiller, matchInlineText, type InlineTextMatch, type InlineToken } from "./inline-text-match";

/**
 * All the formatted text of a material, place by place, and what a rewrite leaves of it. Every edit that writes over
 * text is judged here, and by one rule: formatted text is still where it was with the formatting it had, or what is
 * written in its place says otherwise. How often something is formatted, or linked, says nothing of where.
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
const isInlineNode = (value: unknown): value is InlineNode => (
  isRecord(value) && Object.hasOwn(INLINE_CONTENT, String(value.type)) && typeof value[INLINE_CONTENT[value.type as InlineNode["type"]]] === "string"
);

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

/** A part of a paragraph's text, and fields of its presentation. */
export interface InlineTextFields {
  text: string;
  fields: string[];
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

interface Range {
  from: number;
  to: number;
}

/** A word of a formatted text, or what is between its words, in the new text. */
interface Stayed extends Range {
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
  written: Range[];
  lost: number[];
}

/**
 * The formatted text of `match.before` that a rewrite drops, and the fields it loses. Text is not dropped when
 * - what stayed of it has in `now`, the new text as it is written, what it had, or its writer states that field there;
 * - and where a part of it was replaced, the new text in that place has it, its own words first, or states the field
 *   all over;
 * - and something of it, or in its place, is left, which is not what is left of another one.
 * Words that went from elsewhere in the text and are formatted alike now are not in its place: that is formatting
 * added to them.
 */
export function listDroppedText(
  match: InlineTextMatch<InlineNode, WrittenInlineNode>,
  now: readonly InlineToken<InlineNode>[],
  isStated: (index: number, field: string, aspect: string) => boolean,
): InlineTextFields[] {
  const { before } = match;
  const read = createAspectReader();
  const texts = listFormattedText(before, read);
  if (texts.length === 0) return [];

  const readings = new Map<number, number[]>();
  match.eachReading((index, other) => { readings.set(index, [...readings.get(index) ?? [], other]); });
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

  const remains = texts.map((text): Remains => {
    const { aspect, field, value, from, to } = text;
    const speaks = (index: number) => read(now[index]!.node).get(aspect)?.value === value;
    const isAnswered = (index: number) => speaks(index) || isStated(index, field, aspect);
    const canHave = (index: number) => now[index]!.node.type === "text" || !(TEXT_ONLY_FIELDS.has(field) || (field === "marks" && !FORMULA_MARKS.has(value)));
    const left: Remains = { text, isSettled: false, hadWords: before.slice(from, to).some((token) => !isFiller(token)), stayed: [], written: [], lost: [] };
    const ownGone = countGone(from, to);
    const gone: Range[] = [];
    const stayed: { before: number; after: number; isFirst: boolean }[] = [];
    for (let index = from; index < to; index += 1) {
      const answered = readings.get(index)?.filter(isAnswered) ?? [];
      if (answered.length > 0) {
        const { kept, before: start, after: startNow } = pieceAt[index]!;
        stayed.push(...answered.filter(speaks).map((after) => ({ before: index, after, isFirst: kept && after - startNow === index - start })));
        left.isSettled ||= !answered.some(speaks);
      } else if (pieceAt[index]!.kept) left.lost.push(index);
      else if (gone.at(-1)?.to === index) gone.at(-1)!.to = index + 1;
      else gone.push({ from: index, to: index + 1 });
    }
    left.stayed = joinStayed(before, stayed);
    for (const part of gone) {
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
      const isPlain = match.complete && wordsOf(before, part).some((word) => {
        if (word.every(isBeside)) return false;
        return findWord(word, place).some((places) => places.length > 0 && !places.some(isAnswered));
      });
      if (!isPlain && all.length > 0 && !place.some(speaks) && (place.length > 0 ? place : all).every((index) => isStated(index, field, aspect))) {
        left.isSettled = true;
        continue;
      }
      // Nothing is there, or what was beside it, or a formula that cannot have it.
      if (match.complete && !isPlain && !place.some(isOwn)) continue;
      const written = match.complete ? place.filter((index) => speaks(index) && isOwn(index)) : place.every(isAnswered) ? place : [];
      if (written.length === 0 || isPlain) for (let index = part.from; index < part.to; index += 1) left.lost.push(index);
      else left.written.push(...joinRanges(written));
    }
    return left;
  });

  const dropped = new Map<number, string[]>();
  const isLeft = findLeft(remains, now, read);
  for (const each of remains) {
    const { text: { field, from, to }, lost } = each;
    const missing = isLeft.has(each) ? lost : Array.from({ length: to - from }, (_, index) => from + index);
    for (const index of missing) dropped.set(index, [...dropped.get(index) ?? [], field]);
  }
  return joinTokenFields(before, (index) => dropped.get(index));
}

function joinRanges(indexes: readonly number[]): Range[] {
  const ranges: Range[] = [];
  for (const index of indexes) {
    if (ranges.at(-1)?.to === index) ranges.at(-1)!.to = index + 1;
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

/** The words in a part of `tokens`: what is between particles, endings and punctuation. */
function wordsOf(tokens: readonly InlineToken<InlineNode>[], { from, to }: Range): InlineToken<InlineNode>[][] {
  const words: InlineToken<InlineNode>[][] = [[]];
  for (const token of tokens.slice(from, to)) {
    if (isFiller(token)) words.push([]);
    else words.at(-1)!.push(token);
  }
  return words.filter((word) => word.length > 0);
}

/**
 * Finds a word in what was written anew: each of its characters in its place, where one is enough to know it by, and
 * the whole word anywhere.
 */
function createWordFinder(now: readonly InlineToken<InlineNode>[], pieces: readonly TextPiece[]) {
  const written = new Map<string, number[]>();
  for (const { kept, after, afterEnd } of pieces) {
    if (!kept) for (let index = after; index < afterEnd; index += 1) written.set(now[index]!.wordKey, [...written.get(now[index]!.wordKey) ?? [], index]);
  }
  const isOfWord = (index: number) => now[index]?.node.type === "text" && !isFiller(now[index]);
  return (word: readonly InlineToken<InlineNode>[], place: readonly number[]): number[][] => [
    ...word.map(({ wordKey }) => place.filter((index) => now[index]!.wordKey === wordKey)),
    (written.get(word[0]!.wordKey) ?? []).filter((at) => (
      word.every(({ wordKey }, index) => now[at + index]?.wordKey === wordKey)
      && (word.length > 1 || word[0]!.node.type !== "text" || !(isOfWord(at - 1) || isOfWord(at + 1)))
    )),
  ];
}

const isOver = (one: Range) => (other: Range) => one.from < other.to && other.from < one.to;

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
    const taken: Range[] = [];
    const wordsOfText = ({ hadWords, stayed }: Remains) => stayed.filter(({ isWord }) => isWord || !hadWords);
    const has = ({ from, to }: Range, isSought: (token: InlineToken<InlineNode>) => boolean) => now.slice(from, to).some(isSought);
    const hasWord = (range: Range) => has(range, (token) => !isFiller(token));
    for (const each of group) {
      const words = wordsOfText(each).filter(({ isFirst }) => isFirst);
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
        .reduce<Range | undefined>((first, range) => first && first.to <= range.to ? first : range, undefined);
      if (!next) continue;
      end = next.to;
      taken.push(next);
      left.add(each);
    }
    // What is written in the place of one whose words all went may be kana alone, if it is not that of another one.
    for (const each of group) {
      const own = left.has(each) || wordsOfText(each).length > 0 ? undefined : each.written.find((range) => {
        if (!has(range, ({ key }) => key.trim().length > 0)) return false;
        const around = formatted.find(({ aspect, from, to }) => aspect === each.text.aspect && from <= range.from && range.from < to);
        return around && !taken.some(isOver(around));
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
        else lines.at(-1)!.push(at);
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
    return [...(line === 0 ? lines[0]! : []), ...(line === last ? lines.at(-1)! : [])];
  };
}

/** The runs of several fields as one text. Between two that are presented alike, their end is too. */
export function joinFields<Node extends WrittenInlineNode>(fields: readonly (readonly Node[])[]): Node[] {
  return fields.flatMap((nodes, index) => {
    if (index === 0) return [...nodes];
    const beside = [fields[index - 1]!.at(-1), nodes[0]].map((node) => node ? presentationOf(node) : {});
    const shared = Object.entries(beside[0]!).filter(([field, value]) => presentationKey(value) === presentationKey(beside[1]![field]));
    return [{ ...Object.fromEntries(shared), type: "text", text: FIELD_END } as Node, ...nodes];
  });
}

/** The fields that `joinFields` made one text of. */
export function splitFields(nodes: readonly InlineNode[]): InlineNode[][] {
  const fields: InlineNode[][] = [[]];
  for (const node of nodes) {
    if (node.type !== "text") {
      fields.at(-1)!.push(node);
      continue;
    }
    node.text.split(FIELD_END).forEach((text, index) => {
      if (index > 0) fields.push([]);
      if (text.length > 0) fields.at(-1)!.push({ ...node, text });
    });
  }
  return fields;
}

/** The formatted text of `before` that `after`, written in place of it and stating all it has, drops. */
export function listDroppedByRewrite(before: unknown, after: unknown): InlineTextFields[] {
  const [old, next] = [listInlineFields(before), listInlineFields(after)];
  return [...new Set(old.map(({ name }) => name))].flatMap((name) => (
    compareFields(old.filter((field) => field.name === name), next.filter((field) => field.name === name))
  ));
}

/** A field is compared with the one of the same entity, and one whose entity went with those now between its neighbours. */
function compareFields(old: readonly InlineField[], next: readonly InlineField[]): InlineTextFields[] {
  const nextById = new Map(next.map((field, index) => [field.ownerId, index]));
  const pairs = old.flatMap(({ ownerId }, index) => {
    const other = ownerId === undefined ? undefined : nextById.get(ownerId);
    return other === undefined ? [] : [{ old: index, next: other }];
  });
  const isPaired = { old: new Set(pairs.map((pair) => pair.old)), next: new Set(pairs.map((pair) => pair.next)) };
  const dropped: { at: number; texts: InlineTextFields[] }[] = pairs.map((pair) => ({ at: pair.old, texts: compareText([old[pair.old]!], [next[pair.next]!]) }));
  let last = { old: -1, next: -1 };
  for (const pair of [...longestInOrder(pairs), { old: old.length, next: next.length }]) {
    const went = old.slice(last.old + 1, pair.old).filter((_, index) => !isPaired.old.has(last.old + 1 + index));
    const came = next.slice(last.next + 1, pair.next).filter((_, index) => !isPaired.next.has(last.next + 1 + index));
    if (went.length > 0) dropped.push({ at: last.old + 1, texts: compareText(went, came) });
    last = pair;
  }
  return dropped.sort((a, b) => a.at - b.at).flatMap(({ texts }) => texts);
}

/** The most pairs that stand in the same order on both sides. */
function longestInOrder(pairs: readonly { old: number; next: number }[]): { old: number; next: number }[] {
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
  const longest: { old: number; next: number }[] = [];
  for (let index = ends.at(-1) ?? -1; index >= 0; index = previous[index]!) longest.unshift(pairs[index]!);
  return longest;
}

function compareText(old: readonly InlineField[], next: readonly InlineField[]): InlineTextFields[] {
  if (!old.some(({ nodes }) => nodes.some((node) => readAspects(node).size > 0))) return [];
  const match = matchInlineText(joinFields(old.map(({ nodes }) => nodes)), joinFields(next.map(({ nodes }) => nodes)));
  const read = createAspectReader();
  // Another value is the writer's word. A mark has none, and what is not there is not said.
  return listDroppedText(match, match.after, (index, _field, aspect) => read(match.after[index]!.node).has(aspect));
}

