import { expect, it } from "vitest";
import { asWritten, findWrongText, judgeRewrite, makeRandomRewrite, nodesOf, type Verdict } from "../../../../tests/helpers/random-rewrites";
import type { InlineNode } from "../model";
import { inlineNodesReferenceLength } from "./inline-format-operation";
import type { WrittenInlineNode } from "./inline-presentation";
import { listLostText, rewriteContent, rewriteInlineNodeRange, type LostText } from "./inline-rewrite";

const REWRITES = Array.from({ length: 3000 }, (_, seed) => makeRandomRewrite(seed));
const textOf = (letters: readonly { key: string }[]) => letters.map(({ key }) => key).join("");

/** What is wrong with what was found to be lost. */
function findWrongLoss({ stops, told, relinked }: Verdict, lost: readonly LostText[]): string[] {
  const references = lost.flatMap(({ text, reference }) => reference ? [text] : []);
  const changed = JSON.stringify(lost.flatMap((each) => each.relinked ?? []));
  const formats: Record<string, string> = {};
  for (const part of lost) for (const name of part.formats ?? []) formats[name] = `${formats[name] ?? ""}${part.text}`;
  return [
    ...(references.join("|") === stops.join("|") ? [] : [`stops for ${JSON.stringify(references)}, not ${JSON.stringify(stops)}`]),
    ...(stops.length > 0 || changed === JSON.stringify(relinked) ? [] : [`says ${changed} is on other text, not ${JSON.stringify(relinked)}`]),
    ...(stops.length > 0 || JSON.stringify(Object.entries(formats).sort()) === JSON.stringify(Object.entries(told).sort()) ? [] : [`tells ${JSON.stringify(formats)}, not ${JSON.stringify(told)}`]),
  ];
}

it("writes over a paragraph, or a part of it, by the rule", () => {
  expect(REWRITES.flatMap(({ seed, before, plain, whole, mixed, range }) => {
    const letters = before.flat();
    const children = nodesOf(letters, "m");
    return [plain, whole, mixed].map((written) => ({ from: 0, to: letters.length, written: written.flat() })).concat(range).flatMap(({ from, to, written }, index) => {
      const [start, end] = [from, to].map((at) => textOf(letters.slice(0, at)).length) as [number, number];
      const rewrite = rewriteInlineNodeRange(children, start, end, nodesOf(asWritten(written), "w") as WrittenInlineNode[]);
      const verdict = judgeRewrite([letters], [written], { from, to });
      const text = [[...letters.slice(0, from), ...written, ...letters.slice(to)]];
      return [...findWrongText(verdict, text, [rewrite.children]), ...findWrongLoss(verdict, rewrite.lost)].map((problem) => `${seed} ${index}: ${problem}`);
    });
  })).toEqual([]);
});

it("writes over several paragraphs by the rule, however they are divided", () => {
  expect(REWRITES.flatMap(({ seed, before, plain, whole, mixed }) => [plain, whole, mixed].flatMap((written, index) => {
    const paragraphs = (fields: InlineNode[][]) => fields.map((children, at) => ({ type: "paragraph", id: `p${at}`, children }));
    const { content, lost } = rewriteContent(paragraphs(before.map((letters) => nodesOf(letters, "m"))), paragraphs(written.map((letters) => nodesOf(asWritten(letters), "w"))));
    const verdict = judgeRewrite(before, written);
    return [...findWrongText(verdict, written, content.map(({ children }) => children)), ...findWrongLoss(verdict, lost)].map((problem) => `${seed} ${index}: ${problem}`);
  }))).toEqual([]);
});

it("tells of all that a deleted text had", () => {
  for (const { before } of REWRITES.slice(0, 300)) {
    const verdict = judgeRewrite([...before, []], []);
    expect(findWrongLoss(verdict, listLostText(before.map((letters) => ({ children: nodesOf(letters, "m") }))))).toEqual([]);
  }
});

it("asks often enough for what stops and for what does not", () => {
  const verdicts = REWRITES.map(({ before, plain, whole, mixed }) => ({ plain: judgeRewrite(before, plain), whole: judgeRewrite(before, whole), mixed: judgeRewrite(before, mixed) }));
  const count = (matches: (verdict: typeof verdicts[number]) => unknown) => verdicts.filter(matches).length;
  expect(count(({ plain }) => plain.stops.length > 0)).toBeGreaterThan(300);
  expect(count(({ plain, whole }) => plain.stops.length > 0 && whole.stops.length === 0)).toBeGreaterThan(100);
  expect(count(({ whole, mixed }) => whole.relinked.length + mixed.relinked.length > 0)).toBeGreaterThan(50);
  expect(count(({ plain }) => Object.keys(plain.told).length > 0)).toBeGreaterThan(300);
  expect(count(({ plain }) => plain.stops.length === 0 && plain.formats.some((format) => format.reference))).toBeGreaterThan(100);
  expect(REWRITES.filter(({ before }) => inlineNodesReferenceLength(before.flatMap((letters) => nodesOf(letters, "m"))) > 30).length).toBeGreaterThan(300);
});
