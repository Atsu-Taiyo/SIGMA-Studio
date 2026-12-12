import { expect, it } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import { withFallbacks } from "./print-fonts";

const glyph = { family: "serif", character: "方", weight: "900", page: 1, id: "title" };

function sample(fontFamily: string) {
  const doc = createBlankDocument();
  doc.content = [{ id: "title", type: "paragraph", children: [{ type: "text", text: "方針", fontFamily }] }];
  return doc;
}

it("retries only missing families, preserving the requested order and the source", () => {
  const doc = sample("serif");
  const before = JSON.stringify(doc);
  expect(withFallbacks(doc, [])).toBeUndefined();
  expect(withFallbacks(doc, [{ ...glyph, family: "sans-serif" }])).toBeUndefined();
  const retry = withFallbacks(doc, [glyph, { ...glyph, character: "針" }])!;
  const family = JSON.parse(retry.bytes.toString()).content[0].children[0].fontFamily;
  expect(family).toBe('serif, "Noto Serif JP"');
  expect(JSON.stringify(doc)).toBe(before);
  expect(retry.preloads).toEqual([{ font: '900 16px "Noto Serif JP"', text: "方針" }]);
  expect(retry.warnings([])).toEqual([{ code: "FONT_FALLBACK", font: "serif", fallback: "Noto Serif JP", page: 1, id: "title" }]);
  expect(retry.warnings([{ ...glyph, family }, { ...glyph, family, character: "針" }])).toEqual([
    { code: "missingGlyph", id: "title", page: 1, character: "方", codePoint: "U+65B9" },
    { code: "missingGlyph", id: "title", page: 1, character: "針", codePoint: "U+91DD" },
  ]);
});

it("keeps the primary face even if appending the bundled face would exceed the CSS limit", () => {
  const family = 'Arial, "' + "F".repeat(175) + '", sans-serif';
  const retry = withFallbacks(sample(family), [{ ...glyph, family }])!;
  const stack = JSON.parse(retry.bytes.toString()).content[0].children[0].fontFamily;
  expect(stack).toMatch(/^Arial,.*"M PLUS 1p"$/);
  expect(stack.length).toBeLessThanOrEqual(200);
});
