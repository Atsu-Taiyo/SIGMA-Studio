import type { EditorView } from "@tiptap/pm/view";
import type { Mark } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";

import { stepFontSize, type FontSizeStepDirection } from "@/features/document/font-size-step";
import { pxToPt } from "@/features/document/overlay-text-font";

export interface SelectionFontSize {
  /** The first effective size; mixed selections retain a numeric stepping origin. */
  fontSize: number | null;
  fontSizeMixed: boolean;
}

/** Read a selected shape's static text, including headings and inline overrides. */
export function readRenderedTextFontSize(root: HTMLElement): SelectionFontSize {
  const elements = new Set<Element>();
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let text = walker.nextNode();
  while (text) {
    if (text.textContent?.trim() && text.parentElement) {
      // Math renderers scale fraction/subscript glyphs inside the semantic inline node.
      // Its frame owns the document font size, independent of the rendering engine.
      elements.add(text.parentElement.closest("[data-sigma-doc-math-inline]") ?? text.parentElement);
    }
    text = walker.nextNode();
  }
  let fontSize: number | null = null;
  for (const element of elements.size ? elements : [root]) {
    const px = Number.parseFloat(root.ownerDocument.defaultView!.getComputedStyle(element).fontSize);
    if (!Number.isFinite(px) || px <= 0) continue;
    const current = pxToPt(px);
    if (fontSize !== null && Math.abs(fontSize - current) > 0.001) return { fontSize, fontSizeMixed: true };
    fontSize ??= current;
  }
  return { fontSize, fontSizeMixed: false };
}

/** Read the rendered inheritance without writing explicit sizes into SigmaDoc. */
export function readSelectionFontSize(
  view: EditorView,
  range: { from: number; to: number } = view.state.selection,
): SelectionFontSize {
  const { fontSize, fontSizeMixed } = readSelectionFontSizeDetails(view, range);
  return { fontSize, fontSizeMixed };
}

/** Distinguish selected inline content from empty blocks and boundary/caret fallbacks. */
export function readSelectionFontSizeDetails(
  view: EditorView,
  range: { from: number; to: number } = view.state.selection,
): SelectionFontSize & { hasInlineContent: boolean } {
  const { state } = view;
  const readSize = createEffectiveFontSizeReader(view);

  if (range.from === range.to) {
    const $pos = state.doc.resolve(range.from);
    return {
      fontSize: readSize(range.from, state.storedMarks ?? $pos.marks(), true),
      fontSizeMixed: false,
      hasInlineContent: false,
    };
  }

  let fontSize: number | null = null;
  let fontSizeMixed = false;
  let hasInlineContent = false;
  const emptyBlocks: Array<{ pos: number; marks: readonly Mark[] }> = [];
  const measure = (pos: number, marks: readonly Mark[]) => {
    const current = readSize(pos, marks);
    if (current !== null) {
      if (fontSize === null) fontSize = current;
      else if (Math.abs(fontSize - current) > 0.001) fontSizeMixed = true;
    }
  };
  state.doc.nodesBetween(range.from, range.to, (node, pos) => {
    if (fontSizeMixed) return false;
    if (node.isInline && (node.isLeaf || node.isAtom)) {
      hasInlineContent = true;
      measure(pos, node.marks);
      return false;
    }
    if (node.isTextblock && node.childCount === 0) {
      emptyBlocks.push({ pos, marks: node.marks });
      return false;
    }
    return true;
  });
  // Empty paragraphs only own the effective size when no inline content is selected.
  if (!hasInlineContent) {
    for (const { pos, marks } of emptyBlocks) {
      measure(pos, marks);
      if (fontSizeMixed) break;
    }
  }
  if (fontSize === null) {
    // A paragraph-end → next-paragraph-start range contains only a boundary. Read
    // its start exactly like a caret, without persisting derived font attributes.
    const $from = state.doc.resolve(range.from);
    fontSize = readSize(range.from, state.storedMarks ?? $from.marks(), true);
  }
  return { fontSize, fontSizeMixed, hasInlineContent };
}

/**
 * A run's own size, or — when it names none — the size it inherits from its paragraph, heading or
 * document default, read from the rendered DOM so no derived size is written into SigmaDoc.
 */
function createEffectiveFontSizeReader(view: EditorView) {
  const styleCache = new Map<Element, number | null>();
  return (pos: number, marks: readonly Mark[], caret = false): number | null => {
    const size = marks.find((mark) => mark.type.name === "styledText")?.attrs.fontSize;
    if (typeof size === "number" && Number.isFinite(size) && size > 0) return size;

    // nodeDOM gives the run wrapper rather than internally scaled math glyphs.
    // At a caret, domAtPos also handles empty paragraphs.
    const at = view.domAtPos(pos, caret ? -1 : 1);
    const node = caret
      ? (at.node.nodeType === 3 ? at.node : at.node.childNodes[at.offset] ?? at.node)
      : view.nodeDOM(pos) ?? at.node;
    const element = node.nodeType === 1 ? node as Element : node.parentElement;
    if (!element) return null;
    if (!styleCache.has(element)) {
      const px = Number.parseFloat(view.dom.ownerDocument.defaultView!.getComputedStyle(element).fontSize);
      styleCache.set(element, Number.isFinite(px) && px > 0 ? pxToPt(px) : null);
    }
    return styleCache.get(element) ?? null;
  };
}

/**
 * Steps every selected run by one size from its own effective size (10 and 14 → 11 and 15), in
 * the given transaction so one undo reverts the whole step. Runs without a size of their own start
 * from the size they inherit. Returns false when the selection holds no inline content (a caret or
 * empty paragraphs): the caller then steps the one size the toolbar shows, as before.
 */
export function stepSelectedRunFontSizes(
  tr: Transaction,
  view: EditorView,
  direction: FontSizeStepDirection,
): boolean {
  const markType = tr.doc.type.schema.marks.styledText;
  if (!markType || tr.selection.empty) return false;
  const readSize = createEffectiveFontSizeReader(view);
  // Measure every run before changing any: the DOM still shows the state the sizes were read from.
  const segments: Array<{ from: number; to: number; attrs: Record<string, unknown> }> = [];
  for (const { $from, $to } of tr.selection.ranges) {
    const from = $from.pos;
    const to = $to.pos;
    tr.doc.nodesBetween(from, to, (node, pos, parent) => {
      if (!node.isInline) return true;
      if (!parent?.type.allowsMarkType(markType)) return false;
      const size = readSize(pos, node.marks);
      if (size === null) return false;
      const existing = markType.isInSet(node.marks);
      segments.push({
        from: Math.max(pos, from),
        to: Math.min(pos + node.nodeSize, to),
        attrs: { ...existing?.attrs, fontSize: stepFontSize(size, direction) },
      });
      return false;
    });
  }
  if (segments.length === 0) return false;
  for (const { from, to, attrs } of segments) {
    if (from < to) tr.addMark(from, to, markType.create(attrs));
  }
  return true;
}
