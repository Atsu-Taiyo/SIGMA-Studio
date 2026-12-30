import {
  DEFAULT_PAGE_FOOTER,
  DEFAULT_PAGE_HEADER,
  TEX_BODY_FONT_FAMILY,
  establishedBodyFontFamily,
  type BoxBlockChildBlock,
  type InlineNode,
  type ListNode,
  type PageRunningRegion,
  type ProblemNode,
  type SigmaBlock,
  type SigmaDocument,
  type SigmaTableSpec,
} from "@/features/document";
import { boxFrameAppliesFontFamily, resolveBoxFrame } from "@/lib/box-blocks";
import { shouldShowProblemNumber } from "@/lib/problem-numbering";

/**
 * Default TeX typography sizes (pt) applied when AI inserts content into a blank
 * document or an existing TeX-styled document. Matches Japanese TeX (`jsarticle`/`jlreq`)
 * handout proportions and `TEXTBOOK_SIZES` in `cli/local-typography.ts`.
 */
export const AI_TEX_DEFAULT_SIZES = {
  title: 15,
  section: 12,
  subheading: 10.5,
  body: 10.5,
  table: 10.5,
  running: 9,
} as const;

export const AI_TEX_TABLE_DEFAULT_BORDER_COLOR = "#111111";
export const AI_TEX_TABLE_DEFAULT_BORDER_WIDTH = 0.75;

/**
 * Returns true when AI insertions should default to TeX Mincho typography:
 * - Blank / empty documents (no established non-whitespace body text yet), or
 * - Documents whose dominant body text is already TeX Mincho.
 *
 * Existing documents written in another font (e.g. M PLUS 1p or a custom face)
 * return false so AI edits preserve the document's existing look without mixing fonts.
 */
export function shouldApplyAiTexDefaults(document: Pick<SigmaDocument, "content">): boolean {
  const established = establishedBodyFontFamily(document.content);
  return established === null || established === TEX_BODY_FONT_FAMILY;
}

/**
 * Creates TeX-styled default header and footer regions (disabled by default)
 * for newly created blank documents so enabling them immediately renders in 9pt TeX Mincho.
 */
export function createTexDefaultRunningRegions(): {
  header: PageRunningRegion;
  footer: PageRunningRegion;
} {
  const styleRegion = (region: PageRunningRegion): PageRunningRegion => ({
    ...region,
    blocks: region.blocks.map((block) => (
      block.type === "paragraph" || block.type === "heading"
        ? {
            ...block,
            children: block.children.map((child) => (
              child.type === "text"
                ? {
                    ...child,
                    fontFamily: child.fontFamily ?? TEX_BODY_FONT_FAMILY,
                    fontSize: child.fontSize ?? AI_TEX_DEFAULT_SIZES.running,
                  }
                : child
            )),
          }
        : block
    )),
  });
  return {
    header: styleRegion(DEFAULT_PAGE_HEADER),
    footer: styleRegion(DEFAULT_PAGE_FOOTER),
  };
}

function applyDefaultsToInlineNodes(
  nodes: readonly InlineNode[] | undefined,
  fontSize: number,
  options: { applyFontFamily?: boolean } = {},
): InlineNode[] | undefined {
  if (!nodes) return undefined;
  const applyFontFamily = options.applyFontFamily !== false;
  return nodes.map((node) => {
    // Runs before settleContent may carry explicit `null` to clear a property;
    // only fill properties that are strictly `undefined`.
    const raw = node as unknown as Record<string, unknown>;
    if (node.type === "mathInline") {
      if (raw.fontSize === undefined) {
        return { ...node, fontSize };
      }
      return node;
    }
    if (node.type === "text") {
      const needsFamily = applyFontFamily && raw.fontFamily === undefined;
      const needsSize = raw.fontSize === undefined;
      if (!needsFamily && !needsSize) return node;
      return {
        ...node,
        ...(needsFamily ? { fontFamily: TEX_BODY_FONT_FAMILY } : {}),
        ...(needsSize ? { fontSize } : {}),
      };
    }
    return node;
  });
}

function headingDefaultSize(level: number): number {
  if (level <= 1) return AI_TEX_DEFAULT_SIZES.title;
  if (level === 2) return AI_TEX_DEFAULT_SIZES.section;
  return AI_TEX_DEFAULT_SIZES.subheading;
}

function applyDefaultsToList(list: ListNode, options: { applyFontFamily?: boolean } = {}): ListNode {
  return {
    ...list,
    items: list.items.map((item) => ({
      ...item,
      children: applyDefaultsToInlineNodes(item.children, AI_TEX_DEFAULT_SIZES.body, options) ?? item.children,
      ...(item.continuations
        ? {
            continuations: item.continuations.map((child) => applyAiTexDefaultsToBlock(child, options)),
          }
        : {}),
      ...(item.nested
        ? {
            nested: item.nested.map((child) => applyDefaultsToList(child, options)),
          }
        : {}),
    })),
  };
}

/**
 * Applies TeX Mincho default fontFamily and compact textbook fontSize to any
 * unspecified runs inside a newly constructed AI block. Explicit caller overrides
 * (including explicit `null` before `settleContent`) are always preserved.
 */
export function applyAiTexDefaultsToBlock<T extends SigmaBlock>(
  block: T,
  options: { applyFontFamily?: boolean } = {},
): T {
  switch (block.type) {
    case "paragraph":
      return {
        ...block,
        children: applyDefaultsToInlineNodes(block.children, AI_TEX_DEFAULT_SIZES.body, options) ?? block.children,
      };
    case "heading": {
      const size = headingDefaultSize(block.level);
      return {
        ...block,
        children: applyDefaultsToInlineNodes(block.children, size, options) ?? block.children,
      };
    }
    case "list":
      return applyDefaultsToList(block, options) as T;
    case "quote":
      return {
        ...block,
        blocks: block.blocks.map((child) => applyAiTexDefaultsToBlock(child, options)),
      };
    case "layoutSection":
      return {
        ...block,
        children: block.children.map((child) => applyAiTexDefaultsToBlock(child, options)),
      };
    case "boxBlock": {
      const frame = resolveBoxFrame(block);
      const styleOwnsFont = boxFrameAppliesFontFamily(block.styleId, frame);
      const titleAppliesFamily = options.applyFontFamily !== false && !(styleOwnsFont && frame.titleFontFamily);
      const bodyAppliesFamily = options.applyFontFamily !== false && !(styleOwnsFont && frame.bodyFontFamily);
      return {
        ...block,
        ...(block.title
          ? {
              title: applyDefaultsToInlineNodes(block.title, AI_TEX_DEFAULT_SIZES.body, {
                applyFontFamily: titleAppliesFamily,
              }),
            }
          : {}),
        ...(block.subtitle
          ? {
              subtitle: applyDefaultsToInlineNodes(block.subtitle, AI_TEX_DEFAULT_SIZES.body, {
                applyFontFamily: titleAppliesFamily,
              }),
            }
          : {}),
        blocks: block.blocks.map((child) =>
          applyAiTexDefaultsToBlock(child as BoxBlockChildBlock, {
            applyFontFamily: bodyAppliesFamily,
          })
        ),
      };
    }
    case "problem": {
      const applyFamily = options.applyFontFamily !== false && !block.fontFamily;
      const childOpts = { applyFontFamily: applyFamily };
      const problem: ProblemNode = {
        ...block,
        lead: block.lead.map((child) => applyAiTexDefaultsToBlock(child, childOpts)),
        prompt: block.prompt.map((child) => applyAiTexDefaultsToBlock(child, childOpts)),
        solution: block.solution.map((child) => applyAiTexDefaultsToBlock(child, childOpts)),
        hints: block.hints.map((child) => applyAiTexDefaultsToBlock(child, childOpts)),
      };
      if (shouldShowProblemNumber(problem)) {
        const numbering = problem.numbering ?? {};
        const needsNumFamily = applyFamily && numbering.fontFamily === undefined;
        const needsNumSize = numbering.fontSize === undefined;
        if (needsNumFamily || needsNumSize) {
          problem.numbering = {
            ...numbering,
            ...(needsNumFamily ? { fontFamily: TEX_BODY_FONT_FAMILY } : {}),
            ...(needsNumSize ? { fontSize: AI_TEX_DEFAULT_SIZES.body } : {}),
          };
        }
      }
      return problem as T;
    }
    default:
      return block;
  }
}

export interface AiTableTexDefaultOverrides {
  explicitFontFamily?: boolean;
  explicitFontSize?: boolean;
  explicitBorderColor?: boolean;
  explicitBorderWidth?: boolean;
}

/**
 * Applies TeX Mincho 10.5pt typography and crisp monochrome rules to a newly created
 * AI table when the caller left those style properties unspecified.
 */
export function applyAiTexDefaultsToTableSpec(
  table: SigmaTableSpec,
  overrides: AiTableTexDefaultOverrides = {},
): SigmaTableSpec {
  const defaultCellStyle = {
    ...table.defaultCellStyle,
    ...(!overrides.explicitFontFamily && table.defaultCellStyle?.fontFamily === undefined
      ? { fontFamily: TEX_BODY_FONT_FAMILY }
      : {}),
    ...(!overrides.explicitFontSize
      ? { fontSize: AI_TEX_DEFAULT_SIZES.table }
      : {}),
  };
  const grid = {
    ...table.grid,
    ...(!overrides.explicitBorderColor
      ? { borderColor: AI_TEX_TABLE_DEFAULT_BORDER_COLOR }
      : {}),
    ...(!overrides.explicitBorderWidth
      ? { borderWidth: AI_TEX_TABLE_DEFAULT_BORDER_WIDTH }
      : {}),
  };
  return {
    ...table,
    defaultCellStyle,
    grid,
  };
}
