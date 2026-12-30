// @vitest-environment happy-dom

import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PrintPreview, PrintPreviewPageNavigator } from "@/components/print/PrintPreview";
import { PrintBoxBlock } from "@/components/print/print-static-blocks";
import { renderMathHtml } from "@/features/rendering/adapters";
import { MM_TO_PX } from "@/features/document";
import { createBoxBlock, setBoxCustomFrame } from "@/lib/box-blocks";
import { createMathRenderEnvironment } from "@/lib/math-environment";
import { addInkStrokes, createInkStroke } from "@/lib/notebook-ink";
import type { SigmaBlock, SigmaDocument } from "@/types/sigma-doc";

const document: SigmaDocument = {
  version: "2.0",
  docId: "doc_print_preview_layout",
  metadata: {
    title: "表示モード検証",
  },
  content: [
    {
      type: "paragraph",
      id: "paragraph_print_preview_layout",
      children: [{ type: "text", text: "A4ページの表示モードを確認する。" }],
    },
  ],
  outputProfiles: {
    student: { showSolutions: false, showHints: false, includeAnswers: false },
    teacher: { showSolutions: true, showHints: true, includeAnswers: true },
    answerBook: { onlySolutions: true, showSolutions: true, showHints: false, includeAnswers: true },
  },
};

const cleanups: (() => void)[] = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.unstubAllGlobals();
});

describe("PrintPreview layout modes", () => {
  it("draws the strokes of a 2.1 ink layer (the public viewer surface)", () => {
    const inked = addInkStrokes({ ...document, version: "2.1" } as SigmaDocument, [
      createInkStroke([{ x: 10, y: 10 }, { x: 40, y: 40 }], "pen", "#ff0000", 2),
    ]);
    const html = renderToStaticMarkup(<PrintPreview document={inked} profile="teacher" />);
    expect(html).toContain('<path d="M 10 10 L 40 40" fill="none" stroke="#ff0000"');
  });

  it("renders page and local rules independently in the public viewer", () => {
    const ruled = documentWithColumns(2, [{
      type: "layoutSection", id: "local-rule",
      layout: { columnCount: 2, columnStartIds: ["left-rule", "right-rule"], columnRule: { style: "double", widthPx: 3, color: "#123456" } },
      children: [
        { type: "paragraph", id: "left-rule", children: [{ type: "text", text: "left" }] },
        { type: "paragraph", id: "right-rule", children: [{ type: "text", text: "right" }] },
      ],
    }]);
    ruled.pageLayout!.flow.columnRule = { style: "dashed", widthPx: 2, color: "#654321" };
    const html = renderPages(<PrintPreview document={ruled} profile="teacher" />);
    expect(html).toContain('class="page-column-rules"');
    expect(html).toContain("--column-rule-style: dashed");
    expect(html).toContain("--column-rule-style: double");
    expect(html).toContain('class="column-rule-separator"');
  });

  // 旧教材の設定は無視し、すべての出力面で同じ組版にする。
  it("ignores legacy sizing in print output without rewriting the stored TeX", () => {
    const tex = String.raw`\frac{x^{\frac{1}{2}}}{\frac{a}{b}}`;
    const fractionDocument = documentWithColumns(1, [{
      type: "paragraph",
      id: "print_fraction_sizing",
      children: [{
        type: "mathInline",
        id: "print_fraction_sizing_math",
        tex,
        display: "inline",
      }],
    }]);
    const texDefaultDocument: SigmaDocument = {
      ...fractionDocument,
      metadata: { ...fractionDocument.metadata, mathFractionSizing: "texDefault" },
    };

    const uniformHtml = renderToStaticMarkup(<PrintPreview document={fractionDocument} profile="teacher" />);
    const texDefaultHtml = renderToStaticMarkup(<PrintPreview document={texDefaultDocument} profile="teacher" />);

    expect(uniformHtml).toContain(renderMathHtml(tex, createMathRenderEnvironment(undefined, "uniform")));
    expect(texDefaultHtml).toContain(renderMathHtml(tex, createMathRenderEnvironment(undefined, "texDefault")));
    expect(uniformHtml).toBe(texDefaultHtml);
    // 保存される TeX はどちらの設定でも書き換わらない。
    expect(uniformHtml).toContain('data-tex="\\frac{x^{\\frac{1}{2}}}{\\frac{a}{b}}"');
    expect(texDefaultHtml).toContain('data-tex="\\frac{x^{\\frac{1}{2}}}{\\frac{a}{b}}"');
  });

  // `packages/viewer` はこのコンポーネントを直接 print surface に使う。Provider が
  // `app/print/page.tsx` 側にしか無かったころは、公開ビューアで前文マクロが一切効かなかった。
  it("expands preamble macros when rendered on its own (the public viewer surface)", () => {
    const preamble = String.raw`\newcommand{\RR}{\mathbb{R}}`;
    const tex = String.raw`\frac{a}{b}\RR`;
    const base = documentWithColumns(1, [{
      type: "paragraph",
      id: "print_preamble_macro",
      children: [{
        type: "mathInline",
        id: "print_preamble_macro_math",
        tex,
        display: "inline",
      }],
    }]);
    const preambleDocument: SigmaDocument = {
      ...base,
      metadata: { ...base.metadata, texPreamble: preamble },
    };

    const html = renderToStaticMarkup(<PrintPreview document={preambleDocument} profile="teacher" />);

    expect(html).toContain(renderMathHtml(tex, createMathRenderEnvironment(preamble)));
    expect(html).not.toContain("data-math-unrendered");
  });

  it("prints both cells of a split heading in the same box as the editor", () => {
    const box = createBoxBlock("splitbox", "二次不定方程式の解法");
    const html = renderToStaticMarkup(<PrintPreview document={documentWithColumns(1, [box])} profile="teacher" />);

    expect(html).toContain("box-frame--title-split");
    expect(html).toContain("--sigma-doc-box-split-columns:minmax(0, 0.1667fr) minmax(0, 0.8333fr)");
    // サブタイトルが先 (左)、タイトルが後。どちらも帯の見出しとして出る。
    const subtitleAt = html.indexOf("print-box-title print-box-subtitle");
    const titleAt = html.indexOf('class="print-box-title"');
    expect(subtitleAt).toBeGreaterThan(-1);
    expect(titleAt).toBeGreaterThan(-1);
    expect(titleAt).toBeLessThan(subtitleAt);
    expect(html).toContain("Point");
    expect(html).toContain("二次不定方程式の解法");

    // 見出しの文字が両方空なら帯そのものを出さない (欄だけ残さない)。
    const empty = { ...createBoxBlock("splitbox", "x"), title: undefined, subtitle: undefined };
    const emptyHtml = renderToStaticMarkup(<PrintPreview document={documentWithColumns(1, [empty])} profile="teacher" />);
    expect(emptyHtml).not.toContain("print-box-subtitle");
  });

  it("uses the vertical layout by default", () => {
    const html = renderToStaticMarkup(<PrintPreview document={document} profile="teacher" />);

    expect(html).toContain('data-print-preview-layout="vertical"');
    expect(html).toContain("layout-vertical");
  });

  it("renders a section number with the shared heading prefix in print, PDF, and viewer output", () => {
    const numberedDocument = documentWithColumns(1, [{
      type: "section",
      id: "numbered-section",
      title: "序章",
    }]);
    numberedDocument.metadata.headingNumbering = {
      enabled: true,
      style: "chapterJa",
      depth: 1,
    };

    const html = renderToStaticMarkup(<PrintPreview document={numberedDocument} profile="teacher" />);

    expect(html).toContain('<span class="heading-number-prefix">第1章 </span>序章');
  });

  it("applies the requested spread layout", () => {
    const html = renderToStaticMarkup(
      <PrintPreview document={document} profile="teacher" displayMode="spread" />,
    );

    expect(html).toContain('data-print-preview-layout="spread"');
    expect(html).toContain("layout-spread");
  });

  it("uses an expanded Japanese font stack in the print rendering path", () => {
    const fontFamily = '"BIZ UDPMincho", "Yu Mincho", "Hiragino Mincho ProN", serif';
    const html = renderToStaticMarkup(
      <PrintPreview
        document={documentWithColumns(1, [{
          type: "paragraph",
          id: "print_biz_mincho",
          children: [{ type: "text", text: "明朝体の本文", fontFamily }],
        }])}
        profile="teacher"
      />,
    );

    expect(html).toContain("font-family");
    expect(html).toContain("BIZ UDPMincho");
    expect(html).toContain("Hiragino Mincho ProN");
  });

  it("renders rich box titles with text styling and inline math", () => {
    const html = renderToStaticMarkup(
      <PrintPreview
        document={documentWithColumns(1, [{
          type: "boxBlock",
          id: "print_rich_box_title",
          styleId: "itembox",
          title: [
            {
              type: "text",
              text: "重要 ",
              marks: ["bold"],
              color: "#1d4ed8",
              fontSize: 18,
            },
            {
              type: "mathInline",
              id: "print_rich_box_title_math",
              tex: String.raw`x^2+y^2`,
              display: "inline",
              semanticRole: "expression",
            },
          ],
          blocks: [{
            type: "paragraph",
            id: "print_rich_box_body",
            children: [{ type: "text", text: "本文" }],
          }],
        }])}
        profile="teacher"
      />,
    );

    expect(html).toContain('class="print-box-title"');
    expect(html).toContain("重要");
    expect(html).toContain("color:#1d4ed8");
    expect(html).toContain("font-size:18pt");
    expect(html).toContain('data-tex="x^2+y^2"');
  });

  it("keeps a hidden box title in the document while omitting it from previews", () => {
    const box = createBoxBlock("bandbox", "非表示の見出し", { id: "hidden_heading", bodyText: "表示する本文" });
    box.frame = { ...box.frame, titleVisible: false };
    const html = renderToStaticMarkup(<PrintPreview document={documentWithColumns(1, [box])} profile="teacher" />);
    expect(html).not.toContain('class="print-box-title"');
    expect(html).not.toContain("非表示の見出し");
    expect(html).toContain("表示する本文");
    expect(box.title).toEqual([{ type: "text", text: "非表示の見出し" }]);
  });

  it("does not render a print title element for an empty box title", () => {
    const html = renderToStaticMarkup(
      <PrintPreview
        document={documentWithColumns(1, [{
          type: "boxBlock",
          id: "print_empty_box_title",
          styleId: "itembox",
          title: [],
          blocks: [{
            type: "paragraph",
            id: "print_empty_box_body",
            children: [{ type: "text", text: "本文" }],
          }],
        }])}
        profile="teacher"
      />,
    );

    expect(html).not.toContain('class="print-box-title"');
    expect(html).toContain("本文");
  });

  it("passes a colored itembox background through to the print title plate", () => {
    const html = renderToStaticMarkup(
      <PrintPreview
        document={documentWithColumns(1, [{
          ...createBoxBlock("itembox", "色付き見出し", {
            id: "print_colored_itembox",
            bodyId: "print_colored_itembox_body",
          }),
          frame: {
            ...createBoxBlock("itembox").frame,
            backgroundColor: "#fef3c7",
          },
        }])}
        profile="teacher"
      />,
    );

    expect(html).toContain("box-frame--title-plate");
    expect(html).toContain("--sigma-doc-box-background:#fef3c7");
    expect(html).toContain('class="print-box-title"');
  });

  it("renders nested SigmaDoc lists with inline formatting and math", () => {
    const html = renderToStaticMarkup(
      <PrintPreview
        document={documentWithColumns(1, [
          {
            type: "list",
            id: "print_list_ordered",
            listType: "ordered",
            items: [
              {
                type: "listItem",
                id: "print_li_parent",
                children: [
                  { type: "text", text: "太字", marks: ["bold"] },
                  { type: "mathInline", id: "print_li_math", tex: "x^2", display: "inline" },
                ],
                nested: [
                  {
                    type: "list",
                    id: "print_list_nested",
                    listType: "bullet",
                    items: [
                      {
                        type: "listItem",
                        id: "print_li_child",
                        children: [{ type: "text", text: "下線", marks: ["underline"] }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ])}
        profile="teacher"
      />,
    );

    expect(html).toContain("<ol");
    expect(html).toContain("<ul");
    expect(html).toContain('data-sigma-doc-id="print_li_parent"');
    expect(html).toContain('data-sigma-doc-id="print_li_child"');
    expect(html).toContain("<strong>");
    expect(html).toContain("sigma-underline-run");
    expect(html).toContain("math-preview");
  });

  it("renders printable boxed text and math as one annotated inline run", () => {
    const html = renderPages(
      <PrintPreview
        document={documentWithColumns(1, [
          {
            type: "paragraph",
            id: "print_boxed_inline_run",
            children: [
              { type: "text", text: "辺", marks: ["boxed"], boxedVariant: "double" },
              {
                type: "mathInline",
                id: "print_boxed_inline_math",
                tex: "P(\\alpha)Q(\\beta)",
                display: "inline",
                marks: ["boxed"],
                boxedVariant: "double",
              },
              { type: "text", text: "は", marks: ["boxed"], boxedVariant: "double" },
            ],
          },
        ])}
        profile="teacher"
      />,
    );
    const previewHtml = html.split('<div class="print-measure-layer"')[0] ?? html;

    expect(previewHtml).toContain('data-boxed-run-id="print_boxed_inline_run-boxed-run-0"');
    expect(previewHtml.match(/data-boxed-run-height-target="true"/g)).toHaveLength(3);
    expect(previewHtml.match(/data-boxed-run-connect-right="true"/g)).toHaveLength(2);
    expect(previewHtml.match(/data-boxed-run-connect-left="true"/g)).toHaveLength(2);
    expect(previewHtml).toContain('data-sigma-doc-boxed-variant="double"');
  });

  // The running region uses the body's static renderer (no `.print-*`), while the page body keeps
  // the print family — that split is what proves `PrintableRichBlock` survived as a thin wrapper.
  it("renders running headers with the body renderer and keeps the print family in the page body", () => {
    const html = renderPages(
      <PrintPreview
        document={documentWithColumns(1, [
          paragraph("header_parity_body", "本文"),
        ], {
          preset: "A4",
          orientation: "portrait",
          pageSize: { widthMm: 210, heightMm: 297 },
          marginsMm: { top: 22, right: 17, bottom: 18, left: 17 },
          flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
          header: {
            enabled: true,
            heightMm: 14,
            offsetMm: 4,
            showOnFirstPage: true,
            blocks: [
              {
                type: "paragraph",
                id: "header_paragraph",
                align: "center",
                children: [
                  { type: "text", text: "{title} " },
                  {
                    type: "text",
                    text: "重要",
                    marks: ["boxed"],
                    boxedVariant: "thick",
                    boxedTone: "blue",
                  },
                  { type: "text", text: "\n{page} / {total}", marks: ["bold"] },
                ],
              },
              {
                type: "paragraph",
                id: "header_empty",
                children: [],
              },
              {
                type: "list",
                id: "header_list",
                listType: "bullet",
                items: [{
                  type: "listItem",
                  id: "header_item",
                  children: [
                    { type: "text", text: "式 " },
                    {
                      type: "mathInline",
                      id: "header_math",
                      tex: "x^2",
                      display: "inline",
                      marks: ["boxed"],
                      boxedVariant: "double",
                    },
                  ],
                }],
              },
            ],
          },
        })}
        profile="teacher"
      />,
    );
    const previewHtml = html.split('<div class="print-measure-layer"')[0] ?? html;
    const emptyParagraphStart = previewHtml.indexOf('data-sigma-doc-id="header_empty"');
    const emptyParagraphHtml = previewHtml.slice(emptyParagraphStart, previewHtml.indexOf("</p>", emptyParagraphStart));

    expect(emptyParagraphStart).toBeGreaterThan(-1);
    expect(previewHtml).toContain('class="page-running-region header free"');
    expect(previewHtml).toContain('class="page-running-text-layer text-flow-shell"');
    expect(previewHtml).toContain('class="text-flow-editor"');
    expect(previewHtml).toContain('data-sigma-doc-id="header_paragraph" style="text-align: center;"');
    expect(previewHtml).toContain("段組み改ページ検証");
    expect(previewHtml).toContain("1 / 1");
    expect(previewHtml).toContain("<br");
    expect(previewHtml).toContain("<strong>");
    expect(previewHtml).toContain('data-sigma-doc-boxed-variant="thick"');
    expect(previewHtml).toContain('data-sigma-doc-boxed-tone="blue"');
    expect(previewHtml).toContain('data-sigma-doc-id="header_list"');
    // The page body still gets the print family from `PrintableRichBlock`.
    expect(previewHtml).toContain('data-sigma-doc-id="header_parity_body" class="print-paragraph"');
    expect(previewHtml).toContain('data-sigma-doc-id="header_item"');
    expect(previewHtml).toContain('data-sigma-doc-boxed-variant="double"');
    expect(previewHtml).toContain("math-preview-inline");
    expect(emptyParagraphHtml).toContain("<br");
  });

  it("renders notebook box blocks with the shared print frame metadata", () => {
    const note = createBoxBlock("tcolorbox-note", "", {
      id: "print_note_box",
      bodyId: "print_note_body",
    });
    const html = renderToStaticMarkup(
      <PrintPreview document={documentWithColumns(1, [note])} profile="teacher" />,
    );

    expect(html).toContain('class="print-box-block box-frame box-frame--notebook-rules box-frame--title-position-l"');
    expect(html).toContain('data-box-style="tcolorbox-note"');
    expect(html).toContain('data-box-notebook-rules="true"');
    expect(html).toContain("--sigma-doc-box-notebook-frame-left:20px");
    expect(html).toContain("--sigma-doc-box-notebook-frame-height:57.35px");
    expect(html).toContain("--sigma-doc-box-notebook-ring-count:1");
    expect(html).not.toContain("--sigma-doc-box-notebook-line-gap");
  });
});

describe("PrintPreview page overlays", () => {
  /** 2 ページの教材に、1 ページ目と 2 ページ目にまたがる矢印を置く。 */
  function twoPageDocumentWithArrow(): SigmaDocument {
    const pageHeightPx = 100 * MM_TO_PX;
    return {
      ...document,
      content: [
        { type: "paragraph", id: "first_page", children: [{ type: "text", text: "1 ページ目" }] },
        { type: "paragraph", id: "second_page", pagination: { break: true }, children: [{ type: "text", text: "2 ページ目" }] },
      ],
      pageLayout: {
        preset: "custom",
        orientation: "portrait",
        pageSize: { widthMm: 100, heightMm: 100 },
        marginsMm: { top: 10, right: 10, bottom: 10, left: 10 },
        flow: { type: "columns", columnCount: 1, columnGapMm: 0 },
        overlay: {
          overlaySnapshot: {
            version: 1,
            assets: {},
            shapes: [{
              id: "shape_arrow",
              type: "line",
              x: 50,
              y: pageHeightPx - 40,
              rotation: 0,
              props: {
                kind: "polyline",
                points: [{ x: 0, y: 0 }, { x: 0, y: 200 }],
                closed: false,
                arrowheadEnd: "triangle",
                color: "#123456",
                dash: "solid",
                size: "m",
              },
            }],
          },
        },
      },
    } as unknown as SigmaDocument;
  }

  const html = renderToStaticMarkup(<PrintPreview document={twoPageDocumentWithArrow()} profile="student" />);
  const overlays = [...html.matchAll(/<div class="print-page-overlay-layer foreground">(.*?)<\/svg>/g)].map((match) => match[1]);

  it("moves the shapes to each page instead of shifting the viewBox, which WebKit ignores inside foreignObject", () => {
    expect(overlays).toHaveLength(2);
    const startY = overlays.map((svg) => {
      expect(svg).toMatch(/<svg [^>]*viewBox="0 0 /);
      return Number(svg.match(/<polyline points="50,(-?[\d.]+) /)?.[1]);
    });
    expect(startY[0]).toBeCloseTo(100 * MM_TO_PX - 40, 3);
    // 2 ページ目では、同じ矢印がページの上端より上から始まる。
    expect(startY[1]).toBeLessThan(0);
  });

  it("gives the shapes different ids on each page, so a reference never points into another drawing", () => {
    const ids = overlays.map((svg) => svg.match(/<marker id="([^"]+)"/)?.[1]);
    const references = overlays.map((svg) => svg.match(/marker-end="url\(#([^)]+)\)"/)?.[1]);
    expect(ids[0]).toBeTruthy();
    expect(ids[0]).not.toBe(ids[1]);
    expect(references).toEqual(ids);
    // 流す形の HTML は前置きなしの id を使うので、それとも重ならない。
    expect(ids[0]).not.toMatch(/^[a-zA-Z]+-shape_arrow-end$/);
  });
});

describe("PrintPreview page number start", () => {
  const footerLayout = (pageNumberStart?: number, region: Record<string, unknown> = {}): NonNullable<SigmaDocument["pageLayout"]> => ({
    preset: "A4",
    orientation: "portrait",
    pageSize: { widthMm: 210, heightMm: 297 },
    marginsMm: { top: 18, right: 17, bottom: 22, left: 17 },
    flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
    footer: {
      enabled: true,
      heightMm: 10,
      offsetMm: 5,
      showOnFirstPage: true,
      blocks: [{ type: "paragraph", id: "footer_numbers", align: "center", children: [{ type: "text", text: "{page}/{total}" }] }],
      ...region,
    },
    ...(pageNumberStart === undefined ? {} : { pageNumberStart }),
  });
  const fivePages = [
    paragraph("start_p1", "表紙"),
    ...[2, 3, 4, 5].map((page) => paragraph(`start_p${page}`, `${page}ページ目`, { pagination: { break: true } })),
  ];
  const footerTexts = (html: string) => {
    const preview = html.split('<div class="print-measure-layer"')[0] ?? html;
    return Array.from(preview.matchAll(/data-sigma-doc-id="footer_numbers"[^>]*>([^<]*)</g), (match) => match[1]);
  };

  it("numbers the footer 1/5 .. 5/5 by default", () => {
    const html = renderPages(<PrintPreview document={documentWithColumns(1, fivePages, footerLayout())} profile="teacher" />);

    expect(footerTexts(html)).toEqual(["1/5", "2/5", "3/5", "4/5", "5/5"]);
  });

  it("starts a cover page at 0 and makes the total the last page's number", () => {
    const html = renderPages(<PrintPreview document={documentWithColumns(1, fivePages, footerLayout(0))} profile="teacher" />);

    expect(footerTexts(html)).toEqual(["0/4", "1/4", "2/4", "3/4", "4/4"]);
  });

  it("keeps which pages show the footer on the physical pages", () => {
    // 「先頭ページのみ」は組版上の 1 ページ目。表示上の番号が 0 でも 1 でも、その 1 枚だけに出る。
    const html = renderPages(
      <PrintPreview document={documentWithColumns(1, fivePages, footerLayout(0, { showOnLaterPages: false }))} profile="teacher" />,
    );
    expect(footerTexts(html)).toEqual(["0/4"]);

    // 「出さないページ」と「そのページだけの中身」も組版上の番号 (2 枚目 = 表示上の 1) で引く。
    const exceptions = renderPages(
      <PrintPreview
        document={documentWithColumns(1, fivePages, footerLayout(0, {
          hiddenPages: [3],
          pageContents: [{ page: 2, blocks: [{ type: "paragraph", id: "footer_numbers", children: [{ type: "text", text: "p{page}" }] }] }],
        }))}
        profile="teacher"
      />,
    );
    expect(footerTexts(exceptions)).toEqual(["0/4", "p1", "3/4", "4/4"]);
  });
});

describe("PrintPreviewPageNavigator", () => {
  it("renders a selectable paper-like page list with the active page marked", () => {
    const html = renderPages(
      <PrintPreviewPageNavigator
        document={documentWithColumns(1, [
          paragraph("nav_page_1", "1ページ目"),
          paragraph("nav_page_2", "2ページ目", { pagination: { break: true } }),
        ])}
        activePageNumber={2}
        onPageSelect={() => undefined}
      />,
    );
    const previewHtml = html.split('<div class="print-measure-layer"')[0] ?? html;

    expect(html).toContain('data-print-page-navigator="true"');
    expect(html).toContain('data-print-preview-page-count="2"');
    expect(previewHtml.match(/class="print-preview-page-nav-item/g) ?? []).toHaveLength(2);
    expect(previewHtml).toContain('aria-label="ページ 2 / 2"');
    expect(previewHtml).toContain('aria-current="page"');
    expect(previewHtml).toContain('class="print-preview-page-nav-paper-selection"');
    expect(previewHtml).toContain('class="print-preview-page-nav-label">-2-</span>');
    expect(previewHtml).not.toContain("print-preview-page-nav-number");
    expect(previewHtml).toContain('data-sigma-doc-id="nav_page_1"');
    expect(previewHtml).toContain('data-sigma-doc-id="nav_page_2"');
  });
});

describe("PrintPreview custom frames", () => {
  it("draws a custom problem frame through the print surface", () => {
    const custom = {
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="50" viewBox="0 0 80 50"><rect x="1" y="1" width="78" height="48" fill="none" stroke="#123456"/></svg>',
      width: 80,
      height: 50,
      slice: 12,
      borderPx: 20,
      paddingPx: 10,
    };
    const html = renderPages(
      <PrintPreview
        document={documentWithColumns(1, [
          {
            type: "problem",
            id: "problem_custom_frame_print",
            tags: [],
            numbering: { enabled: false },
            lead: [],
            prompt: [richParagraph("custom_frame_prompt", "自作枠の問題文")],
            solution: [],
            hints: [],
            frame: { enabled: true, styleId: "custom", custom },
          },
        ])}
        profile="teacher"
      />,
    );
    const previewHtml = renderedPreviewHtml(html);

    expect(previewHtml).toContain("problem-frame--custom");
    expect(previewHtml).toContain("--custom-frame-border: 20px");
    expect(previewHtml).toContain("--custom-frame-padding: 10px");
    expect(previewHtml).toContain("--custom-frame-image-closed: url(&quot;data:image/svg+xml,%3Csvg");
  });

  it("draws a box's own frame as the same nine-slice drawing", () => {
    const custom = {
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="50" viewBox="0 0 80 50"><rect x="1" y="1" width="78" height="48" fill="none" stroke="#123456"/></svg>',
      width: 80,
      height: 50,
      slice: 12,
      borderPx: 20,
      paddingPx: 10,
    };
    const box = setBoxCustomFrame(createBoxBlock("tcolorbox", "定理", { id: "box_custom_print" }), custom);
    const whole = renderToStaticMarkup(<PrintBoxBlock block={box} columnGapMm={8} />);
    expect(whole).toContain("box-frame--custom");
    expect(whole).not.toContain("box-frame--title-band");
    expect(whole).toContain("--custom-frame-border:20px");
    expect(whole).toContain("--sigma-doc-box-padding-top:10px");
    expect(whole).toContain("--custom-frame-image-open-top:url(&quot;data:image/svg+xml,%3Csvg");
    expect(whole).toContain('class="print-box-title"');
  });

  it("derives {title} in running headers from the first heading when metadata.title is still the untitled placeholder", () => {
    const untitled = documentWithColumns(1, [
      {
        type: "heading",
        id: "h_derived_title",
        level: 1,
        children: [{ type: "text", text: "微分の定義と接線の方程式" }],
      },
      paragraph("p_body", "本文"),
    ], {
      preset: "A4",
      orientation: "portrait",
      pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 20, right: 20, bottom: 20, left: 20 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
      header: {
        enabled: true,
        heightMm: 6,
        offsetMm: 9,
        showOnFirstPage: true,
        blocks: [{
          type: "paragraph",
          id: "header_derived_title",
          align: "right",
          children: [{ type: "text", text: "{title}" }],
        }],
      },
    });
    untitled.metadata.title = "無題の教材";

    const markup = renderPages(<PrintPreview document={untitled} profile="student" />);
    expect(markup).toContain("微分の定義と接線の方程式");
    expect(markup).not.toContain("無題の教材");
  });
});

function documentWithColumns(
  columnCount: number,
  content: SigmaBlock[],
  pageLayout?: SigmaDocument["pageLayout"],
): SigmaDocument {
  return {
    ...document,
    docId: `doc_print_preview_columns_${columnCount}`,
    metadata: {
      title: "段組み改ページ検証",
    },
    content,
    pageLayout: pageLayout ?? {
      preset: "A4",
      orientation: "portrait",
      pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 18, right: 17, bottom: 18, left: 17 },
      flow: { type: "columns", columnCount, columnGapMm: 8 },
    },
  };
}

function paragraph(
  id: string,
  text: string,
  options: Pick<SigmaBlock, "pagination"> = {},
): SigmaBlock {
  return {
    type: "paragraph",
    id,
    pagination: options.pagination,
    children: [{ type: "text", text }],
  };
}

function richParagraph(id: string, text: string) {
  return {
    type: "paragraph" as const,
    id,
    children: [{ type: "text" as const, text }],
  };
}

/** ブラウザと同じく、計測の後のページまで描いた HTML。大きさの無い DOM なので、改ページは手動の区切りだけになる。 */
function renderPages(element: ReactElement): string {
  const host = window.document.createElement("div");
  window.document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(element));
  cleanups.push(() => act(() => root.unmount()));
  return renderedPreviewHtml(host.innerHTML);
}

function renderedPreviewHtml(html: string): string {
  return html.split('<div class="print-measure-layer"')[0] ?? html;
}
