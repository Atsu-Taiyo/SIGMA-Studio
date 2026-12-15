import { isSafeCssFontFamily } from "../css-safety";
import type { BoxedTone, BoxedVariant, DocumentReference, InlineNode, TextMark } from "../model";
import { SigmaValidationError } from "../validation-error";
import { isSameRun, presentationKey } from "./inline-presentation";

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

/** Plain-text length used by AI text-range anchors. Math atoms are represented as `$TeX$`. */
export function inlineNodesReferenceLength(children: readonly InlineNode[]): number {
  return children.reduce((length, child) => (
    length + (child.type === "text" ? child.text.length : child.tex.length + 2)
  ), 0);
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

  let offset = 0;
  const formatted = children.flatMap((child): InlineNode[] => {
    const nodeLength = child.type === "text" ? child.text.length : child.tex.length + 2;
    const nodeFrom = offset;
    const nodeTo = offset + nodeLength;
    offset = nodeTo;

    const overlapFrom = Math.max(from, nodeFrom);
    const overlapTo = Math.min(to, nodeTo);
    if (overlapFrom >= overlapTo) {
      return [child];
    }
    if (child.type === "mathInline") {
      if (patch.reference) throw new SigmaValidationError("inlineReferenceMath", "a formula cannot hold a reference");
      return [applyInlineFormatPatch(child, patch)];
    }

    const localFrom = overlapFrom - nodeFrom;
    const localTo = overlapTo - nodeFrom;
    return [
      ...(localFrom > 0 ? [{ ...child, text: child.text.slice(0, localFrom) }] : []),
      applyInlineFormatPatch({ ...child, text: child.text.slice(localFrom, localTo) }, patch),
      ...(localTo < child.text.length ? [{ ...child, text: child.text.slice(localTo) }] : []),
    ];
  });

  return mergeAdjacentTextNodes(formatted);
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
    if (previous?.type === "text" && child.type === "text" && isSameRun(previous, child)) {
      previous.text += child.text;
    } else {
      merged.push({ ...child });
    }
  }
  return merged;
}
