import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { defaultListIndentEm, normalizeOrderedListMarkerStyle } from "../model/blocks";
import {
  CIRCLED_NUMBER_CHARACTER_CLASS,
  CIRCLED_NUMBER_MAX,
  circledNumber,
  circledNumberValue,
  orderedListMarkerDataAttr,
  orderedListMarkerText,
} from "./list-marker";

const documentSurfaceCss = () => readFileSync(path.resolve(__dirname, "../../../app/document-surface.css"), "utf8");

/** `@counter-style <name> { … }` の本文。 */
function counterStyleBody(css: string, name: string): string {
  const match = css.match(new RegExp(`@counter-style\\s+${name}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`@counter-style ${name} が無い`);
  return match[1]!;
}

describe("circled list markers", () => {
  it("is a marker style the document keeps", () => {
    expect(normalizeOrderedListMarkerStyle("circled")).toBe("circled");
    expect(orderedListMarkerDataAttr("circled")).toBe("circled");
  });

  it("writes ① to ㊿ across the three Unicode blocks, and plain digits from 51", () => {
    const texts = Array.from({ length: 52 }, (_, index) => orderedListMarkerText("circled", index + 1));
    expect(texts.slice(0, 3)).toEqual(["①", "②", "③"]);
    expect(texts.slice(18, 22)).toEqual(["⑲", "⑳", "㉑", "㉒"]);
    expect(texts.slice(33, 37)).toEqual(["㉞", "㉟", "㊱", "㊲"]);
    expect(texts.slice(48)).toEqual(["㊾", "㊿", "51", "52"]);
    expect(orderedListMarkerText("circled", 120)).toBe("120");
    expect(new Set(texts.slice(0, CIRCLED_NUMBER_MAX)).size).toBe(CIRCLED_NUMBER_MAX);
  });

  it("reads every circled number back, and nothing else", () => {
    for (let value = 1; value <= CIRCLED_NUMBER_MAX; value += 1) {
      const text = circledNumber(value)!;
      expect(circledNumberValue(text)).toBe(value);
      expect(new RegExp(`^${CIRCLED_NUMBER_CHARACTER_CLASS}$`).test(text)).toBe(true);
    }
    // 丸数字の並びの前後と、間に挟まる別の字 (㉀ ㊀ は丸数字ではない)。
    for (const text of ["", "1", "(1)", "⓪", "⑴", "⑴", "㉐", "㉠", "㊰", "㋀", "①②"]) {
      expect(circledNumberValue(text)).toBeNull();
      expect(new RegExp(`^${CIRCLED_NUMBER_CHARACTER_CLASS}$`).test(text)).toBe(false);
    }
    expect([0, -1, 51, 1.5, Number.NaN].map(circledNumber)).toEqual([null, null, null, null, null]);
  });

  it("draws the same symbols in every surface as the text it copies", () => {
    // 編集画面・印刷・PDF・ビューアはこの @counter-style を読む。書式なしテキストは orderedListMarkerText。
    const css = documentSurfaceCss();
    const body = counterStyleBody(css, "sigma-doc-circled-decimal");
    const symbols = [...body.matchAll(/"([^"]*)"/g)].map((match) => match[1]);
    const suffixIndex = body.indexOf("suffix");
    const drawn = [...body.slice(0, suffixIndex).matchAll(/"([^"]*)"/g)].map((match) => match[1]);

    expect(body).toMatch(/system:\s*fixed;/);
    expect(drawn).toEqual(Array.from({ length: CIRCLED_NUMBER_MAX }, (_, index) => orderedListMarkerText("circled", index + 1)));
    expect(symbols.at(-1)).toBe(" ");
    // fallback を書かないと decimal に落ち、51 以降は `51 ` (前後の記号はこの形式のまま)。orderedListMarkerText の `51` と同じ。
    expect(body).not.toMatch(/fallback/);
    expect(css).toContain('ol[data-list-marker="circled"] { list-style-type: sigma-doc-circled-decimal; }');
  });

  it("hangs ① at the same default indent the stylesheet gives a plain numbered list", () => {
    expect(defaultListIndentEm("ordered", "circled")).toBe(1.25);
    expect(defaultListIndentEm("ordered", "circled")).toBe(defaultListIndentEm("ordered", "decimal"));
    expect(documentSurfaceCss()).not.toMatch(/data-list-marker="circled"\][^{]*\{[^}]*--sigma-doc-list-default-indent/);
  });
});
