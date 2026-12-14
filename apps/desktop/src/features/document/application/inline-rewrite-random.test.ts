import { expect, it } from "vitest";
import { cutInTwo, findLosses, makeRandomRewrite, type RandomRewrite, type RewriteWriter } from "../../../../tests/helpers/random-rewrites";
import type { InlineNode } from "../model";
import { listDroppedByRewrite } from "./formatted-text";
import { inlineNodesReferenceLength, rewriteInlineNodeRange } from "./inline-format-operation";
import type { WrittenInlineNode } from "./inline-presentation";

const SEEDS = Array.from({ length: 1500 }, (_, seed) => seed);

const nodesOf = ({ written }: RandomRewrite, writer: RewriteWriter) => written.map(({ atom, stated }) => ({
  ...(atom.tex === undefined ? { type: "text", text: atom.text } : { type: "mathInline", id: "m_written", tex: atom.tex, display: "inline" }),
  ...(writer === "runs" ? stated : {}),
}) as WrittenInlineNode);

// A word that stayed has its references and its formatting, and what was formatted has something in its place, or the
// rewrite stops and says which text it cannot decide on or would drop. What changes evenly formatted text only, text
// beside it, or a letter of a word is not stopped.
it.each(["text", "runs"] as const)("writes %s over a formatted paragraph without losing anything silently", (writer) => {
  const problems = SEEDS.map(makeRandomRewrite).flatMap((rewrite) => {
    const { before, seed, hasToPass, statesNothing } = rewrite;
    const { children, undecided, dropped } = rewriteInlineNodeRange(before, 0, inlineNodesReferenceLength(before), nodesOf(rewrite, writer));
    if (undecided.length + dropped.length === 0) return findLosses(rewrite, children, writer).map((loss) => `${seed}: ${loss}`);
    return hasToPass.text && (writer === "text" || statesNothing) ? [`${seed}: stopped for ${JSON.stringify([undecided, dropped])}`] : [];
  });
  expect(problems).toEqual([]);
});

// Also when as much text leads to the same material as before, and is formatted alike, but elsewhere.
it.each(["restated", "replaced"] as const)("finds what a paragraph %s in place of a formatted one has lost", (writer) => {
  const problems = SEEDS.map(makeRandomRewrite).flatMap((rewrite) => [
    { name: "plain", children: nodesOf(rewrite, writer) as InlineNode[], passes: rewrite.hasToPass.plain },
    { name: "whole", children: rewrite.whole, passes: rewrite.hasToPass.whole },
    { name: "added", children: rewrite.added, passes: rewrite.hasToPass.whole },
    { name: "relocated", children: rewrite.relocated, passes: false },
  ].flatMap(({ name, children, passes }) => {
    if (!children) return [];
    const dropped = listDroppedByRewrite({ id: "p", children: rewrite.before }, { id: writer === "restated" ? "p" : "p_new", children });
    if (dropped.length === 0) return findLosses(rewrite, children, writer).map((loss) => `${rewrite.seed} ${name}: ${loss}`);
    return passes ? [`${rewrite.seed} ${name}: stopped for ${JSON.stringify(dropped)}`] : [];
  }));
  expect(problems).toEqual([]);
});

// A paragraph that is cut in two goes on in a new one, before or behind it, and one that two became has the text of both.
it("finds what went when a formatted paragraph was cut in two, or two became one", () => {
  const paragraphs = (parts: readonly InlineNode[][], ids: readonly string[]) => parts.map((children, index) => ({ type: "paragraph", id: ids[index], children }));
  const problems = SEEDS.map(makeRandomRewrite).flatMap((rewrite) => [
    { name: "whole", children: rewrite.whole, passes: rewrite.hasToPass.whole },
    { name: "added", children: rewrite.added, passes: rewrite.hasToPass.whole },
    { name: "relocated", children: rewrite.relocated, passes: false },
  ].flatMap(({ name, children, passes }) => {
    if (!children) return [];
    const { before, cuts, seed } = rewrite;
    const asBefore = [{ type: "paragraph", id: "p", children: before }];
    const cut = cutInTwo(children, cuts.after);
    return [
      { how: "goes on behind", old: asBefore, next: paragraphs(cut, ["p", "p_new"]) },
      { how: "begins before", old: asBefore, next: paragraphs(cut, ["p_new", "p"]) },
      ...(cuts.before === undefined ? [] : ["p", "q"].map((id) => (
        { how: `is in ${id}`, old: paragraphs(cutInTwo(before, cuts.before!), ["p", "q"]), next: paragraphs([children], [id]) }
      ))),
    ].flatMap(({ how, old, next }) => {
      const dropped = listDroppedByRewrite(old, next);
      if (dropped.length === 0) return findLosses(rewrite, children, "replaced").map((loss) => `${seed} ${name} ${how}: ${loss}`);
      return passes ? [`${seed} ${name} ${how}: stopped for ${JSON.stringify(dropped)}`] : [];
    });
  }));
  expect(problems).toEqual([]);
});

it("asks often enough for what must pass and for what must stop", () => {
  const rewrites = SEEDS.map(makeRandomRewrite);
  const count = (matches: (rewrite: RandomRewrite) => unknown) => rewrites.filter(matches).length;
  const isFormatted = ({ hasToPass }: RandomRewrite) => !hasToPass.plain;
  expect(count((rewrite) => isFormatted(rewrite) && rewrite.hasToPass.text)).toBeGreaterThan(150);
  expect(count((rewrite) => isFormatted(rewrite) && rewrite.hasToPass.whole)).toBeGreaterThan(40);
  expect(count((rewrite) => findLosses(rewrite, rewrite.relocated ?? rewrite.whole, "restated").length > 0)).toBeGreaterThan(400);
  expect(count((rewrite) => findLosses(rewrite, rewrite.whole, "restated").length > 0)).toBeGreaterThan(80);
});
