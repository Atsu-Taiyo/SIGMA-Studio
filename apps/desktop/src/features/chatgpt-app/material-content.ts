import { z } from "zod";
import type { ProblemAreaBlock, ProblemNode, SigmaBlock } from "@/features/document";
import { createId } from "@/lib/id";
import { parseMarkdownToTextFlowBlocks } from "@/lib/markdown-to-text-flow";
import { SigmaToolError } from "./server";

/**
 * What ChatGPT may write into a material: Markdown (headings, lists, bold, `$…$` / `$$…$$` TeX) and
 * problems. Each becomes ordinary SigmaDoc blocks with IDs the app makes, so the result is edited in
 * Sigma Studio like any other material.
 */

export const MAX_MARKDOWN_CHARACTERS = 50_000;
export const MAX_PROBLEMS = 50;

const markdown = (description: string) => z.string().max(MAX_MARKDOWN_CHARACTERS).describe(description);

export const ProblemInputSchema = z.object({
  prompt: markdown("The problem statement in Markdown. Write formulas in TeX between $…$ (inline) or $$…$$.").min(1),
  solution: markdown("The worked answer in Markdown with TeX. Shown only in the teacher's and answer-book printouts.").optional(),
  hints: markdown("Hints or comments in Markdown with TeX.").optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).optional().describe("Short labels such as the unit or difficulty."),
}).strict();
export type ProblemInput = z.infer<typeof ProblemInputSchema>;

export const ContentInputShape = {
  content: markdown("Body text in Markdown: # headings, - lists, **bold**, and formulas in TeX between $…$ or $$…$$.").optional(),
  problems: z.array(ProblemInputSchema).max(MAX_PROBLEMS).optional()
    .describe("Numbered problems added after the body text, each with an optional solution and hints."),
};

function markdownBlocks(text: string | undefined): SigmaBlock[] {
  if (!text?.trim()) return [];
  return (parseMarkdownToTextFlowBlocks(text, { requireMarkdownSyntax: false }) ?? []) as SigmaBlock[];
}

const PROBLEM_AREA_TYPES = new Set(["heading", "paragraph", "list", "quote", "codeBlock", "divider"]);

/** The Markdown parser makes only these kinds, all of which a problem area takes. */
function areaBlocks(text: string | undefined): ProblemAreaBlock[] {
  return markdownBlocks(text).filter((block): block is ProblemAreaBlock => PROBLEM_AREA_TYPES.has(block.type));
}

function problemBlock(input: ProblemInput): ProblemNode {
  const prompt = areaBlocks(input.prompt);
  if (!prompt.length) throw new SigmaToolError("INVALID_CONTENT", "problems[].prompt");
  return {
    type: "problem",
    id: createId("problem"),
    tags: input.tags ?? [],
    lead: [],
    prompt,
    solution: areaBlocks(input.solution),
    hints: areaBlocks(input.hints),
  };
}

/** The blocks for `content` then `problems`, in that order. */
export function contentBlocks(input: { content?: string; problems?: ProblemInput[] }): SigmaBlock[] {
  return [...markdownBlocks(input.content), ...(input.problems ?? []).map(problemBlock)];
}
