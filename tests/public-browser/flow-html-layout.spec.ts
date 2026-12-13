import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import type { SigmaDocument } from "@sigma-studio/viewer";

/**
 * `@sigma-studio/viewer/server` の流す形の HTML を、公開している `styles.css` と一緒にスマホ幅で開く。
 * 1 行に収まらない式は段落の中 (リストでは式の中) で横に送り、ページは横に伸びない。数式に添える元の TeX (見えない文字) も
 * ページの幅を超えない。
 */
const PHONE_WIDTH = 360;
const LONG_TEX = "f(x)=a_0+a_1x+a_2x^2+a_3x^3+a_4x^4+a_5x^5+a_6x^6+a_7x^7+a_8x^8";

test("flow HTML keeps long math and its hidden TeX inside a 360px page", async ({ page }) => {
  const { renderSigmaDocHtml } = await import("@sigma-studio/viewer/server");
  const styles = await readFile(require.resolve("@sigma-studio/viewer/styles.css"), "utf8");
  const { html, errors } = renderSigmaDocHtml(createLongMathDocument());
  expect(errors).toEqual([]);

  await page.setViewportSize({ width: PHONE_WIDTH, height: 800 });
  await page.setContent(
    `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${styles}</style><style>body{margin:0}</style></head><body>${html}</body></html>`,
    { waitUntil: "load" },
  );

  const layout = await page.evaluate(() => {
    const root = document.documentElement;
    const longParagraph = document.querySelector<HTMLElement>('[data-sigma-doc-id="p_long"]');
    const listMath = document.querySelector<HTMLElement>('[data-sigma-doc-id="li_long"] .math-preview');
    return {
      pageScrollWidth: root.scrollWidth,
      pageClientWidth: root.clientWidth,
      longParagraphScrolls: longParagraph ? longParagraph.scrollWidth > longParagraph.clientWidth : false,
      listMathScrolls: listMath ? listMath.scrollWidth > listMath.clientWidth && getComputedStyle(listMath).overflowX === "auto" : false,
      listWordOverflow: Array.from(document.querySelectorAll('[data-sigma-doc-id="li_word"] [data-sigma-doc-list-item-text]'), (text) => text.scrollWidth - text.clientWidth),
      sources: Array.from(document.querySelectorAll<HTMLElement>("[data-sigma-math-source]")).map((source) => {
        const rect = source.getBoundingClientRect();
        return {
          text: source.textContent,
          left: rect.left,
          right: rect.right,
          width: rect.width,
          clipPath: getComputedStyle(source).clipPath,
        };
      }),
    };
  });

  // この検査が見たい状況 (段落からはみ出す長い式) になっていること。リストでは式だけを送る。
  expect(layout.longParagraphScrolls).toBe(true);
  expect(layout.listMathScrolls).toBe(true);
  expect(layout.pageClientWidth).toBe(PHONE_WIDTH);
  expect(layout.pageScrollWidth).toBeLessThanOrEqual(layout.pageClientWidth);

  // リストごとは送らないので、区切りのない長い語は折り返す。
  expect(layout.listWordOverflow).toEqual([0]);

  expect(layout.sources.map((source) => source.text)).toEqual([
    `\\(${LONG_TEX}\\)`,
    `\\(${LONG_TEX}\\)`,
    String.raw`\(x^2\)`,
  ]);
  for (const source of layout.sources) {
    expect(source.width).toBeLessThanOrEqual(1);
    expect(source.left).toBeGreaterThanOrEqual(0);
    expect(source.right).toBeLessThanOrEqual(PHONE_WIDTH);
    expect(source.clipPath).toBe("inset(50%)");
  }
});

function createLongMathDocument(): SigmaDocument {
  return {
    version: "2.0",
    docId: "doc_flow_phone_width",
    metadata: { title: "Flow phone width" },
    content: [
      {
        type: "paragraph",
        id: "p_long",
        children: [
          { type: "text", text: "式 " },
          { type: "mathInline", id: "m_long", tex: LONG_TEX, display: "inline" },
        ],
      },
      {
        type: "list",
        id: "list_long",
        listType: "bullet",
        items: [{
          type: "listItem",
          id: "li_long",
          children: [{ type: "mathInline", id: "m_list", tex: LONG_TEX, display: "inline" }],
        }, {
          type: "listItem",
          id: "li_word",
          children: [{ type: "text", text: "https://example.com/".padEnd(90, "w") }],
        }],
      },
      {
        type: "paragraph",
        id: "p_short",
        children: [
          { type: "text", text: "短い式 " },
          { type: "mathInline", id: "m_short", tex: "x^2", display: "inline" },
          { type: "text", text: " のあとに続く文。" },
        ],
      },
    ],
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
  } as SigmaDocument;
}
