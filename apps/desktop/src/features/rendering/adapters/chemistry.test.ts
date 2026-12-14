// @vitest-environment happy-dom
import katex from "katex";
import { expect, it } from "vitest";
import { createMathRenderEnvironment } from "@/lib/math-environment";
import { toKatexPreviewTex, validateMathTex } from "@/lib/math-tex";
import { CHEMISTRY_CASES, visibleFormulaText } from "../../../../tests/helpers/chemistry";
import { renderMathHtml } from "./math-html";
import { sanitizeMathMarkup } from "./math-markup";

const environment = createMathRenderEnvironment("", "uniform");

it.each(CHEMISTRY_CASES)("renders $tex in both backends", ({ tex, text, arrows }) => {
  expect(validateMathTex(tex)).toEqual([]);
  const html = renderMathHtml(tex, environment);
  expect(html).toContain("ML__latex");
  const ka = sanitizeMathMarkup(katex.renderToString(toKatexPreviewTex(tex), { output: "html", strict: "ignore" }));
  expect(ka.safe).toBe(true);
  const elem = document.createElement("div");
  // KaTeX puts the upper label first in DOM order. MathLive puts the lower one first.
  for (const [markup, expected] of [[html, text], [ka.html, text.replace("加熱MnO2", "MnO2加熱")]]) {
    elem.innerHTML = markup;
    expect(visibleFormulaText(elem)).toBe(expected);
    expect(elem.querySelectorAll("svg")).toHaveLength(arrows);
  }
});

it("keeps ordinary math unchanged after an unsupported bond", () => {
  const ordinary = renderMathHtml("x^2", environment);
  const bad = "\\ce{H\\bond{bad}O}";
  expect(validateMathTex(bad)).not.toHaveLength(0);
  expect(renderMathHtml(bad, environment)).toContain("data-math-unrendered");
  expect(renderMathHtml("x^2", createMathRenderEnvironment("", "uniform"))).toBe(ordinary);
});
