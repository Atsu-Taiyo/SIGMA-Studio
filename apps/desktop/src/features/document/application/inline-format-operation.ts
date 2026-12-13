import { isSafeCssFontFamily } from "../css-safety";
import type { BoxedTone, BoxedVariant, DocumentReference, InlineNode, MathInlineNode, TextInlineNode, TextMark } from "../model";
import { SigmaValidationError } from "../validation-error";
import { eachMovedToken, eachTokenAgain, matchInlineText, readInlineTokens, type InlineTextMatch, type InlineToken } from "./inline-text-match";
import { referenceTargetId } from "./reference-target";

export interface InlineFormatPatch {
  /** `null` removes the explicit family and restores inheritance. */
  fontFamily?: string | null;
  /** Point size. `null` removes the explicit size and restores inheritance. */
  fontSize?: number | null;
  boxed?: {
    enabled: boolean;
    paddingY?: number;
    tone?: BoxedTone;
    variant?: BoxedVariant;
  };
  /** What the text links to. `null` takes the link off and leaves the text. A formula cannot hold one. */
  reference?: DocumentReference | null;
}

/** The fields of a node that are its content. Every other field says how the content is presented. */
type ContentField = "type" | "text" | "mentionUserId" | "id" | "tex" | "display" | "semanticRole" | "altText";
const CONTENT_FIELDS: ReadonlySet<string> = new Set<ContentField>([
  "type", "text", "mentionUserId", "id", "tex", "display", "semanticRole", "altText",
]);
/** The presentation a formula cannot have. */
const TEXT_ONLY_FIELDS: ReadonlySet<string> = new Set<keyof TextInlineNode>([
  "reference", "letterSpacingPx", "fontKerning", "baselineShiftPx",
]);

type Written<Node> = { [Field in keyof Node]: Field extends ContentField ? Node[Field] : Node[Field] | null };
/**
 * A run as the writer of an edit states it. A presentation field it leaves out says nothing: the text keeps
 * what it has. `null`, or an empty list of marks, takes the field off.
 */
export type WrittenInlineNode = Written<TextInlineNode> | (Written<MathInlineNode> & { reference?: null });
type Presentation = Readonly<Record<string, unknown>>;

const nodeLength = (node: WrittenInlineNode) => node.type === "text" ? node.text.length : node.tex.length + 2;

/** Plain-text length used by AI text-range anchors. Math atoms are represented as `$TeX$`. */
export function inlineNodesReferenceLength(children: readonly WrittenInlineNode[]): number {
  return children.reduce((length, child) => length + nodeLength(child), 0);
}

/** `children` with `change` made to what from–to covers: its part of a run of text, and every formula it touches, whole. */
function mapInlineNodeRange(
  children: readonly InlineNode[],
  from: number,
  to: number,
  change: <Node extends InlineNode>(node: Node) => InlineNode,
): InlineNode[] {
  let offset = 0;
  return children.flatMap((child): InlineNode[] => {
    const start = Math.max(0, from - offset);
    const end = Math.min(nodeLength(child), to - offset);
    offset += nodeLength(child);
    if (start >= end) return [child];
    if (child.type === "mathInline") return [change(child)];
    return [
      ...(start > 0 ? [{ ...child, text: child.text.slice(0, start) }] : []),
      change({ ...child, text: child.text.slice(start, end) }),
      ...(end < child.text.length ? [{ ...child, text: child.text.slice(end) }] : []),
    ];
  });
}

/**
 * Applies presentation-only formatting to a block-local text range without rebuilding its text.
 * A range that intersects any part of a math atom formats that whole atom, matching editor
 * selection behavior. Adjacent equal text runs are merged again to avoid persistent fragmentation.
 */
export function formatInlineNodeRange(
  children: readonly InlineNode[],
  from: number,
  to: number,
  patch: InlineFormatPatch,
): InlineNode[] {
  validateFormatPatch(patch);
  const length = inlineNodesReferenceLength(children);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from || to > length) {
    throw new SigmaValidationError("inlineFormatRange", `invalid format range: ${from}-${to} / ${length}`, { from, to, length });
  }

  if (patch.reference && sliceInlineNodeRange(children, from, to).some((child) => child.type === "mathInline")) {
    throw new SigmaValidationError("inlineReferenceMath", "a formula cannot hold a reference");
  }
  return mergeAdjacentTextNodes(mapInlineNodeRange(children, from, to, (child) => applyInlineFormatPatch(child, patch)));
}

/** A part of a paragraph's text, and fields of its presentation. */
export interface InlineTextFields {
  text: string;
  fields: string[];
}

/** What `rewriteInlineNodeRange` made, and what it could not decide for the writer. */
export interface InlineRewrite {
  children: InlineNode[];
  /**
   * Text of the result whose presentation is the writer's to say, and the fields that no written run states for it:
   * the text it replaces differs in them, or it may be text that had another value there.
   */
  undecided: InlineTextFields[];
  /** The text of the references that went with the replaced text, when no run written in their place says so. */
  lostReferences: string[];
}

/**
 * Writes `written` in place of from–to, changing no more than it states. The text that stayed (`matchInlineText`) is
 * the paragraph's own runs, with their ids, and takes the fields a written run states for it. The text between is new:
 * what a run does not state, it takes from the text it replaces (`inheritPresentation`). `name` gives the new nodes
 * their ids, next to the nodes they replace.
 */
export function rewriteInlineNodeRange(
  children: readonly InlineNode[],
  from: number,
  to: number,
  written: readonly WrittenInlineNode[],
  name: (nodes: InlineNode[], replaced: InlineNode[]) => InlineNode[] = (nodes) => nodes,
): InlineRewrite {
  const length = inlineNodesReferenceLength(children);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > length) {
    throw new SigmaValidationError("inlineReplaceRange", `invalid replace range: ${from}-${to} / ${length}`, { from, to, length });
  }
  if (formulaAround(children, from) || formulaAround(children, to)) {
    throw new SigmaValidationError("inlineMathPartialRange", "a replace range cannot start or end inside an inline math node");
  }

  const scope = sliceInlineNodeRange(children, from, to);
  const match = matchInlineText(scope, written);
  const open = new Map<number, Set<string>>();
  const leaveOpen = (index: number, field: string) => { open.set(index, (open.get(index) ?? new Set()).add(field)); };
  const pieces = listPieces(match).map((piece): RewrittenPiece => {
    const replaced = sliceTokens(scope, match.before, piece.before, piece.beforeEnd);
    const stated = sliceTokens(written, match.after, piece.after, piece.afterEnd);
    if (piece.kept) return { ...piece, replaced: [], nodes: stateOnText(replaced, stated) };
    const context = replaced.length > 0 ? replaced : insertionContext(children, from, to, from + tokenStart(match.before, scope, piece.before));
    const { nodes, undecided } = inheritPresentation(stated, context);
    readInlineTokens(stated).forEach(({ node }, index) => {
      for (const field of undecided.get(node) ?? []) leaveOpen(piece.after + index, field);
    });
    return { ...piece, replaced, nodes: nodes.map(settleInlineNode) };
  });
  const added = pieces.filter(({ kept }) => !kept);
  const named = name(added.flatMap(({ nodes }) => nodes), added.flatMap(({ replaced }) => replaced));
  for (const piece of added) piece.nodes = named.splice(0, piece.nodes.length);

  const now = readInlineTokens(pieces.flatMap(({ nodes }) => nodes));
  eachChangedField(match, now, pieces, leaveOpen);
  const next = mergeAdjacentTextNodes([
    ...sliceInlineNodeRange(children, 0, from),
    ...pieces.flatMap(({ nodes }) => nodes),
    ...sliceInlineNodeRange(children, to, length),
  ].filter((node) => nodeLength(node) > 0));
  return {
    children: next.length > 0 ? next : [{ type: "text", text: "" }],
    undecided: joinTokenFields(now, (index) => open.get(index)),
    lostReferences: listLostReferences(children, from, to, next, match, now, pieces),
  };
}

/** A piece of a rewritten text: what stayed, or what went (`before`–`beforeEnd`) and what is written there. */
interface TextPiece {
  kept: boolean;
  before: number;
  beforeEnd: number;
  after: number;
  afterEnd: number;
}
interface RewrittenPiece extends TextPiece {
  replaced: InlineNode[];
  nodes: InlineNode[];
}

function listPieces(match: InlineTextMatch<unknown, unknown>): TextPiece[] {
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

const tokenStart = (tokens: readonly InlineToken<unknown>[], nodes: readonly WrittenInlineNode[], index: number) => (
  tokens[index]?.at ?? inlineNodesReferenceLength(nodes)
);
const sliceTokens = <Node extends WrittenInlineNode>(nodes: readonly Node[], tokens: readonly InlineToken<unknown>[], from: number, to: number) => (
  sliceInlineNodeRange(nodes, tokenStart(tokens, nodes, from), tokenStart(tokens, nodes, to))
);

/**
 * Calls `leaveOpen` for each field in which a written token (`now`) differs from one it may be, and that its run does
 * not state. That one is another reading of the text around it, or text that went from one place and is in another.
 */
function eachChangedField(
  match: InlineTextMatch<InlineNode, WrittenInlineNode>,
  now: readonly InlineToken<InlineNode>[],
  pieces: readonly TextPiece[],
  leaveOpen: (index: number, field: string) => void,
): void {
  const presentations = new Map<WrittenInlineNode, Presentation>();
  const read = (node: WrittenInlineNode) => {
    const known = presentations.get(node) ?? presentationOf(node);
    presentations.set(node, known);
    return known;
  };
  if (!match.complete) {
    // Too long to tell. Every field in which the text differs is the writer's to say.
    const nodes = [...new Set(match.before.map(({ node }) => node))];
    const uneven = new Set(nodes.flatMap((node) => [...Object.keys(read(node)), ...Object.keys(read(nodes[0]!))].filter((field) => (
      presentationKey(read(node)[field]) !== presentationKey(read(nodes[0]!)[field])
    ))));
    match.after.forEach(({ node }, index) => { for (const field of uneven) if (read(node)[field] === undefined) leaveOpen(index, field); });
    return;
  }
  const compare = (node: InlineNode, index: number) => {
    const was = read(node);
    const is = read(now[index]!.node);
    const stated = read(match.after[index]!.node);
    for (const field of new Set([...Object.keys(was), ...Object.keys(is)])) {
      if (stated[field] === undefined && presentationKey(was[field]) !== presentationKey(is[field])) leaveOpen(index, field);
    }
  };
  match.eachReading((before, after) => { compare(match.before[before]!.node, after); });
  const changed = pieces.filter(({ kept }) => !kept);
  eachTokenAgain(
    match.before, changed.map(({ before, beforeEnd }) => ({ from: before, to: beforeEnd })),
    match.after, changed.map(({ after, afterEnd }) => ({ from: after, to: afterEnd })),
    (before, after) => { compare(match.before[before]!.node, after); },
  );
}

/** Neighbouring tokens with the same fields as one text. */
function joinTokenFields(tokens: readonly InlineToken<InlineNode>[], fieldsOf: (index: number) => Iterable<string> | undefined): InlineTextFields[] {
  const joined: (InlineTextFields & { end: number })[] = [];
  tokens.forEach(({ key }, index) => {
    const fields = [...fieldsOf(index) ?? []].sort();
    if (fields.length === 0) return;
    const last = joined[joined.length - 1];
    if (last && last.end === index && last.fields.join() === fields.join()) Object.assign(last, { text: last.text + key, end: index + 1 });
    else joined.push({ text: key, fields, end: index + 1 });
  });
  return joined.map(({ text, fields }) => ({ text, fields }));
}

/** The nodes a block-local text range holds: its text, and every math atom it touches, whole. */
export function sliceInlineNodeRange<Node extends WrittenInlineNode>(children: readonly Node[], from: number, to: number): Node[] {
  if (to <= from) return [];
  let offset = 0;
  return children.flatMap((child): Node[] => {
    const start = Math.max(0, from - offset);
    const end = Math.min(nodeLength(child), to - offset);
    offset += nodeLength(child);
    if (start >= end) return [];
    return [child.type === "text" ? { ...child, text: child.text.slice(start, end) } : { ...child }];
  });
}

/** Where the formula that `at` is inside of starts and ends. */
function formulaAround(children: readonly WrittenInlineNode[], at: number): [from: number, to: number] | undefined {
  let offset = 0;
  for (const child of children) {
    const end = offset + nodeLength(child);
    if (offset < at && at < end) return child.type === "mathInline" ? [offset, end] : undefined;
    offset = end;
  }
  return undefined;
}

/** What a node says of how its content is presented, `null` included. */
function presentationOf(node: WrittenInlineNode): Presentation {
  return Object.fromEntries(Object.entries(node).filter(([field, value]) => !CONTENT_FIELDS.has(field) && value !== undefined));
}

/** The same for two values that present text alike. Of a reference only the target counts, not its mark. */
function presentationKey(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return [...value].sort().join(",");
  if (typeof value !== "object") return String(value);
  const { kind, id } = value as DocumentReference;
  return `${kind}:${referenceTargetId(id)}`;
}

/** The marks of `value` a formula can have; undefined when it names none of them, which says nothing of a formula. */
function formulaMarks(value: unknown): unknown {
  if (!Array.isArray(value) || value.length === 0) return value;
  const marks = value.filter((mark: TextMark) => mark === "underline" || mark === "boxed");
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

/**
 * `written` with the presentation of the text it replaces: a field a run does not state is what all of the replaced
 * text has in common. Text takes after the replaced text and a formula after the replaced formulas, as long as there
 * are any. A field in which those differ is `undecided` for the runs that do not state it, unless every value it had
 * is stated beside them.
 */
function inheritPresentation(
  written: readonly WrittenInlineNode[],
  replaced: readonly InlineNode[],
): { nodes: WrittenInlineNode[]; undecided: Map<WrittenInlineNode, string[]> } {
  const undecided = new Map<WrittenInlineNode, string[]>();
  const inherited = (type: InlineNode["type"]): Presentation => {
    const runs = written.filter((node) => node.type === type);
    if (runs.length === 0) return {};
    const alike = replaced.filter((node) => node.type === type);
    const sources = (alike.length > 0 ? alike : replaced).map(presentationOf);
    const common: Record<string, unknown> = {};
    for (const field of new Set(sources.flatMap((source) => Object.keys(source)))) {
      const values = new Set(sources.map((source) => presentationKey(source[field])));
      if (values.size === 1) common[field] = sources[0]![field];
      else if (alike.length > 0) {
        for (const run of runs) values.delete(presentationKey(presentationOf(run)[field]));
        values.delete("");
        if (values.size === 0) continue;
        for (const run of runs) if (presentationOf(run)[field] === undefined) undecided.set(run, [...undecided.get(run) ?? [], field]);
      }
    }
    return common;
  };
  const presentation = { text: inherited("text"), mathInline: inherited("mathInline") };
  return { nodes: written.map((node) => withPresentation(withPresentation(node, presentation[node.type]), presentationOf(node))), undecided };
}

/**
 * What text inserted at `at` takes after, where from–to is written anew: the node there, or the one before when the
 * rewritten text ends there. Text counts before a formula. A reference only goes on inside its text, not to what is
 * written right before or after it, unless all of the rewritten text was that reference.
 */
function insertionContext(children: readonly InlineNode[], from: number, to: number, at: number): InlineNode[] {
  const [before] = sliceInlineNodeRange(children, at - 1, at);
  const [after] = sliceInlineNodeRange(children, at, at + 1);
  const beside = [at < to || from === to ? after : undefined, before].filter((node) => node !== undefined);
  const node = beside.find(({ type }) => type === "text") ?? beside[0];
  if (!node) return [];
  const target = presentationKey(presentationOf(node).reference);
  const leadsThere = (nodes: readonly (InlineNode | undefined)[]) => (
    nodes.length > 0 && nodes.every((other) => other && presentationKey(presentationOf(other).reference) === target)
  );
  return node.type !== "text" || leadsThere([before, after]) || leadsThere(sliceInlineNodeRange(children, from, to))
    ? [node] : [{ ...node, reference: undefined }];
}

/** `children` with what the runs of `written`, which are the same text, state of it. */
function stateOnText(children: InlineNode[], written: readonly WrittenInlineNode[]): InlineNode[] {
  let next = children;
  let offset = 0;
  for (const run of written) {
    const end = offset + nodeLength(run);
    const { reference, ...presentation } = presentationOf(run);
    next = mapInlineNodeRange(next, offset, end, (node) => settleInlineNode(withPresentation(node, {
      ...presentation,
      // The reference the text has stays as it is, mark included, when the run names the same target.
      ...(presentationKey(reference) === presentationKey(presentationOf(node).reference) ? {} : { reference }),
    })));
    offset = end;
  }
  return next;
}

/** A paragraph, a heading or a list item: whatever holds inline nodes. */
export interface InlineBlock {
  id: string | undefined;
  children: readonly InlineNode[];
}

/** What `after`, written whole in place of `before`, has no more of what `before` had. */
export interface DroppedPresentation {
  /** The text of the references to targets that are named fewer times. */
  references: string[];
  /** Text that stayed and the fields it lost. A field with another value was changed, not dropped. */
  formatting: InlineTextFields[];
}

/** Tokens of two texts multiplied, over all pairs of blocks that are compared to find which was written as which. */
const MAX_PAIRING_CELLS = 50_000_000;

/**
 * Compares blocks that state all they have with the ones they replace. A block is read with the one that has its id,
 * or else its text, or else keeps most of its text (`matchInlineText`). What went from there and stands somewhere else,
 * in the same words, stayed too.
 */
export function listDroppedPresentation(before: readonly InlineBlock[], after: readonly InlineBlock[]): DroppedPresentation {
  const references = listMissingReferences(
    before.flatMap(({ children }) => listInlineReferences(children)), after.flatMap(({ children }) => listInlineReferences(children)),
  );
  const sides = [before, after].map((blocks) => blocks.map((block): ReadBlock => {
    const tokens = readInlineTokens(block.children);
    return { ...block, tokens, text: tokens.map(({ key }) => key).join(""), matched: new Set(), kept: new Set(), lost: new Map() };
  }));
  const [old, next] = sides as [ReadBlock[], ReadBlock[]];
  const isFormatted = ({ children }: ReadBlock) => children.some((node) => droppedFields(node, PLAIN).length > 0);
  if (!old.some(isFormatted)) return { references, formatting: [] };

  const freeOld = new Set(old);
  const freeNext = new Set(next);
  const pair = (from: ReadBlock, to: ReadBlock) => {
    freeOld.delete(from);
    freeNext.delete(to);
    compareBlocks(from, to);
  };
  const pairWhere = (isPair: (from: ReadBlock, to: ReadBlock) => boolean) => {
    for (const from of [...freeOld].sort((a, b) => Number(isFormatted(b)) - Number(isFormatted(a)))) {
      const candidates = [...freeNext].filter((to) => isPair(from, to));
      const lossOf = (to: ReadBlock) => from.tokens.filter(({ node }, index) => to.tokens[index] && droppedFields(node, to.tokens[index].node).length > 0).length;
      const closest = candidates.length > 1 ? candidates.sort((a, b) => lossOf(a) - lossOf(b))[0] : candidates[0];
      if (closest) pair(from, closest);
    }
  };
  pairWhere((from, to) => from.id !== undefined && from.id === to.id);
  pairWhere((from, to) => from.text === to.text);
  const isMissing = () => old.some((block) => block.tokens.some(({ node }, index) => !block.matched.has(index) && droppedFields(node, PLAIN).length > 0));
  const cells = (blocks: Set<ReadBlock>) => [...blocks].reduce((sum, { tokens }) => sum + tokens.length, 0);
  if (isMissing() && cells(freeOld) * cells(freeNext) <= MAX_PAIRING_CELLS) {
    const pairs = [...freeOld].flatMap((from) => [...freeNext].map((to) => ({
      from, to, kept: matchInlineText(from.children, to.children).kept.reduce((sum, { length }) => sum + length, 0),
    }))).filter(({ from, kept }) => kept > 0 && kept * 2 >= from.tokens.length);
    for (const { from, to } of pairs.sort((a, b) => b.kept - a.kept)) if (freeOld.has(from) && freeNext.has(to)) pair(from, to);
  }
  for (const block of old) findMovedText(block, next);
  return { references, formatting: old.flatMap(({ tokens, kept, lost }) => joinTokenFields(tokens, (index) => kept.has(index) ? undefined : lost.get(index))) };
}

const PLAIN: InlineNode = { type: "text", text: "" };

interface ReadBlock extends InlineBlock {
  tokens: InlineToken<InlineNode>[];
  text: string;
  /** Tokens that are in both blocks of a pair. */
  matched: Set<number>;
  /** Tokens of a replaced block that have all they had wherever they may stand now, and what the others lost. */
  kept: Set<number>;
  lost: Map<number, string[]>;
}

function noteToken(block: ReadBlock, index: number, node: InlineNode): void {
  const fields = droppedFields(block.tokens[index]!.node, node);
  if (fields.length === 0) block.kept.add(index);
  else block.lost.set(index, fields);
}

function compareBlocks(from: ReadBlock, to: ReadBlock): void {
  const match = matchInlineText(from.children, to.children);
  for (const { before, after, length } of match.kept) {
    for (let index = 0; index < length; index += 1) {
      from.matched.add(before + index);
      to.matched.add(after + index);
    }
  }
  match.eachReading((before, after) => { noteToken(from, before, to.tokens[after]!.node); });
}

/** Looks in the text of `next` that is new where it stands for text that went from `block`. */
function findMovedText(block: ReadBlock, next: readonly ReadBlock[]): void {
  for (const run of splitTokens(block.tokens, (index) => droppedFields(block.tokens[index]!.node, PLAIN).length > 0, (a, b) => isPresentedAlike(a.node, b.node))) {
    for (const gone of splitTokens(block.tokens, (index) => index >= run.from && index < run.to && !block.matched.has(index))) {
      for (const { tokens, matched } of next) {
        for (const added of splitTokens(tokens, (index) => !matched.has(index))) {
          eachMovedToken(block.tokens, run, gone, tokens, added, (before, after) => { noteToken(block, before, tokens[after]!.node); });
        }
      }
    }
  }
}

/** The stretches of neighbouring tokens that are `wanted`, and, with `isAlike`, alike. */
function splitTokens(
  tokens: readonly InlineToken<InlineNode>[],
  wanted: (index: number) => boolean,
  isAlike: (a: InlineToken<InlineNode>, b: InlineToken<InlineNode>) => boolean = () => true,
): { from: number; to: number }[] {
  const stretches: { from: number; to: number }[] = [];
  tokens.forEach((token, index) => {
    if (!wanted(index)) return;
    const last = stretches[stretches.length - 1];
    if (last && last.to === index && isAlike(tokens[index - 1]!, token)) last.to = index + 1;
    else stretches.push({ from: index, to: index + 1 });
  });
  return stretches;
}

/** The fields `is` has no value for while `was` has one. Of the marks, one that is gone is enough. References are read apart. */
function droppedFields(was: InlineNode, is: InlineNode): string[] {
  const remaining = presentationOf(is);
  return Object.entries(presentationOf(was)).filter(([field, value]) => {
    if (field === "reference" || presentationKey(value) === "") return false;
    const left = remaining[field];
    return Array.isArray(value) ? value.some((mark) => !Array.isArray(left) || !left.includes(mark)) : presentationKey(left) === "";
  }).map(([field]) => field);
}

/** The references of a paragraph: the text of each, where neighbouring runs to one target are one reference. */
export function listInlineReferences(children: readonly InlineNode[]): { target: string; text: string }[] {
  const references: { target: string; text: string }[] = [];
  let previous = "";
  for (const node of children) {
    // A formula inside a reference's text holds none itself.
    if (node.type === "mathInline" || node.text.length === 0) continue;
    const target = presentationKey(node.reference);
    if (target && target === previous) references[references.length - 1]!.text += node.text;
    else if (target) references.push({ target, text: node.text });
    previous = target;
  }
  return references;
}

/** The text of the references of `before` that `after` has no more: each needs one of its own there, or to be a part of one. */
function listMissingReferences(before: ReturnType<typeof listInlineReferences>, after: ReturnType<typeof listInlineReferences>): string[] {
  const remaining = after.map((reference) => ({ ...reference, isUsed: false }));
  const others = before.filter(({ target, text }) => {
    const same = remaining.find((reference) => reference.target === target && reference.text.includes(text));
    if (same) Object.assign(same, { text: same.text.replace(text, ""), isUsed: true });
    return !same;
  });
  return others.filter(({ target }) => {
    const free = remaining.find((reference) => reference.target === target && !reference.isUsed);
    if (free) free.isUsed = true;
    return !free;
  }).map(({ text }) => text);
}

/**
 * The references of the rewritten text that are gone without a word: no run written in the place of one states a
 * `reference`, be it `null`, and its target is not named somewhere else instead.
 */
function listLostReferences(
  before: readonly InlineNode[],
  from: number,
  to: number,
  after: readonly InlineNode[],
  match: InlineTextMatch<InlineNode, WrittenInlineNode>,
  now: readonly InlineToken<InlineNode>[],
  pieces: readonly TextPiece[],
): string[] {
  const targetOf = (node: WrittenInlineNode | undefined) => presentationKey(node && presentationOf(node).reference);
  const isStated = (index: number) => presentationOf(match.after[index]!.node).reference !== undefined;
  const countOf = (children: readonly InlineNode[], target: string) => listInlineReferences(children).filter((reference) => reference.target === target).length;
  const pieceOf = (index: number) => pieces.find((piece) => piece.before <= index && index < piece.beforeEnd)!;
  const gone = splitTokens(match.before, (index) => targetOf(match.before[index]!.node) !== "", (a, b) => targetOf(a.node) === targetOf(b.node))
    .filter(({ from: start, to: end }) => {
      const target = targetOf(match.before[start]!.node);
      // A part of it stands before or after the rewritten text.
      return !(start === 0 && targetOf(sliceInlineNodeRange(before, from - 1, from)[0]) === target)
        && !(end === match.before.length && targetOf(sliceInlineNodeRange(before, to, to + 1)[0]) === target);
    })
    .map(({ from: start, to: end }) => {
      const places = [...new Set(match.before.slice(start, end).map((_, index) => pieceOf(start + index)))];
      // Of a piece that stayed, the tokens that were the reference's; of one that went, all that is written there.
      const writtenAt = (piece: TextPiece) => {
        const [first, last] = piece.kept
          ? [piece.after + Math.max(start, piece.before) - piece.before, piece.after + Math.min(end, piece.beforeEnd) - piece.before]
          : [piece.after, piece.afterEnd];
        return Array.from({ length: last - first }, (_, index) => first + index);
      };
      const stayed = places.filter(({ kept }) => kept).flatMap(writtenAt);
      const there = places.flatMap(writtenAt);
      const spoken = stayed.length > 0 ? stayed : there;
      return {
        target: targetOf(match.before[start]!.node),
        text: match.before.slice(start, end).map(({ key }) => key).join(""),
        remains: there.some((index) => targetOf(now[index]!.node) === targetOf(match.before[start]!.node)),
        isSpokenOf: spoken.length > 0 && spoken.every(isStated),
      };
    })
    .filter(({ remains }) => !remains);
  return [...new Set(gone.map(({ target }) => target))].flatMap((target) => {
    const ofTarget = gone.filter((reference) => reference.target === target);
    const silent = ofTarget.filter(({ isSpokenOf }) => !isSpokenOf);
    const missing = countOf(before, target) - countOf(after, target) - (ofTarget.length - silent.length);
    return missing > 0 ? silent.map(({ text }) => text) : [];
  });
}

function validateFormatPatch(patch: InlineFormatPatch): void {
  if (patch.fontFamily !== undefined && patch.fontFamily !== null && !isSafeCssFontFamily(patch.fontFamily)) {
    throw new SigmaValidationError("unsafeFontFamily", "unsafe font-family value");
  }
  if (
    patch.fontSize !== undefined
    && patch.fontSize !== null
    && (!Number.isFinite(patch.fontSize) || patch.fontSize <= 0 || patch.fontSize > 512)
  ) {
    throw new SigmaValidationError("fontSizeRange", "font size must be within (0, 512] pt");
  }
  if (
    patch.boxed?.paddingY !== undefined
    && (!Number.isFinite(patch.boxed.paddingY) || patch.boxed.paddingY < 0 || patch.boxed.paddingY > 100)
  ) {
    throw new SigmaValidationError("boxedPaddingRange", "boxed vertical padding must be within [0, 100]");
  }
  if (patch.fontFamily === undefined && patch.fontSize === undefined && patch.boxed === undefined && patch.reference === undefined) {
    throw new SigmaValidationError("emptyFormatPatch", "a format patch must change at least one property");
  }
}

function applyInlineFormatPatch<T extends InlineNode>(child: T, patch: InlineFormatPatch): T {
  const next: InlineNode = { ...child };
  if (patch.fontFamily !== undefined) {
    if (patch.fontFamily === null) {
      delete next.fontFamily;
    } else {
      next.fontFamily = patch.fontFamily.trim();
    }
  }
  if (patch.fontSize !== undefined) {
    if (patch.fontSize === null) {
      delete next.fontSize;
    } else {
      next.fontSize = patch.fontSize;
    }
  }
  if (patch.reference !== undefined && next.type === "text") {
    if (patch.reference === null) {
      delete next.reference;
    } else if (presentationKey(next.reference) !== presentationKey(patch.reference)) {
      next.reference = { ...patch.reference };
    }
  }
  if (patch.boxed) {
    const marks = new Set<TextMark>(next.marks ?? []);
    if (patch.boxed.enabled) {
      marks.add("boxed");
      if (patch.boxed.paddingY !== undefined) next.boxedPaddingY = patch.boxed.paddingY;
      if (patch.boxed.variant !== undefined) next.boxedVariant = patch.boxed.variant;
      if (patch.boxed.tone !== undefined) next.boxedTone = patch.boxed.tone;
    } else {
      marks.delete("boxed");
      delete next.boxedPaddingY;
      delete next.boxedVariant;
      delete next.boxedTone;
      delete next.boxedRoundness;
    }
    if (marks.size > 0) {
      next.marks = [...marks] as T["marks"];
    } else {
      delete next.marks;
    }
  }
  return next as T;
}

function mergeAdjacentTextNodes(children: readonly InlineNode[]): InlineNode[] {
  const merged: InlineNode[] = [];
  for (const child of children) {
    const previous = merged[merged.length - 1];
    if (previous?.type === "text" && child.type === "text" && haveSameTextStyle(previous, child)) {
      previous.text += child.text;
    } else {
      merged.push({ ...child });
    }
  }
  return merged;
}

function haveSameTextStyle(left: TextInlineNode, right: TextInlineNode): boolean {
  return left.mentionUserId === right.mentionUserId && isPresentedAlike(left, right);
}

/** Whether the two say the same of their text in every field, also in one a later version adds. */
function isPresentedAlike(left: InlineNode, right: InlineNode): boolean {
  const ofLeft = presentationOf(left);
  const ofRight = presentationOf(right);
  return [...new Set([...Object.keys(ofLeft), ...Object.keys(ofRight)])].every((field) => (
    presentationKey(ofLeft[field]) === presentationKey(ofRight[field])
  ));
}
