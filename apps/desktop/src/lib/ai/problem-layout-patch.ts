import { z } from "zod";
import { PROBLEM_AREA_ORDER, type ProblemNode } from "@/features/document";

const inset = z.number().min(0).max(256);
const hasFields = (value: object) => Object.values(value).some(entry => entry !== undefined);
const area = z.object({
  minHeightMm: z.number().nonnegative().optional(),
  paddingPx: z.object({ top: inset, right: inset, bottom: inset, left: inset }).strict().optional(),
}).strict().refine(hasFields);

/** The same narrow, partial patch is accepted at the public tool and the draft boundary. */
export const ProblemLayoutPatchSchema = z.object({
  areaLayout: z.object({
    lead: area.optional(),
    prompt: area.optional(),
    solution: area.optional(),
    hints: area.optional(),
  }).strict().refine(hasFields).optional(),
  frame: z.object({
    enabled: z.boolean().optional(),
    styleId: z.enum(["fancybox", "doublebox", "cornerbox"]).optional(),
  }).strict().refine(hasFields).optional(),
  numbering: z.object({
    enabled: z.boolean().optional(),
    value: z.number().int().positive().nullable().optional(),
    format: z.enum(["decimal", "fullwidth"]).optional(),
  }).strict().refine(hasFields).optional(),
});

type Patch = z.infer<typeof ProblemLayoutPatchSchema>;

export function patchProblemLayout(problem: ProblemNode, { areaLayout, frame, numbering }: Patch): ProblemNode {
  const result = { ...problem };
  if (areaLayout) {
    result.areaLayout = { ...problem.areaLayout };
    for (const key of PROBLEM_AREA_ORDER) {
      if (areaLayout[key]) result.areaLayout[key] = { ...problem.areaLayout?.[key], ...areaLayout[key] };
    }
  }
  if (frame) result.frame = { ...problem.frame, ...frame };
  if (numbering) {
    const { value, ...style } = numbering;
    result.numbering = { ...problem.numbering, ...style };
    if (value === null) delete result.numbering.value;
    else if (value !== undefined) result.numbering.value = value;
  }
  return result;
}
