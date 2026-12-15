import { expect, test, type Page } from "@playwright/test";
import type { SigmaDocument } from "@sigma-studio/viewer";
import { openViewerHost } from "./viewer-page.js";

/**
 * 下線を引いた式は、下線の無い式と同じ形に組まれる。下線は式の下に引かれる。
 *
 * 下線の区間は、式の行の余白で線が下がらないように式の `line-height` を 0 にする。WebKit はそれを分数・根号の
 * 縦の組み (`vlist`) にも継がせると、分子・分母・根号の中身を別の高さに置いていた (Chromium は崩れない)。
 * 式の中の字ひとつひとつの、式の最初の字から見た位置を、下線の有無で比べる (式の箱の高さは下線で変わるので、
 * 箱からは測らない)。
 */
const FORMULAS = [
  String.raw`\frac{1}{2}`,
  String.raw`\dfrac{a+b}{c}`,
  String.raw`\sqrt{2}`,
  String.raw`\sqrt{\dfrac{1}{x}}`,
  String.raw`\sqrt[3]{a}`,
  String.raw`x^{2}+\dfrac{p^2}{g_y}`,
  String.raw`\begin{pmatrix}1&2\\3&4\end{pmatrix}`,
  // MathLive が描けない式は KaTeX で描く。
  String.raw`1,2,\dots,\dfrac{1}{g}`,
];

test("an underlined fraction or root keeps the shape it has without the underline", async ({ page }) => {
  const { renderSigmaDocHtml } = await import("@sigma-studio/viewer/server");
  const { html, errors } = renderSigmaDocHtml(createDocument());
  expect(errors).toEqual([]);
  await openViewerHost(page, html);

  const plain = await readGlyphs(page, "plain");
  const underlined = await readGlyphs(page, "underlined");
  const moved: string[] = [];
  FORMULAS.forEach((tex, index) => {
    const before = plain[index]!;
    const after = underlined[index]!;
    expect(after.glyphs.length, tex).toBe(before.glyphs.length);
    expect(before.glyphs.length, tex).toBeGreaterThan(0);
    after.glyphs.forEach((glyph, at) => {
      const was = before.glyphs[at]!;
      if (Math.abs(glyph.x - was.x) > 0.5 || Math.abs(glyph.y - was.y) > 0.5) {
        moved.push(`${tex} "${glyph.text}": (${was.x}, ${was.y}) -> (${glyph.x}, ${glyph.y})`);
      }
    });
    // 線は式の一番下の字より下にある。
    expect(after.line, tex).toBeGreaterThanOrEqual(after.inkBottom - 0.5);
  });
  expect(moved).toEqual([]);
});

interface FormulaGlyphs {
  glyphs: { text: string; x: number; y: number }[];
  line: number;
  inkBottom: number;
}

function readGlyphs(page: Page, group: "plain" | "underlined"): Promise<FormulaGlyphs[]> {
  return page.locator(`[data-sigma-doc-id^="${group}_"]`).evaluateAll((paragraphs) => paragraphs.map((paragraph) => {
    const root = paragraph.querySelector<HTMLElement>(".ML__latex, .katex")!;
    let origin: DOMRect | null = null;
    const round = (value: number) => Math.round(value * 10) / 10;
    const glyphs: { text: string; x: number; y: number }[] = [];
    let inkBottom = -Infinity;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const value = node.textContent?.trim();
      if (!value) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      if (box.width === 0 && box.height === 0) continue;
      origin ??= box;
      glyphs.push({ text: value, x: round(box.left - origin.left), y: round(box.top - origin.top) });
      inkBottom = Math.max(inkBottom, box.bottom);
    }
    const run = paragraph.querySelector<HTMLElement>(".sigma-underline-run, u");
    const line = run ? run.getBoundingClientRect().bottom : inkBottom;
    return { glyphs, line, inkBottom };
  }));
}

function createDocument(): SigmaDocument {
  const math = (id: string, tex: string, marks?: string[]) => ({ type: "mathInline", id, tex, display: "inline", marks });
  return {
    version: "2.0",
    docId: "doc_flow_underline_math",
    metadata: { title: "Flow underline math" },
    content: FORMULAS.flatMap((tex, index) => [
      { type: "paragraph", id: `plain_${index}`, children: [{ type: "text", text: "式 " }, math(`mp_${index}`, tex)] },
      { type: "paragraph", id: `underlined_${index}`, children: [{ type: "text", text: "式 " }, math(`mu_${index}`, tex, ["underline"])] },
    ]),
    outputProfiles: {
      student: { showSolutions: false, showHints: false, includeAnswers: false },
      teacher: { showSolutions: true, showHints: true, includeAnswers: true },
      answerBook: { onlySolutions: true, showSolutions: true, showHints: false, includeAnswers: true },
    },
  } as unknown as SigmaDocument;
}
