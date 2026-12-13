import { isSafeCssFontFamily } from "../css-safety";
import type { BoxedTone, BoxedVariant, DocumentReference, InlineNode, MathInlineNode, TextInlineNode, TextMark } from "../model";
import { SigmaValidationError } from "../validation-error";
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
export type WrittenInlineNode = Written<TextInlineNode> | Written<MathInlineNode>;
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

/** What `rewriteInlineNodeRange` made, and what it could not decide for the writer. */
export interface InlineRewrite {
  children: InlineNode[];
  /**
   * Presentation fields that differ within the replaced text and that no written run states. Which part of the new
   * text should have them is the writer's to say: the runs as they are would drop or spread them.
   */
  undecided: string[];
  /** The text of the references that went with the replaced text, when no written run says so. */
  lostReferences: string[];
}

/**
 * Writes `written` in place of from–to, changing no more than it states. The text the two have in common at the
 * start and at the end stays the paragraph's own runs, with their ids, and takes the fields a written run states for
 * it. The text between is new: what a run does not state, it takes from the text it replaces (`inheritPresentation`).
 * `name` gives the new nodes their ids, next to the nodes they replace.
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
  if (from < to && (formulaAround(children, from) || formulaAround(children, to))) {
    throw new SigmaValidationError("inlineMathPartialRange", "a replace range cannot cover part of an inline math node");
  }

  const kept = keptText(sliceInlineNodeRange(children, from, to), written);
  const writtenEnd = inlineNodesReferenceLength(written) - kept.end;
  const start = from + kept.start;
  const end = to - kept.end;
  const replaced = sliceInlineNodeRange(children, start, end);
  const news = sliceInlineNodeRange(written, kept.start, writtenEnd);
  const undecided = new Set<string>();
  const nodes = inheritPresentation(news, replaced.length > 0 ? replaced : insertionContext(children, from, to, start), undecided).map(settleInlineNode);
  const rewritten = [
    ...sliceInlineNodeRange(children, 0, start),
    ...name(nodes, replaced),
    ...sliceInlineNodeRange(children, end, length),
  ];
  const stated = stateOnText(
    stateOnText(rewritten, from, sliceInlineNodeRange(written, 0, kept.start)),
    from + writtenEnd,
    sliceInlineNodeRange(written, writtenEnd, writtenEnd + kept.end),
  );
  const next = mergeAdjacentTextNodes(stated.filter((node) => nodeLength(node) > 0));
  return {
    children: next.length > 0 ? next : [{ type: "text", text: "" }],
    undecided: [...undecided],
    lostReferences: listLostReferences(children, rewritten, replaced, news),
  };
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

/** How much text the two have in common at the start and at the end, in whole characters and whole formulas. */
function keptText(replaced: readonly InlineNode[], written: readonly WrittenInlineNode[]): { start: number; end: number } {
  const textOf = (nodes: readonly WrittenInlineNode[]) => nodes.map((node) => node.type === "text" ? node.text : `$${node.tex}$`).join("");
  const before = textOf(replaced);
  const after = textOf(written);
  const limit = Math.min(before.length, after.length);
  let start = 0;
  while (start < limit && before[start] === after[start]) start += 1;
  if (/[\uD800-\uDBFF]$/u.test(before.slice(0, start))) start -= 1;
  for (let inside = true; inside;) {
    const formula = formulaAround(replaced, start) ?? formulaAround(written, start);
    if (formula) start = formula[0];
    else inside = false;
  }

  let end = 0;
  while (end < limit - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end += 1;
  if (end > 0 && /^[\uDC00-\uDFFF]/u.test(before.slice(before.length - end))) end -= 1;
  for (let inside = true; inside;) {
    const inReplaced = formulaAround(replaced, before.length - end);
    const inWritten = formulaAround(written, after.length - end);
    if (inReplaced) end = before.length - inReplaced[1];
    else if (inWritten) end = after.length - inWritten[1];
    else inside = false;
  }
  return { start, end };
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
 * are any. A field in which those differ is taken from neither, and goes to `undecided` when no run states it.
 */
function inheritPresentation(
  written: readonly WrittenInlineNode[],
  replaced: readonly InlineNode[],
  undecided: Set<string>,
): WrittenInlineNode[] {
  const inherited = (type: InlineNode["type"]): Presentation => {
    const statements = written.filter((node) => node.type === type).map(presentationOf);
    if (statements.length === 0) return {};
    const alike = replaced.filter((node) => node.type === type);
    const sources = (alike.length > 0 ? alike : replaced).map(presentationOf);
    const common: Record<string, unknown> = {};
    for (const field of new Set(sources.flatMap((source) => Object.keys(source)))) {
      const [first, ...others] = sources.map((source) => source[field]);
      if (others.every((value) => presentationKey(value) === presentationKey(first))) common[field] = first;
      else if (alike.length > 0 && statements.every((statement) => statement[field] === undefined)) undecided.add(field);
    }
    return common;
  };
  const presentation = { text: inherited("text"), mathInline: inherited("mathInline") };
  return written.map((node) => withPresentation(withPresentation(node, presentation[node.type]), presentationOf(node)));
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

/** `children` with what the runs of `written` state applied to the text they stand for, which starts at `at`. */
function stateOnText(children: InlineNode[], at: number, written: readonly WrittenInlineNode[]): InlineNode[] {
  let next = children;
  let offset = at;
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

/** A paragraph's text that loses something in an edit, and the fields it loses. */
export interface DroppedPresentation {
  text: string;
  fields: string[];
}

/**
 * Two versions of a paragraph: how much text they have in common at the start and at the end, and what that text no
 * longer has of its presentation. A field with another value was changed, not dropped. References are read apart
 * (`listInlineReferences`), since they count also where the text around them is new.
 */
export function compareInlinePresentation(before: readonly InlineNode[], after: readonly InlineNode[]): { kept: number; dropped: DroppedPresentation[] } {
  const { start, end } = keptText(before, after);
  const beforeLength = inlineNodesReferenceLength(before);
  const afterLength = inlineNodesReferenceLength(after);
  const dropped = [[0, 0, start], [beforeLength - end, afterLength - end, end]].flatMap(([from, to, length]) => {
    const parts: DroppedPresentation[] = [];
    for (let at = 0; at < length;) {
      const [was] = sliceInlineNodeRange(before, from + at, from + length);
      const [is] = sliceInlineNodeRange(after, to + at, to + length);
      const size = Math.min(nodeLength(was!), nodeLength(is!));
      const fields = droppedFields(was!, is!);
      const text = was!.type === "text" ? was!.text.slice(0, size) : `$${was!.tex}$`;
      const last = parts[parts.length - 1];
      if (last && last.fields.join() === fields.join()) last.text += text;
      else parts.push({ text, fields });
      at += size;
    }
    return parts.filter(({ fields }) => fields.length > 0);
  });
  return { kept: start + end, dropped };
}

/** The fields `is` has no value for while `was` has one. Of the marks, one that is gone is enough. */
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

/**
 * The references of `before` that are not in `after`, unless the written runs speak of as many: by taking one off
 * (`null`) or by naming a target the paragraph did not have.
 */
function listLostReferences(
  before: readonly InlineNode[],
  after: readonly InlineNode[],
  replaced: readonly InlineNode[],
  written: readonly WrittenInlineNode[],
): string[] {
  const had = listInlineReferences(before);
  const has = listInlineReferences(after);
  const countOf = (references: typeof had, target: string) => references.filter((reference) => reference.target === target).length;
  const missing = [...new Set(had.map(({ target }) => target))].reduce((sum, target) => sum + Math.max(0, countOf(had, target) - countOf(has, target)), 0);
  const spoken = written.filter((node) => {
    const { reference } = presentationOf(node);
    return reference === null || (reference !== undefined && countOf(had, presentationKey(reference)) === 0);
  }).length;
  if (missing <= spoken) return [];
  return listInlineReferences(replaced).filter(({ target }) => countOf(has, target) < countOf(had, target)).map(({ text }) => text);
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

/** Whether the two say the same of their text in every field, also in one a later version adds. */
function haveSameTextStyle(left: TextInlineNode, right: TextInlineNode): boolean {
  const ofLeft = presentationOf(left);
  const ofRight = presentationOf(right);
  return left.mentionUserId === right.mentionUserId
    && [...new Set([...Object.keys(ofLeft), ...Object.keys(ofRight)])].every((field) => (
      presentationKey(ofLeft[field]) === presentationKey(ofRight[field])
    ));
}
