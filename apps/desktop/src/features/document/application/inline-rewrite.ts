import type { DocumentReference, InlineNode, TextInlineNode } from "../model";
import { inlineNodesToPlainText } from "../model/rich-text";
import { SigmaValidationError } from "../validation-error";
import {
  FORMULA_MARKS, isPresentedAlike, isSameRun, presentationKey, presentationOf, TEXT_ONLY_FIELDS, type Presentation, type WrittenInlineNode,
} from "./inline-presentation";
import { referenceTargetId } from "./reference-target";

/**
 * Text that is written over text. What stayed of it is what the old and the new text have in common from the start and
 * from the end (`matchEnds`), and nothing else: a word that is in both between those may be another one, so it is not
 * looked for. What stayed keeps its references and its formatting, unless its writer states them. What went with the
 * text between, and is not stated in the new text there, is lost (`listLost`).
 */

type Fields<Node extends WrittenInlineNode> = readonly (readonly Node[])[];
/** A character, a formula as a whole, or the end of a field, which has no node, and no key that text could have. */
interface Token<Node extends WrittenInlineNode> { key: string | null; node?: Node }

function readTokens<Node extends WrittenInlineNode>(fields: Fields<Node>): Token<Node>[] {
  return fields.flatMap((nodes, index): Token<Node>[] => [
    ...(index > 0 ? [{ key: null }] : []),
    ...nodes.flatMap((node): Token<Node>[] => (
      node.type === "text" ? Array.from(node.text, (key) => ({ key, node })) : [{ key: `$${node.tex}$`, node }]
    )),
  ]);
}

/** The fields that `tokens` are the text of, with neighbouring text that is presented alike as one run. */
function joinTokens(tokens: readonly Token<InlineNode>[]): InlineNode[][] {
  const fields: InlineNode[][] = [[]];
  let before: InlineNode | undefined;
  for (const { key, node } of tokens) {
    const field = fields[fields.length - 1]!;
    const last = field[field.length - 1];
    if (!node) fields.push([]);
    else if (node.type !== "text") field.push({ ...node });
    else if (last?.type === "text" && (node === before || isSameRun(last, node))) last.text += key;
    else field.push({ ...node, text: key! });
    before = node;
  }
  return fields;
}

/** How many tokens stayed at the start and at the end. */
interface Ends { head: number; tail: number }

/**
 * What two texts have in common from the start, and from the end. Where the two meet in the shorter one, as in 「ああ」
 * written as 「あ」, it cannot be told which of them went: what would be in both is in neither.
 */
function matchEnds(old: readonly Token<WrittenInlineNode>[], next: readonly Token<WrittenInlineNode>[]): Ends {
  const shorter = Math.min(old.length, next.length);
  let head = 0;
  while (head < shorter && old[head]!.key === next[head]!.key) head += 1;
  if (head === old.length && head === next.length) return { head, tail: 0 };
  let tail = 0;
  while (tail < shorter && old[old.length - 1 - tail]!.key === next[next.length - 1 - tail]!.key) tail += 1;
  const inBoth = Math.max(0, head + tail - shorter);
  return { head: head - inBoth, tail: tail - inBoth };
}

/** The marks of `value` a formula can have; undefined when it names none of them, which says nothing of a formula. */
function formulaMarks(value: unknown): unknown {
  if (!Array.isArray(value) || value.length === 0) return value;
  const marks = value.filter((mark) => FORMULA_MARKS.has(mark));
  return marks.length > 0 ? marks : undefined;
}

/** `node` with the fields of `presentation`, leaving out what its type cannot have. */
function withPresentation<Node extends WrittenInlineNode>(node: Node, presentation: Presentation): Node {
  const next: Record<string, unknown> = { ...node };
  for (const [field, value] of Object.entries(presentation)) {
    if (node.type === "mathInline" && TEXT_ONLY_FIELDS.has(field)) continue;
    const fitting = node.type === "mathInline" && field === "marks" ? formulaMarks(value) : value;
    if (fitting !== undefined) next[field] = fitting;
  }
  return next as Node;
}

/** A written node as the document holds it: without the fields it takes off. */
export function settleInlineNode(node: WrittenInlineNode): InlineNode {
  return Object.fromEntries(Object.entries(node).filter(([, value]) => (
    value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0)
  ))) as unknown as InlineNode;
}

/** What `written` states over what its text had. A reference it names again stays the one it was, mark included. */
function statedOver(old: InlineNode, written: WrittenInlineNode): Presentation {
  const [had, stated] = [presentationOf(old), presentationOf(written)];
  return { ...had, ...stated, ...(presentationKey(had.reference) === presentationKey(stated.reference) ? { reference: had.reference } : {}) };
}

/** What all of `nodes` have in common. */
function commonPresentation(nodes: readonly InlineNode[]): Presentation {
  const [first, ...rest] = nodes.map(presentationOf);
  return Object.fromEntries(Object.entries(first ?? {}).filter(([field, value]) => rest.every((other) => presentationKey(other[field]) === presentationKey(value))));
}

/**
 * What new text has where its writer states nothing: what all of the text it replaces has in common, after text if there
 * is any, and after formulas for a formula. Text that replaces none takes what the text on both sides has, and at the
 * end of a paragraph what all of that has. Only between two parts of one reference it leads there too: elsewhere that
 * is for its writer to say.
 */
function findTaken(old: readonly Token<InlineNode>[], { head, tail }: Ends, isInOneField: boolean): (type: InlineNode["type"]) => Presentation {
  const end = old.length - tail;
  const [before, after] = [old[head - 1]?.node, old[end]?.node];
  if (head === end && isInOneField && before && after) {
    const shared = commonPresentation([before, after]);
    return () => shared;
  }
  let [from, to] = [head, end];
  if (head === end) {
    if (!isInOneField) return () => ({});
    while (old[from - 1]?.node) from -= 1;
    while (old[to]?.node) to += 1;
  }
  const nodes = [...new Set(old.slice(from, to).flatMap(({ node }) => node ?? []))];
  return (type) => {
    const alike = nodes.filter((node) => node.type === type);
    const { reference: _reference, ...formatting } = commonPresentation(alike.length > 0 ? alike : nodes);
    void _reference;
    return formatting;
  };
}

/** The tokens of `written` as the document holds them. `keepsNodes`: what stayed is the old node itself, with its id. */
function presentTokens(
  old: readonly Token<InlineNode>[], written: readonly Token<WrittenInlineNode>[], { head, tail }: Ends, keepsNodes: boolean,
): Token<InlineNode>[] {
  const [oldEnd, end] = [old.length - tail, written.length - tail];
  const taken = findTaken(old, { head, tail }, written.slice(head, end).every(({ node }) => node));
  const known = new Map<WrittenInlineNode, Map<InlineNode | undefined, InlineNode>>();
  return written.map(({ key, node }, index) => {
    if (!node) return { key };
    const was = index < head ? old[index]!.node! : index >= end ? old[index - end + oldEnd]!.node! : undefined;
    const presented = known.get(node) ?? new Map<InlineNode | undefined, InlineNode>();
    known.set(node, presented);
    if (!presented.has(was)) {
      const next = was ? withPresentation(keepsNodes ? was : node, statedOver(was, node)) : withPresentation(withPresentation(node, taken(node.type)), presentationOf(node));
      presented.set(was, settleInlineNode(next));
    }
    return { key, node: presented.get(was)! };
  });
}

/**
 * Text that went with what it had, or is there without it: with the reference it held, or with formatting, by the name
 * of the mark or of the field. `relinked`: a reference is not lost, but is on other text now than the text it was on.
 */
export type LostText =
  | { text: string; reference: DocumentReference; formats?: undefined; relinked?: undefined }
  | { text: string; formats: string[]; reference?: undefined; relinked?: undefined }
  | { relinked: { from: string[]; to: string[] }; text?: undefined; reference?: undefined; formats?: undefined };

/** Every way in which a node presents its text, by name, the marks one by one. */
function aspectsOf(node: WrittenInlineNode): Map<string, { field: string; value: string }> {
  return new Map(Object.entries(presentationOf(node)).flatMap(([field, value]): [string, { field: string; value: string }][] => (
    Array.isArray(value) ? value.map((mark) => [String(mark), { field, value: String(mark) }])
      : presentationKey(value) === "" ? [] : [[field, { field, value: presentationKey(value) }]]
  )));
}

/**
 * What the old text had and `now` has not, where no one says so:
 * - text that stayed, and is without it;
 * - text between, unless the new text there has as many stretches with the same, or states that field all over. Of a
 *   stretch that goes on in text that stayed, it is enough to state it there again. A reference that is on other text
 *   there is told as `relinked`: one that is added must not hide one that went.
 * `written` is what the writer states; without it, `now` is all there is to go by.
 */
function listLost(
  old: readonly Token<InlineNode>[], now: readonly Token<InlineNode>[], { head, tail }: Ends, written?: readonly Token<WrittenInlineNode>[],
): LostText[] {
  const known = new Map<WrittenInlineNode, ReturnType<typeof aspectsOf>>();
  const read = (node: WrittenInlineNode) => {
    const aspects = known.get(node) ?? aspectsOf(node);
    known.set(node, aspects);
    return aspects;
  };
  const [oldEnd, end] = [old.length - tail, now.length - tail];
  const has = (token: Token<InlineNode> | undefined, name: string, value: string) => Boolean(token?.node && read(token.node).get(name)?.value === value);
  const states = (index: number, name: string, field: string) => {
    if (!written) return Boolean(now[index]!.node && read(now[index]!.node!).has(name));
    return Boolean(written[index]?.node && presentationOf(written[index].node)[field] !== undefined);
  };
  const countStretches = (tokens: readonly (Token<InlineNode> | undefined)[], name: string, value: string) => (
    tokens.filter((token, index) => has(token, name, value) && !has(tokens[index - 1], name, value)).length
  );

  /** The text of every stretch with a part in from–to, all of it. */
  const readStretches = (tokens: readonly Token<InlineNode>[], name: string, value: string, from: number, to: number) => {
    const texts: string[] = [];
    let start = from;
    while (has(tokens[start - 1], name, value) && has(tokens[start], name, value)) start -= 1;
    for (let index = start; index < to || (has(tokens[index - 1], name, value) && has(tokens[index], name, value)); index += 1) {
      if (!has(tokens[index], name, value)) continue;
      if (index > start && has(tokens[index - 1], name, value)) texts[texts.length - 1] += tokens[index]!.key!;
      else texts.push(tokens[index]!.key!);
    }
    return texts;
  };

  const between = old.slice(head, oldEnd);
  const relinked: LostText[] = [];
  const lostBetween = new Map<string, boolean>();
  const isLostBetween = (name: string, field: string, value: string) => {
    const id = `${name} ${value}`;
    if (!lostBetween.has(id)) {
      const goesOn = (index: number, beside: number, at: number) => has(old[index], name, value) && has(old[beside], name, value)
        && written !== undefined && states(at, name, field) && has(now[at], name, value);
      const [goesOnBefore, goesOnAfter] = [goesOn(head, head - 1, head - 1), goesOn(oldEnd - 1, oldEnd, end)];
      const there = [goesOnBefore ? now[head - 1] : undefined, ...now.slice(head, end), goesOnAfter ? now[end] : undefined];
      const indexes = now.slice(head, end).flatMap(({ node }, index) => node ? [head + index] : []);
      const isLost = countStretches(there, name, value) < countStretches(between, name, value)
        && !(indexes.length > 0 && indexes.every((index) => states(index, name, field)));
      lostBetween.set(id, isLost);
      if (!isLost && name === "reference") {
        const to = readStretches(now, name, value, goesOnBefore ? head - 1 : head, goesOnAfter ? end + 1 : end);
        const from = readStretches(old, name, value, head, oldEnd).filter((text) => {
          const same = to.indexOf(text);
          if (same >= 0) to.splice(same, 1);
          return same < 0;
        });
        if (from.length > 0 && to.length > 0) relinked.push({ relinked: { from, to } });
      }
    }
    return lostBetween.get(id)!;
  };

  const lost = old.map(({ node }, index) => {
    if (!node) return [];
    const isBetween = index >= head && index < oldEnd;
    const at = index < head ? index : index - oldEnd + end;
    return [...read(node)].filter(([name, { field, value }]) => (
      isBetween ? isLostBetween(name, field, value) : !has(now[at], name, value) && !states(at, name, field)
    )).map(([name]) => name).sort();
  });
  /** Neighbours that lost the same as one text. */
  const join = (keyOf: (names: string[], node: InlineNode) => string) => {
    const texts: { text: string; names: string[]; node: InlineNode; key: string; end: number }[] = [];
    old.forEach(({ key: letter, node }, index) => {
      const key = node ? keyOf(lost[index]!, node) : "";
      const last = texts[texts.length - 1];
      if (key === "") return;
      if (last?.end === index && last.key === key) Object.assign(last, { text: last.text + letter, end: index + 1 });
      else texts.push({ text: letter!, names: lost[index]!, node: node!, key, end: index + 1 });
    });
    return texts;
  };
  const isFormat = (name: string) => name !== "reference";
  return [
    ...join((names, node) => names.every(isFormat) ? "" : presentationKey(presentationOf(node).reference)).map(({ text, node }) => {
      const { kind, id } = presentationOf(node).reference as DocumentReference;
      return { text, reference: { kind, id: referenceTargetId(id) } };
    }),
    ...relinked,
    ...join((names) => names.filter(isFormat).join()).map(({ text, names }) => ({ text, formats: names.filter(isFormat) })),
  ];
}

/** States nothing of the text it stands for. */
const UNSTATED: WrittenInlineNode = { type: "text", text: "" };

/**
 * Writes `written` in place of from–to. What is around the range stays as it is, and so does what stayed in it, with
 * the ids of its formulas. `name` gives the new nodes their ids, next to the nodes they replace.
 */
export function rewriteInlineNodeRange(
  children: readonly InlineNode[],
  from: number,
  to: number,
  written: readonly WrittenInlineNode[],
  name: (nodes: InlineNode[], replaced: InlineNode[]) => InlineNode[] = (nodes) => nodes,
): { children: InlineNode[]; lost: LostText[] } {
  const old = readTokens([children]);
  const starts = new Map<number, number>();
  const length = old.reduce((offset, { key }, index) => {
    starts.set(offset, index);
    return offset + key!.length;
  }, 0);
  starts.set(length, old.length);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > length) {
    throw new SigmaValidationError("inlineReplaceRange", `invalid replace range: ${from}-${to} / ${length}`, { from, to, length });
  }
  const [start, end] = [starts.get(from), starts.get(to)];
  if (start === undefined || end === undefined) {
    throw new SigmaValidationError("inlineMathPartialRange", "a replace range cannot start or end inside an inline math node");
  }

  const around = (tokens: readonly Token<InlineNode>[]) => tokens.map(({ key }) => ({ key, node: UNSTATED }));
  const inRange = readTokens([written]);
  const next: Token<WrittenInlineNode>[] = [...around(old.slice(0, start)), ...inRange, ...around(old.slice(end))];
  const { head, tail } = matchEnds(old.slice(start, end), inRange);
  const ends = { head: start + head, tail: old.length - end + tail };
  const now = presentTokens(old, next, ends, true);
  const [added] = joinTokens(now.slice(ends.head, now.length - ends.tail));
  const [replaced] = joinTokens(old.slice(ends.head, old.length - ends.tail));
  const [result] = joinTokens([
    ...now.slice(0, ends.head), ...readTokens([added!.length > 0 ? name(added!, replaced!) : []]), ...now.slice(now.length - ends.tail),
  ]);
  return { children: result!.length > 0 ? result! : [{ type: "text", text: "" }], lost: listLost(old, now, ends, next) };
}

const INLINE_CONTENT: Readonly<Record<InlineNode["type"], string>> = { text: "text", mathInline: "tex" };
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isInlineNode = (value: unknown): value is InlineNode => {
  const content: unknown = isRecord(value) ? INLINE_CONTENT[value.type as InlineNode["type"]] : undefined;
  return typeof content === "string" && typeof (value as Record<string, unknown>)[content] === "string";
};
/** A property that holds runs is known by the runs in it and not by its name, so one that the model gains is among them. */
const isInlineField = (value: unknown): value is InlineNode[] => Array.isArray(value) && value.length > 0 && value.every(isInlineNode);

/** The runs of every property in `value` that holds some, in the order of the material. */
export function listInlineFields(value: unknown): InlineNode[][] {
  if (isInlineField(value)) return [value];
  return Array.isArray(value) ? value.flatMap(listInlineFields) : isRecord(value) ? Object.values(value).flatMap(listInlineFields) : [];
}

function mapInlineFields<Value>(value: Value, change: (nodes: InlineNode[]) => InlineNode[]): Value {
  if (isInlineField(value)) return change(value) as Value;
  if (Array.isArray(value)) return value.map((item) => mapInlineFields(item, change)) as Value;
  return isRecord(value) ? Object.fromEntries(Object.entries(value).map(([key, held]) => [key, mapInlineFields(held, change)])) as Value : value;
}

/** `content` as the document holds it: without the fields its runs take off. */
export const settleContent = <Content>(content: Content): Content => mapInlineFields(content, (nodes) => nodes.map(settleInlineNode));

/** The runs of two versions of a value, property by property. All that a list holds is one text, field after field. */
function pairFields(before: unknown, after: unknown): { old: InlineNode[][]; next: InlineNode[][] }[] {
  if (isRecord(before) && isRecord(after)) return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((key) => pairFields(before[key], after[key]));
  return [{ old: listInlineFields(before), next: listInlineFields(after) }];
}

/** Whether `nodes` are written as `now`, which is the same text: then they stay as their writer divided them. */
function isWrittenAlike(nodes: readonly InlineNode[], now: readonly InlineNode[]): boolean {
  const [asWritten] = joinTokens(readTokens([nodes]));
  return asWritten!.length === now.length && asWritten!.every((node, index) => isPresentedAlike(node, now[index]!) && (
    node.type !== "text" || node.text === (now[index] as TextInlineNode).text
  ));
}

/** `written`, which is written in place of all of `before`, with what its text had there and `written` does not state. */
export function rewriteContent<Content>(before: unknown, written: Content): { content: Content; lost: LostText[] } {
  const fields = new Map<InlineNode[], InlineNode[]>();
  const lost = pairFields(before, written).flatMap(({ old, next }) => {
    const [tokens, writtenTokens] = [readTokens(old), readTokens<WrittenInlineNode>(next)];
    const ends = matchEnds(tokens, writtenTokens);
    const now = presentTokens(tokens, writtenTokens, ends, false);
    const joined = joinTokens(now);
    next.forEach((nodes, index) => { if (!isWrittenAlike(nodes, joined[index]!)) fields.set(nodes, joined[index]!); });
    return listLost(tokens, now, ends, writtenTokens);
  });
  return { content: mapInlineFields(written, (nodes) => fields.get(nodes) ?? nodes.map(settleInlineNode)), lost };
}

/** What differs in two lists, from the start and from the end. What they share is not read: a material can be large. */
function leaveShared(before: readonly unknown[], after: readonly unknown[]): [unknown[], unknown[]] {
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < shorter - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  return [before.slice(head, before.length - tail), after.slice(head, after.length - tail)];
}

/** The text that `after` has in place of `before`, or beside it, field by field. */
export function listNewText(before: unknown, after: unknown): string[] {
  if (before === after) return [];
  if (isRecord(before) && isRecord(after)) return Object.entries(after).flatMap(([key, value]) => listNewText(before[key], value));
  const [old, next] = Array.isArray(before) && Array.isArray(after) ? leaveShared(before, after) : [before, after];
  const [tokens, now] = [readTokens(listInlineFields(old)), readTokens(listInlineFields(next))];
  const { head, tail } = matchEnds(tokens, now);
  return joinTokens(now.slice(head, now.length - tail)).map(inlineNodesToPlainText).filter((text) => text.trim() !== "");
}

/** What `before` had and `after`, which is there in its place, has not; all it had when there is nothing. */
export function listLostText(before: unknown, after?: unknown): LostText[] {
  return pairFields(before, after).flatMap(({ old, next }) => {
    const [tokens, now] = [readTokens(old), readTokens(next)];
    return listLost(tokens, now, matchEnds(tokens, now));
  });
}
