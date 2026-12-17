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

  const formulas = await page.locator("[data-tex]").evaluateAll((elements) => Object.fromEntries(elements.map((formula) => {
    const drawn = formula.querySelector(".ML__latex, .katex")!;
    // 描いた字の数 (読み上げ用の文字と MathML は数えない)。
    const walker = document.createTreeWalker(drawn, NodeFilter.SHOW_TEXT);
    let glyphs = 0;
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (!text.parentElement!.closest(".ML__sr-only, .katex-mathml, math")) glyphs += Array.from(text.textContent!.replace(/\s/g, "")).length;
    }
    return [formula.dataset.tex!, { width: drawn.getBoundingClientRect().width, glyphs }];
  })));
  const different: string[] = [];
  for (const [engine, head] of Object.entries(ENGINES)) for (const content of CONTENTS) {
    const shown = formulas[`${head}${content}`]!;
    const hidden = formulas[String.raw`${head}\phantom{${content}}`]!;
    expect(shown.width, `${engine} ${content}`).toBeGreaterThan(head ? 60 : 20);
    // 空きは字の幅どおりの大きさで、字は 1 字ずつ送り幅が画素に丸められることがある (Linux の Chromium)。
    // その丸めと 0.1px の誤差までは同じ幅とみなす。40px の字が 1 字でも欠ければ、これより大きくずれる。
    const tolerance = 0.1 + 0.5 * (shown.glyphs - hidden.glyphs);
    if (Math.abs(hidden.width - shown.width) > tolerance) {
      different.push(`${engine} ${content}: ${hidden.width.toFixed(2)}px, shown ${shown.width.toFixed(2)}px`);
    }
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
