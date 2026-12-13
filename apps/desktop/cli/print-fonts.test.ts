import { expect, it, vi } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import type { PrintAssets } from "./print-assets";
import { fillMissing, withAbsentGlyph } from "./print-fonts";

const sheet = "_next/static/chunks/fonts.css";
const face = (family: string, weight: number, file: string, range = "") =>
  `@font-face{font-family:${family};font-style:normal;font-weight:${weight};src:url(../media/${file}.woff2)format("woff2")${range && `;unicode-range:${range}`}}`;
const css = [
  face('"M PLUS 1p"', 400, "kanji", "U+65B9-65BF,U+91DD"), face('"M PLUS 1p"', 700, "kanji-bold", "U+65B9-65BF,U+91DD"),
  face('"M PLUS 1p"', 400, "latin", "U+??,U+131"), face('"Noto Serif JP"', 400, "serif"), face('"Noto Sans Symbols"', 400, "symbols"),
  "p{color:red}",
].join("");
const assets: PrintAssets = new Map([
  [sheet, { type: "text/css", bytes: Buffer.from(css) }], ["print.html", { type: "text/html", bytes: Buffer.from("") }],
]);

const glyph = (character: string, family = "serif") => ({ family, character, page: 1, id: "title" });

function sample(...families: string[]) {
  const doc = createBlankDocument();
  doc.content = families.map((fontFamily, index) => ({ id: `p${index}`, type: "paragraph", children: [{ type: "text", text: "方針", fontFamily }] }));
  return doc;
}
/** What the page that draws the copies answers: the characters M PLUS 1p, Noto Serif JP, Noto Sans Symbols and STIX Two Math have. */
const draw = (...has: string[]) => vi.fn(async () => [0, 1, 2, 3].map(index => has[index] ?? ""));
const familiesOf = (bytes: Buffer) => (JSON.parse(bytes.toString()).content as { children: { fontFamily: string }[] }[]).map(block => block.children[0].fontFamily);
const added = (filled: PrintAssets) => filled.get(sheet)!.bytes.toString().slice(css.length).trim().split("\n");

it("puts copies of the bundled faces, holding only the missing characters, ahead of the document's list", async () => {
  const doc = sample("serif", "Arial, sans-serif", "Georgia");
  const before = JSON.stringify(doc);
  const missing = [glyph("方"), glyph("①"), glyph(""), glyph("針", "Arial, sans-serif")];
  const fill = (await fillMissing(doc, missing, assets, draw("方針", "方針", "①")))!;

  expect(familiesOf(fill.bytes)).toEqual(["_f00,_f01,serif", "_f10,Arial,sans-serif", "Georgia"]);
  expect(added(fill.assets)).toEqual([
    expect.stringMatching(/kanji\.woff2.*;font-family:_f10;unicode-range:U\+91DD\}$/u),
    expect.stringMatching(/kanji-bold\.woff2.*;font-family:_f10;unicode-range:U\+91DD\}$/u),
    expect.stringMatching(/serif\.woff2.*;font-family:_f00;unicode-range:U\+65B9\}$/u),
    expect.stringMatching(/symbols\.woff2.*;font-family:_f01;unicode-range:U\+2460\}$/u),
  ]);
  expect(JSON.stringify(doc)).toBe(before);
  expect(assets.get(sheet)!.bytes.toString()).toBe(css);

  expect(fill.warnings([glyph("", "_f00, _f01, serif")])).toEqual([
    { code: "missingGlyph", id: "title", page: 1, character: "", codePoint: "U+F0B7" },
    { code: "FONT_FALLBACK", font: "serif", fallback: "Noto Serif JP", page: 1, id: "title" },
    { code: "FONT_FALLBACK", font: "serif", fallback: "Noto Sans Symbols", page: 1, id: "title" },
    { code: "FONT_FALLBACK", font: "Arial", fallback: "M PLUS 1p", page: 1, id: "title" },
  ]);
  // Still missing on the second surface: reported as missing, not as drawn with a fallback.
  expect(fill.warnings([glyph("方", "_f00, _f01, serif")]).map(({ code }) => code)).toEqual(["missingGlyph", "FONT_FALLBACK", "FONT_FALLBACK"]);
});

it("keeps the first surface when no bundled face has the missing characters, or the document names no such family", async () => {
  expect(await fillMissing(sample("serif"), [glyph("")], assets, draw())).toBeUndefined();
  const unused = draw();
  expect(await fillMissing(sample("serif"), [glyph("方", "Menlo, monospace")], assets, unused)).toBeUndefined();
  expect(await fillMissing(sample('"M PLUS 1p", "Noto Sans Symbols", "STIX Two Math", sans-serif'), [glyph("方", '"M PLUS 1p", "Noto Sans Symbols", "STIX Two Math", sans-serif')], assets, unused)).toBeUndefined();
  expect(unused).not.toHaveBeenCalled();
});

it("moves every character of the faces Chromium skipped, and reports only the missing ones", async () => {
  const family = 'Arial, sans-serif, "M PLUS 1p"';
  const fill = (await fillMissing(sample(family), [glyph("方", family), { ...glyph("針", family), drawn: true }], assets, draw("方針")))!;
  expect(added(fill.assets)[0]).toMatch(/unicode-range:U\+65B9,U\+91DD\}$/u);
  expect(fill.warnings([])).toEqual([{ code: "FONT_FALLBACK", font: "Arial", fallback: "M PLUS 1p", page: 1, id: "title" }]);
  expect(fill.warnings([{ ...glyph("針", familiesOf(fill.bytes)[0]), drawn: true }])).toHaveLength(1);
});

it("does not lay out again for a character that is not missing itself", async () => {
  const square = { ...glyph("□"), drawn: true as const };
  const unused = draw("□");
  expect(await fillMissing(sample("serif"), [square], assets, unused)).toBeUndefined();
  expect(unused).not.toHaveBeenCalled();
  expect(await fillMissing(sample("serif"), [square, glyph("\uF0B7")], assets, draw("□"))).toBeUndefined();
});

it("keeps the copy and the primary face even if the list would exceed the CSS limit", async () => {
  const family = 'Arial, "' + "F".repeat(178) + '", sans-serif';
  const [stack] = familiesOf((await fillMissing(sample(family), [glyph("方", family)], assets, draw("方")))!.bytes);
  expect(stack).toMatch(/^_f00,Arial,"F+"$/u);
  expect(stack.length).toBeLessThanOrEqual(200);
});

it("lets M PLUS 1p's Latin slice answer for the character that shows a missing glyph", () => {
  const absent = withAbsentGlyph(assets).get(sheet)!.bytes.toString();
  expect(absent).toBe(css.replace("U+??,U+131", "U+FFFF,U+??,U+131"));
  expect(withAbsentGlyph(new Map([[sheet, { type: "text/css", bytes: Buffer.from("a{unicode-range: U+0000-00FF,U+0131}") }]])).get(sheet)!.bytes.toString())
    .toBe("a{unicode-range: U+FFFF,U+0000-00FF,U+0131}");
});
