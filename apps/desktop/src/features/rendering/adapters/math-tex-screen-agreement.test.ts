import { describe, expect, it } from "vitest";

import { createMathRenderEnvironment, DEFAULT_MATH_RENDER_ENVIRONMENT, type MathRenderEnvironment } from "@/lib/math-environment";
import { validateMathTex } from "@/lib/math-tex";

import { DRAWABLE_TEX, PREAMBLE, PREAMBLE_TEX, UNDRAWABLE_TEX } from "../../../../tests/helpers/math-tex-drawability";
import { renderMathHtml } from "./math-html";

/**
 * 数式の検査 (`validateMathTex`。AI の書き込みと保存済み教材の検査が使う) は、画面の描画と同じ判定でなければ
 * ならない。画面で描ける式を拒否すると AI が書けず、赤いエラーになる式を通すと利用者が画面で初めて気づく。
 */
function drawsOnScreen(tex: string, environment: MathRenderEnvironment): boolean {
  // 画面に数式を出す唯一の出口。描けない式は MathLive のエラー表示 (赤) か、素の TeX になる。
  const html = renderMathHtml(tex, environment);
  return !html.startsWith('<span data-math-unrendered="true">') && !/class="[^"]*\bML__error\b/.test(html);
}

describe("the TeX check agrees with what the screen draws", () => {
  it.each(Object.entries(UNDRAWABLE_TEX))("refuses %s, which the screen shows as an error", (_name, tex) => {
    expect(drawsOnScreen(tex, DEFAULT_MATH_RENDER_ENVIRONMENT)).toBe(false);
    expect(validateMathTex(tex)).not.toEqual([]);
  });

  it.each(DRAWABLE_TEX)("accepts %s, which the screen draws", (tex) => {
    expect(drawsOnScreen(tex, DEFAULT_MATH_RENDER_ENVIRONMENT)).toBe(true);
    expect(validateMathTex(tex)).toEqual([]);
  });

  it("uses the material's preamble macros like the screen does", () => {
    const environment = createMathRenderEnvironment(PREAMBLE);
    expect(drawsOnScreen(PREAMBLE_TEX, environment)).toBe(true);
    expect(validateMathTex(PREAMBLE_TEX, environment.macroSet)).toEqual([]);
    // 前文の無い教材では、画面も検査も描けない式として扱う。
    expect(drawsOnScreen(PREAMBLE_TEX, DEFAULT_MATH_RENDER_ENVIRONMENT)).toBe(false);
    expect(validateMathTex(PREAMBLE_TEX)).not.toEqual([]);
  });
});
