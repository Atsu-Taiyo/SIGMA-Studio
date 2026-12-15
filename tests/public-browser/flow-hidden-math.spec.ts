import { expect, test } from "@playwright/test";
import type { SigmaDocument } from "@sigma-studio/viewer";
import { openViewerHost } from "./viewer-page.js";

/**
 * `\phantom` や透明な色で隠した値は、流す形の HTML に字として残らない (同じ幅の空きになる)。空きにしても、
 * 式の幅は隠す前と変わらない: `\phantom{C}` の式は、`C` を見せた式と同じ幅になる。KaTeX で描く式
 * (MathLive が描けない `\fbox` を前に置く) も同じ。
 */
const ANSWER = "8675309";
const CONTENTS = [
  String.raw`\answer`,
  String.raw`3.14`,
  String.raw`a+b`,
  String.raw`(-1)`,
  String.raw`\alpha_1^2`,
  String.raw`\mathbf{v}`,
  String.raw`\mathbb{R}`,
  String.raw`\mathcal{A}`,
  String.raw`\vec{a}`,
  String.raw`\overline{AB}`,
  String.raw`\dots`,
  String.raw`\frac{1}{\sqrt{\answer}}`,
  String.raw`x^{2}+y^{2}`,
  String.raw`\left(\frac{a}{b}\right)`,
  String.raw`\begin{pmatrix}1&\answer\\3&4\end{pmatrix}`,
  String.raw`\sum_{k=1}^{n}k`,
  String.raw`\int_0^1 f(x)\,dx`,
  String.raw`\{x\mid x>0\}`,
  String.raw`\text{答え}`,
];
const ENGINES = { MathLive: "", KaTeX: String.raw`\fbox{x}` };

test("values hidden by \\phantom leave the flow HTML, and the formula keeps the width it had", async ({ page }) => {
  const { renderSigmaDocHtml } = await import("@sigma-studio/viewer/server");
  const { html, errors } = renderSigmaDocHtml(createDocument(), { visibleParts: ["problem"] });
  expect(errors).toEqual([]);
  await openViewerHost(page, html);
  // 字の幅の違いが見えるように、式を大きく組む。
  await page.addStyleTag({ content: ".sigma-doc-flow .inline-math-node { font-size: 40px !important; }" });

  const widths = await page.locator("[data-tex]").evaluateAll((formulas) => Object.fromEntries(formulas.map((formula) => [
    formula.dataset.tex!,
    formula.querySelector(".ML__latex, .katex")!.getBoundingClientRect().width,
  ])));
  const different: string[] = [];
  for (const [engine, head] of Object.entries(ENGINES)) for (const content of CONTENTS) {
    const shown = widths[`${head}${content}`]!;
    const hidden = widths[String.raw`${head}\phantom{${content}}`]!;
    expect(shown, `${engine} ${content}`).toBeGreaterThan(head ? 60 : 20);
    if (Math.abs(hidden - shown) > 0.05) different.push(`${engine} ${content}: ${hidden.toFixed(2)}px, shown ${shown.toFixed(2)}px`);
  }
  expect(different).toEqual([]);
  // 隠した式の HTML に値は無く、ページの文字としても取り出せない (見せた式には出る)。
  const hidden = page.locator('[data-sigma-doc-id^="hidden_"]');
  await expect(hidden).toHaveCount(CONTENTS.length * 2);
  for (const markup of await hidden.evaluateAll((paragraphs) => paragraphs.map((paragraph) => paragraph.outerHTML + (paragraph as HTMLElement).innerText))) {
    expect(markup).not.toContain(ANSWER);
  }
  expect(html).toContain(ANSWER);
});

function createDocument(): SigmaDocument {
  const formula = (tex: string) => ({ type: "mathInline", id: `m_${encodeURIComponent(tex)}`, tex, display: "inline" });
  const paragraphs = Object.values(ENGINES).flatMap((head) => CONTENTS.flatMap((content, index) => [
    { type: "paragraph", id: `shown_${head ? "katex" : "mathlive"}_${index}`, children: [formula(`${head}${content}`)] },
    { type: "paragraph", id: `hidden_${head ? "katex" : "mathlive"}_${index}`, children: [formula(String.raw`${head}\phantom{${content}}`)] },
  ]));
  return {
    version: "2.0",
    docId: "doc_flow_hidden_math",
    metadata: { title: "Flow hidden math", texPreamble: String.raw`\newcommand{\answer}{${ANSWER}}` },
    content: [{ type: "problem", id: "problem_hidden", tags: [], lead: [], prompt: paragraphs, hints: [], solution: [] }],
    outputProfiles: {
      student: { showSolutions: false, showHints: false, includeAnswers: false },
      teacher: { showSolutions: true, showHints: true, includeAnswers: true },
      answerBook: { onlySolutions: true, showSolutions: true, showHints: false, includeAnswers: true },
    },
    pageLayout: {
      preset: "A4",
      orientation: "portrait",
      pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 20, right: 20, bottom: 20, left: 20 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
    },
  } as unknown as SigmaDocument;
}
