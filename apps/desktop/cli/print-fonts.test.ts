import { expect, it, vi } from "vitest";
import { isSafeCssFontFamily } from "@/features/document/css-safety";
import { createBlankDocument } from "@/lib/blank-document";
import type { PrintAssets } from "./print-assets";
import { fillMissing, withAbsentGlyph } from "./print-fonts";

const sheet = "_next/static/chunks/fonts.css";
const face = (family: string, weight: number, file: string, range = "") =>
  `@font-face{font-family:${family};font-style:normal;font-weight:${weight};src:url(../media/${file}.woff2)format("woff2")${range && `;unicode-range:${range}`}}`;
const css = [
  face('"M PLUS 1p"', 400, "kanji", "U+65B9-65BF,U+91DD"), face('"M PLUS 1p"', 700, "kanji-bold", "U+65B9-65BF,U+91DD"),
  face('"M PLUS 1p"', 400, "latin", "U+??,U+131"), face('"Noto Serif JP"', 400, "serif"), face('"Noto Sans Symbols"', 400, "symbols"),
  "p{color:red;font-family:var(--problem-font-family,inherit)}",
].join("");
const assets: PrintAssets = new Map([
  [sheet, { type: "text/css", bytes: Buffer.from(css) }], ["print.html", { type: "text/html", bytes: Buffer.from("") }],
]);

const glyph = (character: string, family = "serif", extra = {}) => ({ family, character, page: 1, id: "title", count: 1, ...extra });

function sample(...families: string[]) {
  const doc = createBlankDocument();
  doc.content = families.map((fontFamily, index) => ({ id: `p${index}`, type: "paragraph", children: [{ type: "text", text: "方針", fontFamily }] }));
  return doc;
}
/** What the page that draws the copies answers: the characters M PLUS 1p, Noto Serif JP, Noto Sans Symbols and STIX Two Math have, and those each list draws itself. */
const draw = (has: string[], own: string[] = []) => vi.fn(async (...args: [PrintAssets, string, string]) => ({
  held: [0, 1, 2, 3].map(index => [...has[index] ?? ""]), own: own.map(characters => [...characters]), args,
}));
const familiesOf = (bytes: Buffer) => (JSON.parse(bytes.toString()).content as { children: { fontFamily: string }[] }[]).map(block => block.children[0].fontFamily);
/** The copies' names without the part that differs from material to material. */
const short = (value: string) => value.replace(/_[0-9a-f]{12}(?=[fp]\d)/gu, "_");
const added = (filled: PrintAssets) => short(filled.get(sheet)!.bytes.toString().slice(css.length)).trim().split("\n");

it("puts copies of the bundled faces, holding only the missing characters, ahead of the document's list", async () => {
  const doc = sample("serif", "Arial, sans-serif", "Georgia");
  const before = JSON.stringify(doc);
  const missing = [glyph("方"), glyph("①"), glyph("\uF0B7"), glyph("針", "Arial, sans-serif")];
  const { fill, report } = await fillMissing(doc, missing, assets, draw(["方針", "方針", "①"]));

  const [serif] = familiesOf(fill!.bytes);
  expect(familiesOf(fill!.bytes).map(short)).toEqual(["_f0_0,_f0_1,serif", "_f1_0,Arial, sans-serif", "Georgia"]);
  expect(added(fill!.assets)).toEqual([
    expect.stringMatching(/kanji\.woff2.*;font-family:_f1_0;unicode-range:U\+91DD\}$/u),
    expect.stringMatching(/kanji-bold\.woff2.*;font-family:_f1_0;unicode-range:U\+91DD\}$/u),
    expect.stringMatching(/serif\.woff2.*;font-family:_f0_0;unicode-range:U\+65B9\}$/u),
    expect.stringMatching(/symbols\.woff2.*;font-family:_f0_1;unicode-range:U\+2460\}$/u),
  ]);
  expect(JSON.stringify(doc)).toBe(before);
  expect(assets.get(sheet)!.bytes.toString()).toBe(css);

  const fontFallbacks = [
    { font: "serif", fallback: "Noto Serif JP", page: 1, id: "title" },
    { font: "serif", fallback: "Noto Sans Symbols", page: 1, id: "title" },
    { font: "Arial", fallback: "M PLUS 1p", page: 1, id: "title" },
  ];
  expect(report([glyph("\uF0B7", serif)]))
    .toEqual({ missingGlyphs: [{ character: "\uF0B7", codePoint: "U+F0B7", page: 1, id: "title", count: 1 }], fontFallbacks });
  // Still missing on the second surface: reported as missing, not as drawn with a fallback.
  expect(report([glyph("方", serif)]))
    .toEqual({ missingGlyphs: [{ character: "方", codePoint: "U+65B9", page: 1, id: "title", count: 1 }], fontFallbacks: fontFallbacks.slice(1) });
});

it("never borrows a private-use glyph even when STIX Two Math has that code point", async () => {
  const characters = "\uE000\uF8FF\u{F0000}\u{10FFFD}";
  const missing = [...characters].map(character => glyph(character));
  const probe = draw(["", "", "", characters]);
  const { fill, report } = await fillMissing(sample("serif"), missing, assets, probe);
  expect(probe).not.toHaveBeenCalled();
  expect(fill).toBeUndefined();
  expect(report(missing)).toEqual({ missingGlyphs: ["U+E000", "U+F8FF", "U+F0000", "U+10FFFD"].map((codePoint, i) => ({
    character: missing[i].character, codePoint, page: 1, id: "title", count: 1,
  })) });
});

it("keeps private-use characters out of a copy that fills ordinary text on the same line", async () => {
  const probe = draw(["方", "", "", "\uE000"]);
  const { fill, report } = await fillMissing(sample("Arial"), [glyph("方", "Arial"), glyph("\uE000", "Arial")], assets, probe);
  expect(probe.mock.calls[0][2]).not.toContain("\uE000");
  const [family] = familiesOf(fill!.bytes);
  expect(short(family)).toBe("_f0_0,Arial");
  expect(report([glyph("\uE000", family)])).toEqual({
    missingGlyphs: [{ character: "\uE000", codePoint: "U+E000", page: 1, id: "title", count: 1 }],
    fontFallbacks: [{ font: "Arial", fallback: "M PLUS 1p", page: 1, id: "title" }],
  });
});

it("keeps the first surface when no bundled face has the missing characters, or the document names no such family", async () => {
  expect((await fillMissing(sample("serif"), [glyph("\uF0B7")], assets, draw([]))).fill).toBeUndefined();
  const unused = draw([]);
  const bundled = '"M PLUS 1p", "Noto Sans Symbols", "STIX Two Math", sans-serif';
  for (const [family, missing] of [["serif", [glyph("方", "Menlo, monospace")]], [bundled, [glyph("方", bundled)]], ["serif", []]] as const) {
    const { fill, report } = await fillMissing(sample(family), [...missing], assets, unused);
    expect(fill).toBeUndefined();
    expect(report([...missing]).missingGlyphs ?? []).toHaveLength(missing.length);
  }
  expect(unused).not.toHaveBeenCalled();
});

it("moves every character of the faces Chromium skipped, and reports only the missing ones", async () => {
  const family = 'Arial, sans-serif, "M PLUS 1p"';
  // Drawn one at a time the list has both, so it is not asked whether they are its own.
  const ask = draw(["方針"], [""]);
  const { fill, report } = await fillMissing(sample(family), [glyph("方", family, { skipped: true }), glyph("針", family, { count: 0, drawn: true })], assets, ask);
  expect(ask.mock.calls[0][2]).toContain('[{"stack":"Arial, sans-serif, \\"M PLUS 1p\\"","characters":[]}]');
  expect(added(fill!.assets)[0]).toMatch(/unicode-range:U\+65B9,U\+91DD\}$/u);
  const fontFallbacks = [{ font: "Arial", fallback: "M PLUS 1p", page: 1, id: "title" }];
  expect(report([])).toEqual({ fontFallbacks });
  expect(report([glyph("針", familiesOf(fill!.bytes)[0], { count: 0, drawn: true })])).toEqual({ fontFallbacks });
});

it("leaves a □ the document's own font draws to that font, and fills one it lacks", async () => {
  const own = await fillMissing(sample("serif"), [glyph("□"), glyph("方")], assets, draw(["", "□方"], ["□"]));
  expect(added(own.fill!.assets)).toEqual([expect.stringMatching(/serif\.woff2.*;unicode-range:U\+65B9\}$/u)]);
  expect(own.report([glyph("□", familiesOf(own.fill!.bytes)[0])])).toEqual({ fontFallbacks: [{ font: "serif", fallback: "Noto Serif JP", page: 1, id: "title" }] });

  const alone = await fillMissing(sample("serif"), [glyph("□")], assets, draw(["", "□"], ["□"]));
  expect(alone.fill).toBeUndefined();
  expect(alone.report([glyph("□")])).toEqual({});

  const lacking = await fillMissing(sample("serif"), [glyph("□")], assets, draw(["", "□"], [""]));
  expect(added(lacking.fill!.assets)[0]).toMatch(/unicode-range:U\+25A1\}$/u);
});

it("draws the longest list a material can store whole, without writing a longer one into the document", async () => {
  const family = 'Arial,"' + "F".repeat(176) + '","STIX Two Math"';
  expect(family).toHaveLength(200);
  const { fill, report } = await fillMissing(sample(family, "Georgia", "F".repeat(200)), [glyph("方", family), glyph("方", "Georgia"), glyph("方", "F".repeat(200))], assets, draw(["方"]));
  const drawn = familiesOf(fill!.bytes);
  expect(drawn.map(short)).toEqual(["_f0_0,Arial", "_f1_0,Georgia", "_f2_0"]);
  expect(drawn.every(isSafeCssFontFamily)).toBe(true);
  const rules = added(fill!.assets).join("\n");
  for (const property of ["font-family", "--problem-font-family"]) {
    expect(rules).toContain(`[style*=" ${property}: _f0_0"],`);
    expect(rules).toContain(`{${property}:_f0_0,${family}\n!important}`);
    expect(rules).toContain(`{${property}:_f2_0,${"F".repeat(200)}\n!important}`);
  }
  expect(rules, "a list that fits needs none").not.toContain("Georgia");
  expect(report([glyph("方", drawn[0].split(",")[0] + ", " + family)]).missingGlyphs, "the list as the page computes it").toHaveLength(1);
});

it("gives the whole list only to what it rewrote, whatever font names the material uses", async () => {
  const family = "Arial," + "F".repeat(194);
  const fillFor = async (doc: ReturnType<typeof sample>) => (await fillMissing(doc, [glyph("方", family)], assets, draw(["方"]))).fill!;
  const doc = sample(family);
  const first = await fillFor(doc);
  const [name] = familiesOf(first.bytes)[0].split(",");
  // The name these copies had before the material used it, alone and as the start of another.
  const others = [name, name + "Extra", `"${name}"`, "_f0_0", "_f0_0Extra"].map(font => font + ", monospace");
  doc.content = sample(family, ...others).content;
  const second = await fillFor(doc);
  expect(familiesOf(second.bytes).slice(1)).toEqual(others);
  const selectors = [...second.assets.get(sheet)!.bytes.toString().matchAll(/\[style([*^])="([^"]*)"\]/gu)];
  const selected = (style: string) => selectors.some(([, operator, value]) => operator === "^" ? style.startsWith(value) : style.includes(value));
  expect(familiesOf(second.bytes).map(font => selected(`color: red; font-family: ${font};`))).toEqual([true, ...others.map(() => false)]);
  for (const font of others) expect(second.assets.get(sheet)!.bytes.toString()).not.toContain(`font-family:${font.split(",")[0]};`);
  // The same material is always drawn from the same files.
  const again = await fillFor(structuredClone(doc));
  expect(again.bytes.equals(second.bytes) && again.assets.get(sheet)!.bytes.equals(second.assets.get(sheet)!.bytes)).toBe(true);
});

it("counts how many times a block shows a character on a page", async () => {
  const at = (extra: object) => glyph("\uF0B7", "serif", extra);
  // The same block in two text runs, then on its next page, then another block.
  const missing = [at({ count: 2 }), at({}), at({ page: 2 }), at({ id: "other" })];
  const { report } = await fillMissing(sample("serif"), missing, assets, draw([]));
  expect(report(missing).missingGlyphs!.map(({ page, id, count }) => [page, id, count])).toEqual([[1, "title", 3], [2, "title", 1], [1, "other", 1]]);
});

it("lets M PLUS 1p's Latin slice answer for the character that shows a missing glyph", () => {
  const absent = withAbsentGlyph(assets).get(sheet)!.bytes.toString();
  expect(absent).toBe(css.replace("U+??,U+131", "U+FFFF,U+??,U+131"));
  expect(withAbsentGlyph(new Map([[sheet, { type: "text/css", bytes: Buffer.from("a{unicode-range: U+0000-00FF,U+0131}") }]])).get(sheet)!.bytes.toString())
    .toBe("a{unicode-range: U+FFFF,U+0000-00FF,U+0131}");
});

it("isolates a missing circled list marker from text and uses only shipped CSS/font assets", async () => {
  const doc = sample("serif");
  const before = JSON.stringify(doc);
  const marker = glyph("②", "serif", { id: 'item"]\\2', circledMarker: true });
  const probe = draw(["", "", "②"]);
  const { fill, report } = await fillMissing(doc, [marker], assets, probe);

  expect(probe).toHaveBeenCalledOnce();
  expect(fill?.bytes.toString()).toBe(before);
  expect(JSON.stringify(doc)).toBe(before);
  expect(assets.get(sheet)!.bytes.toString()).toBe(css);
  const next = fill!.assets.get(sheet)!.bytes.toString();
  expect(next).toMatch(/ol\[data-list-marker="circled"\] > li:is\(/u);
  expect(next).toContain('[data-sigma-doc-id="\\69 \\74 \\65 \\6d \\22 \\5d \\5c \\32 "]');
  expect(next).toContain(")::marker");
  expect(next).toMatch(/font-family:_[a-f0-9]+marker0,serif!important/u);
  expect(next).toMatch(/unicode-range:U\+2461/u);
  expect(report([])).toEqual({
    fontFallbacks: [{ font: "serif", fallback: "Noto Sans Symbols", page: 1, id: marker.id }],
  });
  expect(report([marker])).toEqual({
    missingGlyphs: [{ character: "②", codePoint: "U+2461", count: 1, page: 1, id: marker.id }],
  });
});
