import { describe, expect, it } from "vitest";

import {
  BOOK_GOTHIC_FONT_FAMILY,
  BOOK_LATIN_SERIF_FONT_FAMILY,
  BOOK_MINCHO_FONT_FAMILY,
  BOOK_NUMERAL_FONT_FAMILY,
} from "@/lib/reference-book-box-styles";

import { DEFAULT_BODY_FONT_FAMILY, DEFAULT_SERIF_BODY_FONT_FAMILY, LEGACY_STANDARD_SERIF_FONT_FAMILY, TEX_BODY_FONT_FAMILY } from "./body-font";
import { mayBeFixedPitchFont } from "./font-pitch";

/** メニューの書体は `editor-shell/constants.test.ts` が全部確かめる。 */
describe("mayBeFixedPitchFont", () => {
  it("教材の既定の書体と、アプリが自分で書く書体は、等幅と数えない", () => {
    for (const fontFamily of [
      undefined,
      "serif",
      "sans-serif",
      DEFAULT_BODY_FONT_FAMILY,
      DEFAULT_SERIF_BODY_FONT_FAMILY,
      LEGACY_STANDARD_SERIF_FONT_FAMILY,
      TEX_BODY_FONT_FAMILY,
      BOOK_GOTHIC_FONT_FAMILY,
      BOOK_LATIN_SERIF_FONT_FAMILY,
      BOOK_MINCHO_FONT_FAMILY,
      BOOK_NUMERAL_FONT_FAMILY,
    ]) {
      expect(mayBeFixedPitchFont(fontFamily), fontFamily).toBe(false);
    }
  });

  it("等幅の書体と、知らない書体は、等幅かもしれないと数える", () => {
    for (const fontFamily of [
      "monospace",
      "Menlo, Monaco, Consolas, monospace",
      // PDF の読み込みが付ける等幅 (`pdf-import/build-document.ts`)。
      '"Noto Sans Mono", "Menlo", "Consolas", monospace',
      // 「この PC の書体」は、総称の名前なしで 1 つだけ入る。
      '"JetBrains Mono"',
      '"MS Gothic"',
    ]) {
      expect(mayBeFixedPitchFont(fontFamily), fontFamily).toBe(true);
    }
  });

  it("先頭の書体が無い端末では後ろの書体で描くので、1 つでも等幅かもしれなければそう数える", () => {
    expect(mayBeFixedPitchFont('"Hiragino Sans", Menlo')).toBe(true);
    expect(mayBeFixedPitchFont('"Some Unknown Face", sans-serif')).toBe(true);
    expect(mayBeFixedPitchFont(" 'HIRAGINO  SANS' , Sans-Serif ")).toBe(false);
  });
});
