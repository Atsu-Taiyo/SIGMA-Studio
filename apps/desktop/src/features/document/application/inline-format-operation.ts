import { isSafeCssFontFamily } from "../css-safety";
import type { BoxedTone, BoxedVariant, DocumentReference, InlineNode, TextInlineNode, TextMark } from "../model";
import { SigmaValidationError } from "../validation-error";
import {
  findFormattingLoss, isWholeWord, joinFields, joinTokenFields, listPieces, listWords, splitFields,
  type FormattingLoss, type InlineTextFields, type TextPiece, type TextRange,
} from "./formatted-text";
import { FORMULA_MARKS, isPresentedAlike, presentationKey, presentationOf, TEXT_ONLY_FIELDS, type Presentation, type WrittenInlineNode } from "./inline-presentation";
import { eachKeptToken, eachTokenAgain, matchInlineText, readInlineTokens, type InlineTextMatch, type InlineToken } from "./inline-text-match";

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

/** What `rewriteInlineNodeRange` made, and what it could not decide for the writer. */
export interface InlineRewrite extends FormattingLoss {
  children: InlineNode[];
  /**
   * Text of the result whose reference is the writer's to say, and no written run states it: the text it replaces
   * leads to more than one place, or it may be text that had another reference.
   */
  undecided: InlineTextFields[];
}

/**
 * Writes `written` in place of from–to, changing no more than it states. The text that stayed (`matchInlineText`) is
 * the paragraph's own runs, with their ids, and takes the fields a written run states for it. The text between is new:
 * what a run does not state, it takes from the text it replaces (`inheritPresentation`). `name` gives the new nodes
 * their ids, next to the nodes they replace. What goes of the formatting is not the writer's word (`findFormattingLoss`).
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
  const open = new Set<number>();
  const stated = new Set(written.map((node) => presentationKey(presentationOf(node).reference)));
  const pieces = listPieces(match).map((piece): RewrittenPiece => {
    const replaced = sliceTokens(scope, match.before, piece.before, piece.beforeEnd);
    const runs = sliceTokens(written, match.after, piece.after, piece.afterEnd);
    if (piece.kept) return { ...piece, replaced: [], nodes: stateOnText(replaced, runs) };
    const context = replaced.length > 0 ? replaced : insertionContext(children, from, to, from + tokenStart(match.before, scope, piece.before));
    const { nodes, undecided } = inheritPresentation(runs, context, stated);
    readInlineTokens(runs).forEach(({ node }, index) => { if (undecided.has(node)) open.add(piece.after + index); });
    return { ...piece, replaced, nodes: nodes.map(settleInlineNode) };
  });
  const added = pieces.filter(({ kept }) => !kept);
  const named = name(added.flatMap(({ nodes }) => nodes), added.flatMap(({ replaced }) => replaced));
  for (const piece of added) piece.nodes = named.splice(0, piece.nodes.length);

  const now = readInlineTokens(pieces.flatMap(({ nodes }) => nodes));
  for (const index of listChangedReferences(match, now, pieces)) open.add(index);
  const next = mergeAdjacentTextNodes([
    ...sliceInlineNodeRange(children, 0, from),
    ...pieces.flatMap(({ nodes }) => nodes),
    ...sliceInlineNodeRange(children, to, length),
  ].filter((node) => nodeLength(node) > 0));
  return {
    children: next.length > 0 ? next : [{ type: "text", text: "" }],
    undecided: joinTokenFields(now, (index) => open.has(index) ? ["reference"] : []),
    ...findLossOfRange(sliceInlineNodeRange(children, 0, from), match, now, sliceInlineNodeRange(children, to, length)),
  };
}

/**
 * The same for the whole text of several fields, the paragraphs of a shape or of a table's cell: `fields` has the new
 * runs of each of those in `written`.
 */
export function rewriteInlineFields(
  before: readonly (readonly InlineNode[])[],
  written: readonly (readonly WrittenInlineNode[])[],
): Omit<InlineRewrite, "children"> & { fields: InlineNode[][] } {
  const text = joinFields(before);
  const { children, ...rest } = rewriteInlineNodeRange(text, 0, inlineNodesReferenceLength(text), joinFields(written));
  return { fields: splitFields(children), ...rest };
}

interface RewrittenPiece extends TextPiece {
  replaced: InlineNode[];
  nodes: InlineNode[];
}

const tokenStart = (tokens: readonly InlineToken<unknown>[], nodes: readonly WrittenInlineNode[], index: number) => (
  tokens[index]?.at ?? inlineNodesReferenceLength(nodes)
);
const sliceTokens = <Node extends WrittenInlineNode>(nodes: readonly Node[], tokens: readonly InlineToken<unknown>[], from: number, to: number) => (
  sliceInlineNodeRange(nodes, tokenStart(tokens, nodes, from), tokenStart(tokens, nodes, to))
);

/**
 * The written tokens (`now`) that lead elsewhere than one they may be, where their run states no reference. That one is
 * another reading of the text around it, or text that went from one place and is in another.
 */
function listChangedReferences(
  match: InlineTextMatch<InlineNode, WrittenInlineNode>,
  now: readonly InlineToken<InlineNode>[],
  pieces: readonly TextPiece[],
): number[] {
  const targetOf = ({ node }: InlineToken<WrittenInlineNode>) => presentationKey(presentationOf(node).reference);
  const targets = { before: match.before.map(targetOf), now: now.map(targetOf) };
  const isOpen = (index: number) => presentationOf(match.after[index]!.node).reference === undefined;
  if (!match.complete) {
    // Too long to tell.
    return new Set(targets.before).size > 1 ? [...match.after.keys()].filter(isOpen) : [];
  }
  const changed: number[] = [];
  const compare = (index: number, other: number) => { if (targets.before[index] !== targets.now[other] && isOpen(other)) changed.push(other); };
  const isOfOtherWord = createOtherWordFinder(match);
  match.eachReading((index, other) => { if (!isOfOtherWord(index, other)) compare(index, other); });
  const gone = pieces.filter(({ kept }) => !kept);
  eachTokenAgain(
    match.before, gone.map(({ before, beforeEnd }) => ({ from: before, to: beforeEnd })),
    match.after, gone.map(({ after, afterEnd }) => ({ from: after, to: afterEnd })),
    compare,
  );
  return changed;
}

/**
 * Finds whether a token of a word that stayed is read as one of another word: the 最 of 最重要 as that of 最初. The rest
 * of the word says which one it is.
 */
function createOtherWordFinder({ before, after, kept }: InlineTextMatch<InlineNode, WrittenInlineNode>): (index: number, other: number) => boolean {
  const wordAt: TextRange[] = [];
  for (const piece of kept) {
    for (const word of listWords(after, { from: piece.after, to: piece.after + piece.length })) {
      if (isWholeWord(after, word)) for (let index = word.from; index < word.to; index += 1) wordAt[index] = word;
    }
  }
  return (index, other) => {
    const word = wordAt[other];
    return word !== undefined && after.slice(word.from, word.to).some(({ key }, at) => before[index - other + word.from + at]?.key !== key);
  };
}

/** `findFormattingLoss` for a rewritten range with the text of the paragraph `before` and `after` it, where a reference may go on. */
function findLossOfRange(
  before: readonly InlineNode[],
  match: InlineTextMatch<InlineNode, WrittenInlineNode>,
  now: readonly InlineToken<InlineNode>[],
  after: readonly InlineNode[],
): FormattingLoss {
  const [head, tail] = [readInlineTokens(before), readInlineTokens(after)];
  const beside = [
    { before: 0, after: 0, length: head.length },
    { before: head.length + match.before.length, after: head.length + match.after.length, length: tail.length },
  ];
  return findFormattingLoss({
    before: [...head, ...match.before, ...tail],
    after: [...head, ...match.after, ...tail],
    kept: [beside[0]!, ...match.kept.map((piece) => ({ ...piece, before: head.length + piece.before, after: head.length + piece.after })), beside[1]!],
    complete: match.complete,
    eachReading: (visit) => {
      eachKeptToken(beside, visit);
      match.eachReading((index, other) => { visit(head.length + index, head.length + other); });
    },
  }, [...head, ...now, ...tail], (index, field) => {
    const written = match.after[index - head.length];
    return written !== undefined && presentationOf(written.node)[field] !== undefined;
  });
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

/** The marks of `value` a formula can have; undefined when it names none of them, which says nothing of a formula. */
function formulaMarks(value: unknown): unknown {
  if (!Array.isArray(value) || value.length === 0) return value;
  const marks = value.filter((mark: TextMark) => FORMULA_MARKS.has(mark));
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
 * are any. `undecided`: the runs that state no reference where those of the replaced text differ, unless the writer
 * says where each of them is: it is in `stated`.
 */
function inheritPresentation(
  written: readonly WrittenInlineNode[],
  replaced: readonly InlineNode[],
  stated: ReadonlySet<string>,
): { nodes: WrittenInlineNode[]; undecided: Set<WrittenInlineNode> } {
  const undecided = new Set<WrittenInlineNode>();
  const inherited = (type: InlineNode["type"]): Presentation => {
    const runs = written.filter((node) => node.type === type);
    if (runs.length === 0) return {};
    const alike = replaced.filter((node) => node.type === type);
    const sources = (alike.length > 0 ? alike : replaced).map(presentationOf);
    const common: Record<string, unknown> = {};
    for (const field of new Set(sources.flatMap((source) => Object.keys(source)))) {
      const values = new Set(sources.map((source) => presentationKey(source[field])));
      if (values.size === 1) common[field] = sources[0]![field];
      else if (alike.length > 0 && field === "reference") {
        if ([...values].every((value) => value === "" || stated.has(value))) continue;
        for (const run of runs) if (presentationOf(run).reference === undefined) undecided.add(run);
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
