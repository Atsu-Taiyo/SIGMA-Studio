import { expect, it } from "vitest";
import { findLosses, makeRandomRewrite, type RandomRewrite, type RewriteWriter } from "../../../../tests/helpers/random-rewrites";
import type { InlineNode } from "../model";
import { inlineNodesReferenceLength, listDroppedPresentation, rewriteInlineNodeRange, type WrittenInlineNode } from "./inline-format-operation";

const SEEDS = Array.from({ length: 1500 }, (_, seed) => seed);

const nodesOf = ({ written }: RandomRewrite, writer: RewriteWriter) => written.map(({ atom, stated }) => ({
  ...(atom.tex === undefined ? { type: "text", text: atom.text } : { type: "mathInline", id: "m_written", tex: atom.tex, display: "inline" }),
  ...(writer === "runs" ? stated : {}),
}) as WrittenInlineNode);

// A word that stayed has its references and its formatting, or the rewrite stops and says which text it cannot decide
// on or would take the reference off. What changes evenly formatted text only is not stopped.
it.each(["text", "runs"] as const)("writes %s over a formatted paragraph without losing anything silently", (writer) => {
  const problems = SEEDS.map(makeRandomRewrite).flatMap((rewrite) => {
    const { before, seed, hasToPass, statesNothing } = rewrite;
    const { children, undecided, lostReferences } = rewriteInlineNodeRange(before, 0, inlineNodesReferenceLength(before), nodesOf(rewrite, writer));
    if (undecided.length + lostReferences.length === 0) return findLosses(rewrite, children, writer).map((loss) => `${seed}: ${loss}`);
    return hasToPass.text && (writer === "text" || statesNothing) ? [`${seed}: stopped for ${JSON.stringify([undecided, lostReferences])}`] : [];
  });
  expect(problems).toEqual([]);
});

it.each(["restated", "replaced"] as const)("finds what a paragraph %s in place of a formatted one has lost", (writer) => {
  const problems = SEEDS.map(makeRandomRewrite).flatMap((rewrite) => [
    { children: nodesOf(rewrite, writer) as InlineNode[], passes: rewrite.hasToPass.plain },
    { children: rewrite.whole, passes: rewrite.hasToPass.whole },
  ].flatMap(({ children, passes }) => {
    const { references, formatting } = listDroppedPresentation([{ id: "p", children: rewrite.before }], [{ id: writer === "restated" ? "p" : "p_new", children }]);
    if (references.length + formatting.length === 0) return findLosses(rewrite, children, writer).map((loss) => `${rewrite.seed}: ${loss}`);
    return passes ? [`${rewrite.seed}: stopped for ${JSON.stringify([references, formatting])}`] : [];
  }));
  expect(problems).toEqual([]);
});
