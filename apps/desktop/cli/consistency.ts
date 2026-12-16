import { z } from "zod";
import type { SigmaDocument } from "@/features/document";
import {
  PROBLEM_AREA_ORDER,
  listItemContinuationInlineNodes,
  type ProblemNode,
  type SigmaBlock,
} from "@/features/document/model/blocks";
import {
  inlineNodesToPlainText,
  type InlineNode,
  type TextInlineNode,
} from "@/features/document/model/rich-text";
import { getTableCellMatrix } from "@/features/document/model/table-grid";
import type { OverlayTableShape } from "@/features/document/overlay-model";

const RULE = {
  terms: "terms",
  notation: "notation",
  headingFrames: "headingFrames",
  problemFramePadding: "problemFramePadding",
  mathTypeface: "mathTypeface",
  policyPlacement: "policyPlacement",
  whitespaceReferences: "whitespaceReferences",
  ironRuleLinks: "ironRuleLinks",
  solutionEndMarker: "solutionEndMarker",
} as const;

const defaultTerms = [
  { canonical: "したがって", variants: ["従って"] },
  { canonical: "すなわち", variants: ["即ち"] },
  { canonical: "ただし", variants: ["但し"] },
  { canonical: "かつ", variants: ["且つ"] },
  { canonical: "または", variants: ["又は"] },
  { canonical: "および", variants: ["及び"] },
];

const defaultNotation = [
  { canonical: "≦", variants: ["≤"] },
  { canonical: "≧", variants: ["≥"] },
];

const replacementRuleSchema = z.object({
  canonical: z.string().min(1),
  variants: z.array(z.string().min(1)).default([]),
});

const endMarkerSchema = z.union([
  z.string().min(1).transform((marker) => ({ enabled: true, marker })),
  z.object({
    enabled: z.boolean().default(true),
    marker: z.string().min(1).default("■"),
  }),
]).default({ enabled: true, marker: "■" });

const exceptionSchema = z.object({
  rule: z.string().min(1),
  problemId: z.string().min(1).optional(),
  blockId: z.string().min(1).optional(),
});

export const consistencyRules = z.object({
  terms: z.array(replacementRuleSchema).default(defaultTerms),
  notation: z.array(replacementRuleSchema).default(defaultNotation),
  headingFrames: z.object({
    enabled: z.boolean().default(true),
    allowInsideBox: z.boolean().default(false),
  }).default({ enabled: true, allowInsideBox: false }),
  problemFramePadding: z.object({
    enabled: z.boolean().default(true),
    minPx: z.number().nonnegative().default(2),
    maxPx: z.number().nonnegative().default(16),
    requireExplicit: z.boolean().default(false),
  }).default({ enabled: true, minPx: 2, maxPx: 16, requireExplicit: false }),
  mathTypeface: z.object({
    enabled: z.boolean().default(true),
    expectedFontFamily: z.string().nullable().default(null),
  }).default({ enabled: true, expectedFontFamily: null }),
  policyPlacement: z.object({
    enabled: z.boolean().default(true),
    label: z.string().min(1).default("方針"),
  }).default({ enabled: true, label: "方針" }),
  whitespaceReferences: z.boolean().default(true),
  ironRuleLinks: z.object({
    enabled: z.boolean().default(true),
    term: z.string().min(1).default("鉄則"),
  }).default({ enabled: true, term: "鉄則" }),
  endMarker: endMarkerSchema,
  exceptions: z.array(exceptionSchema).default([]),
});

type Rules = z.output<typeof consistencyRules>;

export interface ConsistencyIssue {
  rule: string;
  problemId?: string;
  blockId: string;
  expected: string;
  actual: string;
}

interface VisitContext {
  problemId?: string;
  insideBox: boolean;
}

interface TextSegment {
  node: TextInlineNode;
  start: number;
  end: number;
}

interface InlineProjection {
  text: string;
  segments: TextSegment[];
}

interface InlineGroup {
  blockId: string;
  nodes: readonly InlineNode[];
}

interface SolutionInlineGroup extends InlineGroup {
  /** An anchored table with no non-empty cell text still counts as solution content. */
  countsAsContent?: boolean;
}

interface SolutionGroup extends SolutionInlineGroup {
  text: string;
}

function projectInlineText(nodes: readonly InlineNode[]): InlineProjection {
  let text = "";
  const segments: TextSegment[] = [];
  for (const node of nodes) {
    if (node.type === "text") {
      const start = text.length;
      text += node.text;
      segments.push({ node, start, end: text.length });
    } else {
      // Separate runs so a prose term cannot be matched across a math expression.
      text += "\uFFFC";
    }
  }
  return { text, segments };
}

function* tableContentGroups(shape: OverlayTableShape): Generator<SolutionInlineGroup> {
  const cellGroups: SolutionInlineGroup[] = [];
  let hasText = false;
  for (const row of getTableCellMatrix(shape.props.table).origins) {
    for (const placement of row) {
      const cell = placement.cell;
      if (!cell) continue;
      for (const content of cell.content) {
        const nodes = content.type === "paragraph" ? content.children : content.label;
        if (!nodes) continue;
        cellGroups.push({ blockId: content.id, nodes });
        if (!hasText && inlineNodesToPlainText(nodes).trim().length > 0) hasText = true;
      }
    }
  }
  yield* cellGroups;
  if (!hasText) {
    yield { blockId: shape.id, nodes: [], countsAsContent: true };
  }
}

function* anchoredTableGroups(
  tablesByBlockId: ReadonlyMap<string, readonly OverlayTableShape[]> | undefined,
  blockId: string,
): Generator<SolutionInlineGroup> {
  for (const table of tablesByBlockId?.get(blockId) ?? []) {
    yield* tableContentGroups(table);
  }
}

function* solutionInlineGroups(
  blocks: readonly SigmaBlock[],
  tablesByBlockId?: ReadonlyMap<string, readonly OverlayTableShape[]>,
): Generator<SolutionInlineGroup> {
  for (const block of blocks) {
    switch (block.type) {
      case "heading":
      case "paragraph":
      case "codeBlock":
        yield { blockId: block.id, nodes: block.children };
        break;
      case "list":
        for (const item of block.items) {
          yield { blockId: item.id, nodes: item.children };
          for (const continuation of item.continuations ?? []) {
            yield { blockId: continuation.id, nodes: listItemContinuationInlineNodes(continuation) };
            yield* anchoredTableGroups(tablesByBlockId, continuation.id);
          }
          yield* anchoredTableGroups(tablesByBlockId, item.id);
          for (const nested of item.nested ?? []) {
            yield* solutionInlineGroups([nested], tablesByBlockId);
          }
        }
        break;
      case "quote":
        yield* solutionInlineGroups(block.blocks, tablesByBlockId);
        break;
      case "boxBlock":
        if (block.title) yield { blockId: block.id, nodes: block.title };
        if (block.subtitle) yield { blockId: block.id, nodes: block.subtitle };
        yield* solutionInlineGroups(block.blocks, tablesByBlockId);
        break;
      case "layoutSection":
        yield* solutionInlineGroups(block.children, tablesByBlockId);
        break;
      case "problem":
        for (const area of PROBLEM_AREA_ORDER) {
          yield* solutionInlineGroups(block[area], tablesByBlockId);
        }
        break;
      case "section":
      case "divider":
        break;
    }
    yield* anchoredTableGroups(tablesByBlockId, block.id);
  }
}

function* solutionContentGroups(
  problem: ProblemNode,
  tablesByBlockId: ReadonlyMap<string, readonly OverlayTableShape[]>,
): Generator<SolutionInlineGroup> {
  yield* solutionInlineGroups(problem.solution, tablesByBlockId);
  if (problem.solution.length === 0) {
    yield* anchoredTableGroups(tablesByBlockId, problem.id);
    // An overlay placed in an empty answer area can still be anchored to the editor's derived placeholder.
    yield* anchoredTableGroups(tablesByBlockId, `${problem.id}_solution_empty`);
  }
}

function isPolicyLabel(text: string, label: string): boolean {
  let rest = text.trimStart();
  if (rest.startsWith("【")) rest = rest.slice(1).trimStart();
  if (!rest.startsWith(label)) return false;
  const after = rest.slice(label.length);
  return after.length === 0
    || after.startsWith("】")
    || after.startsWith(":")
    || after.startsWith("：")
    || /^\s/u.test(after);
}

function isExcepted(
  exceptions: Rules["exceptions"],
  rule: string,
  problemId: string | undefined,
  blockId: string,
): boolean {
  return exceptions.some((exception) => {
    if (exception.rule !== rule && exception.rule !== "*") return false;
    if (exception.problemId !== undefined && exception.problemId !== problemId) return false;
    if (exception.blockId !== undefined && exception.blockId !== blockId) return false;
    return true;
  });
}

export function inspectConsistency(
  document: SigmaDocument,
  rules: z.output<typeof consistencyRules>,
): ConsistencyIssue[] {
  const issues: ConsistencyIssue[] = [];

  const report = (
    rule: string,
    blockId: string,
    expected: string,
    actual: string,
    problemId?: string,
  ) => {
    if (isExcepted(rules.exceptions, rule, problemId, blockId)) return;
    issues.push(problemId === undefined
      ? { rule, blockId, expected, actual }
      : { rule, problemId, blockId, expected, actual });
  };

  const anchoredTablesByBlockId = new Map<string, OverlayTableShape[]>();
  for (const shape of document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []) {
    if (shape.type !== "tableShape" || shape.hidden === true || shape.anchor?.type !== "block") continue;
    const tables = anchoredTablesByBlockId.get(shape.anchor.blockId);
    if (tables) tables.push(shape);
    else anchoredTablesByBlockId.set(shape.anchor.blockId, [shape]);
  }

  const checkInlineGroup = (nodes: readonly InlineNode[], blockId: string, context: VisitContext) => {
    if (rules.whitespaceReferences) {
      for (const node of nodes) {
        if (node.type !== "text" || !node.reference) continue;
        if (node.text.trim().length === 0) {
          report(RULE.whitespaceReferences, blockId, "参照に空白以外の文字", JSON.stringify(node.text), context.problemId);
        }
        if (node.reference.id.trim().length === 0) {
          report(RULE.whitespaceReferences, blockId, "参照先IDに空白以外の文字", JSON.stringify(node.reference.id), context.problemId);
        }
      }
    }

    const projection = projectInlineText(nodes);

    for (const [ruleName, replacements] of [[RULE.terms, rules.terms], [RULE.notation, rules.notation]] as const) {
      for (const replacement of replacements) {
        for (const variant of replacement.variants) {
          if (variant === replacement.canonical) continue;
          let from = 0;
          while (true) {
            const index = projection.text.indexOf(variant, from);
            if (index < 0) break;
            report(ruleName, blockId, replacement.canonical, variant, context.problemId);
            from = index + variant.length;
          }
        }
      }
    }

    if (rules.ironRuleLinks.enabled) {
      const term = rules.ironRuleLinks.term;
      let from = 0;
      while (true) {
        const start = projection.text.indexOf(term, from);
        if (start < 0) break;
        const end = start + term.length;
        const linked = projection.segments.some((segment) =>
          segment.start < end
          && segment.end > start
          && segment.node.reference !== undefined
          && segment.node.reference.id.trim().length > 0,
        );
        if (!linked) {
          report(RULE.ironRuleLinks, blockId, `${term} への参照リンク`, "参照なし", context.problemId);
        }
        from = end;
      }
    }

    if (rules.mathTypeface.enabled) {
      const expectedFont = rules.mathTypeface.expectedFontFamily?.trim() || null;
      for (const node of nodes) {
        if (node.type !== "mathInline") continue;
        const actualFont = node.fontFamily?.trim() ?? "";
        const applies = expectedFont === null ? actualFont.length > 0 : actualFont !== expectedFont;
        if (applies) {
          report(
            RULE.mathTypeface,
            blockId,
            expectedFont ?? "既定の数式書体（fontFamily 未指定）",
            actualFont.length === 0 ? "未指定" : actualFont,
            context.problemId,
          );
        }
      }
    }
  };

  const checkProblemFramePadding = (problem: ProblemNode) => {
    const config = rules.problemFramePadding;
    const frame = problem.frame;
    if (!config.enabled || frame?.enabled !== true) return;

    const candidates: Array<{
      source: string;
      values: Array<{ label: string; value: number }>;
    }> = [];
    if (frame.styleId === "custom" && frame.custom) {
      candidates.push({
        source: "custom",
        values: [{ label: "paddingPx", value: frame.custom.paddingPx }],
      });
    }
    for (const area of PROBLEM_AREA_ORDER) {
      const padding = problem.areaLayout?.[area]?.paddingPx;
      if (padding) {
        candidates.push({
          source: area,
          values: [
            { label: "top", value: padding.top },
            { label: "right", value: padding.right },
            { label: "bottom", value: padding.bottom },
            { label: "left", value: padding.left },
          ],
        });
      }
    }

    if (candidates.length === 0) {
      if (config.requireExplicit) {
        report(
          RULE.problemFramePadding,
          problem.id,
          `${config.minPx}〜${config.maxPx}px の余白指定`,
          "未指定",
          problem.id,
        );
      }
      return;
    }

    for (const candidate of candidates) {
      for (const side of candidate.values) {
        const value = side.value;
        if (!Number.isFinite(value) || value < config.minPx || value > config.maxPx) {
          report(
            RULE.problemFramePadding,
            problem.id,
            `${config.minPx}〜${config.maxPx}px`,
            `${candidate.source}.${side.label}=${String(value)}px`,
            problem.id,
          );
        }
      }
    }
  };

  const checkPolicyPlacement = (problem: ProblemNode) => {
    const config = rules.policyPlacement;
    if (!config.enabled) return;

    const groups: SolutionGroup[] = [...solutionInlineGroups(problem.solution)]
      .map((group) => ({ ...group, text: inlineNodesToPlainText(group.nodes) }));
    const contentGroups = groups.filter((group) => group.text.trim().length > 0);
    const firstContent = contentGroups[0];
    if (!firstContent) return;

    const policyGroups = contentGroups.filter((group) => isPolicyLabel(group.text, config.label));
    const firstPolicy = policyGroups[0];
    if (!firstPolicy) return;

    if (firstPolicy !== firstContent) {
      report(
        RULE.policyPlacement,
        firstPolicy.blockId,
        `解答の先頭の「${config.label}」`,
        `「${config.label}」が解答の先頭以外`,
        problem.id,
      );
    }
    if (policyGroups.length > 1) {
      for (const group of policyGroups.slice(1)) {
        report(
          RULE.policyPlacement,
          group.blockId,
          `「${config.label}」は1か所`,
          `「${config.label}」が${policyGroups.length}か所`,
          problem.id,
        );
      }
    }
  };

  const checkSolutionEndMarker = (problem: ProblemNode) => {
    if (!rules.endMarker.enabled) return;
    const marker = rules.endMarker.marker;
    if (marker.length === 0) return;

    const groups: SolutionGroup[] = [...solutionContentGroups(problem, anchoredTablesByBlockId)]
      .map((group) => ({ ...group, text: inlineNodesToPlainText(group.nodes) }));
    let lastContentIndex = -1;
    for (let index = groups.length - 1; index >= 0; index -= 1) {
      const group = groups[index];
      if (group && (group.text.trim().length > 0 || group.countsAsContent === true)) {
        lastContentIndex = index;
        break;
      }
    }
    if (lastContentIndex < 0) return;

    const occurrences: Array<{ groupIndex: number; blockId: string }> = [];
    groups.forEach((group, groupIndex) => {
      let from = 0;
      while (true) {
        const start = group.text.indexOf(marker, from);
        if (start < 0) break;
        occurrences.push({ groupIndex, blockId: group.blockId });
        from = start + marker.length;
      }
    });

    const expected = `解答の末尾に「${marker}」を1つ`;
    if (occurrences.length === 0) {
      report(RULE.solutionEndMarker, groups[lastContentIndex]?.blockId ?? problem.id, expected, "0個", problem.id);
      return;
    }
    if (occurrences.length !== 1) {
      report(RULE.solutionEndMarker, problem.id, expected, `${occurrences.length}個`, problem.id);
      return;
    }

    const occurrence = occurrences[0];
    const lastGroup = groups[lastContentIndex];
    if (!occurrence || !lastGroup) return;
    const atEnd = occurrence.groupIndex === lastContentIndex
      && lastGroup.text.replace(/\s+$/u, "").endsWith(marker);
    if (!atEnd) {
      report(RULE.solutionEndMarker, occurrence.blockId, expected, "末尾以外", problem.id);
    }
  };

  function checkProblem(problem: ProblemNode) {
    checkProblemFramePadding(problem);
    checkPolicyPlacement(problem);
    checkSolutionEndMarker(problem);
  }

  function visitBlock(block: SigmaBlock, context: VisitContext) {
    switch (block.type) {
      case "heading":
        if (context.insideBox && rules.headingFrames.enabled && !rules.headingFrames.allowInsideBox) {
          report(
            RULE.headingFrames,
            block.id,
            "囲み枠の外の見出し",
            "囲み枠内の見出し",
            context.problemId,
          );
        }
        checkInlineGroup(block.children, block.id, context);
        break;
      case "paragraph":
      case "codeBlock":
        checkInlineGroup(block.children, block.id, context);
        break;
      case "list":
        for (const item of block.items) {
          checkInlineGroup(item.children, item.id, context);
          for (const continuation of item.continuations ?? []) {
            checkInlineGroup(listItemContinuationInlineNodes(continuation), continuation.id, context);
          }
          for (const nested of item.nested ?? []) {
            visitBlock(nested, context);
          }
        }
        break;
      case "quote":
        for (const child of block.blocks) visitBlock(child, context);
        break;
      case "boxBlock": {
        const boxContext: VisitContext = { ...context, insideBox: true };
        if (block.title) checkInlineGroup(block.title, block.id, boxContext);
        if (block.subtitle) checkInlineGroup(block.subtitle, block.id, boxContext);
        for (const child of block.blocks) visitBlock(child, boxContext);
        break;
      }
      case "layoutSection":
        for (const child of block.children) visitBlock(child, context);
        break;
      case "problem": {
        checkProblem(block);
        const problemContext: VisitContext = { ...context, problemId: block.id };
        for (const area of PROBLEM_AREA_ORDER) {
          for (const child of block[area]) visitBlock(child, problemContext);
        }
        break;
      }
      case "section":
      case "divider":
        break;
    }
  }

  const rootContext: VisitContext = { insideBox: false };
  for (const block of document.content) visitBlock(block, rootContext);
  return issues;
}
