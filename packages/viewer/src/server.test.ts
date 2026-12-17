// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  SigmaDocParseError,
  renderSigmaDocHtml,
  type OverlayShape,
  type SigmaDocument,
} from "./server";

/**
 * `renderSigmaDocHtml` は静的書き出し (Next の `output: "export"` など) のビルド中に Node で呼ばれる。
 * この検査は DOM の無い環境で走らせ、JavaScript なしで読める中身が HTML 文字列にそろうことを確かめる。
 */
describe("renderSigmaDocHtml (Node, no DOM)", () => {
  it("runs without a DOM", () => {
    expect(typeof (globalThis as { document?: unknown }).document).toBe("undefined");
    expect(typeof (globalThis as { window?: unknown }).window).toBe("undefined");
  });

  it("renders body text, math with its TeX source, and problem areas as plain HTML", () => {
    const { html, errors, omittedShapeIds } = renderSigmaDocHtml(createFlowDocument());

    expect(errors).toEqual([]);
    expect(omittedShapeIds).toEqual(["shape_page_note"]);
    expect(html.startsWith("<section")).toBe(true);
    expect(html).toContain('data-sigma-viewer-layout="flow"');
    expect(html).toContain('data-sigma-viewer-state="ready"');
    expect(html).not.toContain("文書を準備しています");
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toContain("contenteditable");
    // 紙面の器 (ページ・縮小) を使わない。
    expect(html).not.toContain("print-page");

    expect(html).toMatch(/<h1\b[^>]*>[\s\S]*FLOW_HEADING/);
    expect(html).toContain("FLOW_PARAGRAPH");
    expect(html).toMatch(/<ul\b[\s\S]*FLOW_ITEM_ONE[\s\S]*FLOW_ITEM_TWO[\s\S]*<\/ul>/);

    // 数式はビルド時に組まれた HTML と、検索・読み上げ用の元の TeX の両方。
    expect(html).toContain("ML__");
    expect(html).toContain(String.raw`\(x^2+1\)`);
    expect(html).toContain("data-sigma-math-source");

    // 問題文 → コメント → 解答。領域の前に区切りの文字が入る。
    const text = visibleText(html);
    expect(text.indexOf("FLOW_PROMPT")).toBeGreaterThan(-1);
    expect(text.indexOf("FLOW_PROMPT")).toBeLessThan(text.indexOf("コメント"));
    expect(text.indexOf("コメント")).toBeLessThan(text.indexOf("FLOW_HINT"));
    expect(text.indexOf("FLOW_HINT")).toBeLessThan(text.indexOf("解答"));
    expect(text.indexOf("解答")).toBeLessThan(text.indexOf("FLOW_SOLUTION"));
    expect(html).toContain('data-problem-area-label="solution"');
    expect(html).not.toContain("AUTHOR_ONLY_COMMENT");
  });

  it("puts paragraph-anchored figures in the flow as inline SVG, with their attached labels", () => {
    const { html } = renderSigmaDocHtml(createFlowDocument());

    const figures = html.match(/<figure\b[^>]*data-sigma-doc-flow-figure="[^"]*"[^>]*>[\s\S]*?<\/figure>/g) ?? [];
    expect(figures).toHaveLength(2);

    const [graphFigure, tableFigure] = figures;
    // 中身の無い段落 (図の置き場) は図に置き換わる。
    expect(graphFigure).toContain('data-sigma-doc-flow-figure="p_graph_slot"');
    expect(html).not.toContain('data-id="p_graph_slot"');
    expect(graphFigure).toMatch(/<svg\b[^>]*xmlns="http:\/\/www.w3.org\/2000\/svg"/);
    expect(graphFigure).toContain('aria-label="y = x^{2}"');
    // グラフに固定したラベルは、グラフと同じ図に入る。
    expect(graphFigure).toContain("FLOW_GRAPH_LABEL");
    expect(graphFigure).toMatch(/--sigma-doc-flow-figure-width:\s*\d+px/);

    // 文字のある段落に固定した表は、段落のあとに置く。
    expect(tableFigure).toContain('data-sigma-doc-flow-figure="p_table_host"');
    expect(tableFigure).toContain("FLOW_TABLE_CELL");
    expect(html.indexOf("FLOW_TABLE_HOST")).toBeLessThan(html.indexOf("FLOW_TABLE_CELL"));

    // ページに固定した図形は流れに置けないので入れず、omittedShapeIds で知らせる。
    expect(html).not.toContain("FLOW_PAGE_NOTE");
  });

  it("marks a circled list for the shared ①〜㊿ counter style, numbering on past ㊿", () => {
    const document = createFlowDocument();
    const { html, errors } = renderSigmaDocHtml({
      ...document,
      content: [...document.content, {
        type: "list", id: "circled_list", listType: "ordered", markerStyle: "circled", start: 50,
        items: [
          { type: "listItem", id: "circled_50", children: [{ type: "text", text: "CIRCLED_FIFTY" }] },
          { type: "listItem", id: "circled_51", children: [{ type: "text", text: "CIRCLED_FIFTY_ONE" }] },
        ],
      }],
    });

    expect(errors).toEqual([]);
    // 番号は styles.css が読む document-surface.css の @counter-style が描く (51 以降は丸の無い数字)。
    expect(html).toMatch(/<ol\b[^>]*start="50"[^>]*data-list-marker="circled"|<ol\b[^>]*data-list-marker="circled"[^>]*start="50"/);
    expect(html).toMatch(/CIRCLED_FIFTY[\s\S]*CIRCLED_FIFTY_ONE/);
  });

  it("follows visibleParts and the area label options", () => {
    const problemOnly = renderSigmaDocHtml(createFlowDocument(), { visibleParts: ["problem"] });
    expect(problemOnly.html).toContain("FLOW_PROMPT");
    expect(problemOnly.html).not.toContain("FLOW_HINT");
    expect(problemOnly.html).not.toContain("FLOW_SOLUTION");
    expect(problemOnly.html).not.toContain("data-problem-area-label");

    const withoutLabels = renderSigmaDocHtml(createFlowDocument(), { areaLabels: false });
    expect(withoutLabels.html).toContain("FLOW_SOLUTION");
    expect(withoutLabels.html).not.toContain("data-problem-area-label");

    const custom = renderSigmaDocHtml(createFlowDocument(), { areaLabels: { solution: "CUSTOM_SOLUTION_LABEL" } });
    expect(custom.html).toContain("CUSTOM_SOLUTION_LABEL");
    expect(visibleText(custom.html)).toContain("コメント");

    const english = renderSigmaDocHtml(createFlowDocument(), { locale: "en" });
    expect(english.html).not.toContain(">解答<");

    const classed = renderSigmaDocHtml(createFlowDocument(), { className: "site-material" });
    expect(classed.html).toMatch(/^<section class="sigma-viewer sigma-viewer--flow site-material"/);
  });

  it("leaves no value hidden by \\phantom or a transparent color in the problem-only HTML", () => {
    const hidden = String.raw`\phantom{\answer}`;
    const document = createFlowDocument();
    document.metadata.texPreamble = String.raw`\newcommand{\answer}{7319042}`;
    const formulas = [
      String.raw`x=${hidden}`,
      String.raw`1,2,\dots,${hidden}`,
      String.raw`\fbox{x}=${hidden}`,
      String.raw`x=\hphantom{\answer}\vphantom{\answer}`,
      String.raw`x=\textcolor{transparent}{\answer}`,
      String.raw`{\rm P}=\phantom{\frac{\answer}{\sqrt{\answer}}}`,
    ];
    const problem = document.content.find((block) => block.type === "problem");
    if (problem?.type !== "problem") throw new Error("fixture problem is missing");
    problem.prompt.push({
      type: "paragraph",
      id: "p_prompt_hidden",
      children: formulas.map((tex, index) => ({ type: "mathInline" as const, id: `m_hidden_${index}`, tex, display: "inline" as const })),
    });
    problem.solution.push({ type: "paragraph", id: "p_solution_answer", children: [{ type: "mathInline", id: "m_answer", tex: String.raw`\answer`, display: "inline" }] });
    const shapes = document.pageLayout!.overlay!.overlaySnapshot!.shapes;
    const graph = shapes.find((shape) => shape.id === "shape_graph");
    const label = shapes.find((shape) => shape.id === "shape_graph_label");
    const table = shapes.find((shape) => shape.id === "shape_table");
    if (!graph || label?.type !== "text" || table?.type !== "tableShape") throw new Error("fixture figures are missing");
    // 「問題だけ」に残るのは問題の中だけなので、図を問題文の段落に固定し直す。
    graph.anchor = { type: "block", blockId: "p_prompt", dx: 40, dy: 8 };
    table.anchor = { type: "block", blockId: "p_prompt_hidden", dy: 40 };
    label.props.blocks = [{ type: "paragraph", id: "shape_graph_label_p", children: [{ type: "mathInline", id: "m_label_hidden", tex: String.raw`y=${hidden}`, display: "inline" }] }];
    table.props.table.cells[1]!.content = [{ type: "paragraph", id: "cell_0_1_p", children: [{ type: "mathInline", id: "m_cell_hidden", tex: String.raw`z=${hidden}`, display: "inline" }] }];

    const problemOnly = renderSigmaDocHtml(document, { visibleParts: ["problem"] }).html;
    expect(problemOnly).not.toContain("7319042");
    // 式は描かれ (MathLive と、MathLive が描けない式の KaTeX)、元の TeX も残る。
    expect(problemOnly).toContain('class="katex"');
    for (const tex of formulas) expect(problemOnly).toContain(`data-tex="${tex.replaceAll("&", "&amp;")}"`);
    expect(problemOnly).toMatch(/data-sigma-doc-flow-figure="p_prompt"[\s\S]*y=\\phantom\{\\answer\}/);
    expect(problemOnly).toMatch(/data-sigma-doc-flow-figure="p_prompt_hidden"[\s\S]*z=\\phantom\{\\answer\}/);

    // 解答を出せば、値は解答の式にだけ出る。
    const all = renderSigmaDocHtml(document).html;
    expect(all.match(/7319042/g)).toHaveLength(1);
  });

  it("draws a chart from its source table even when the table is fixed to another paragraph", () => {
    // 表を更新したあとの教材。グラフの dataSnapshot は更新前の集計のまま残っている。
    const document = createFlowDocument();
    const snapshot = document.pageLayout!.overlay!.overlaySnapshot!;
    const table = snapshot.shapes.find((shape) => shape.id === "shape_table");
    if (table?.type !== "tableShape") throw new Error("fixture table is missing");
    table.props.table.cells[0]!.content = [{ type: "paragraph", id: "cell_0_0_p", children: [{ type: "text", text: "FLOW_TABLE_UPDATED" }] }];
    snapshot.shapes.push({
      id: "shape_chart",
      type: "chartShape",
      x: 0,
      y: 0,
      rotation: 0,
      anchor: { type: "block", blockId: "p_intro", dx: 20, dy: 24 },
      props: {
        w: 320,
        h: 200,
        spec: { version: 1, kind: "bar", orientation: "columns", headerRow: false, labelColumn: true, legend: false, seriesColors: {} },
        sourceTableShapeId: "shape_table",
        dataSnapshot: { labels: ["FLOW_CHART_STALE"], series: [{ id: "column_1", name: "", values: [7] }] },
      },
    } as OverlayShape);

    const { html } = renderSigmaDocHtml(document);
    const chartFigure = html.match(/<figure\b[^>]*data-sigma-doc-flow-figure="p_intro"[^>]*>[\s\S]*?<\/figure>/)?.[0] ?? "";
    expect(chartFigure).toContain("chart-shape-svg");
    expect(chartFigure).toContain("FLOW_TABLE_UPDATED");
    expect(html).not.toContain("FLOW_CHART_STALE");
  });

  it("does not change the input document", () => {
    const document = createFlowDocument();
    const before = structuredClone(document);
    renderSigmaDocHtml(document);
    expect(document).toEqual(before);
  });

  it("throws SigmaDocParseError for a document it cannot read", () => {
    const invalid = { ...createFlowDocument(), version: "999.0" };
    expect(() => renderSigmaDocHtml(invalid)).toThrow(SigmaDocParseError);
  });

  it("reports unsupported image assets and draws a placeholder instead", () => {
    const document = createFlowDocument();
    const snapshot = document.pageLayout!.overlay!.overlaySnapshot!;
    snapshot.shapes.push({
      id: "shape_remote_image",
      type: "image",
      x: 0,
      y: 0,
      anchor: { type: "block", blockId: "p_table_host", dy: 0 },
      props: { assetId: "asset_remote", w: 120, h: 80 },
    } as OverlayShape);
    snapshot.assets = {
      ...snapshot.assets,
      asset_remote: {
        id: "asset_remote",
        type: "image",
        props: {
          w: 120,
          h: 80,
          name: "remote.png",
          isAnimated: false,
          mimeType: "image/png",
          src: "https://example.com/remote.png",
          fileSize: 1024,
        },
      },
    };

    const { html, errors } = renderSigmaDocHtml(document);
    expect(errors).toEqual([expect.objectContaining({ code: "unsupported-asset", assetId: "asset_remote" })]);
    expect(html).not.toContain("https://example.com/remote.png");
    expect(html).toMatch(/<figure\b[^>]*data-sigma-doc-flow-figure="p_table_host"[\s\S]*?data:image\/svg\+xml,/);
  });
});

function visibleText(html: string): string {
  return html
    .replace(/<span[^>]*data-sigma-math-source[^>]*>[\s\S]*?<\/span>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
}

function createFlowDocument(): SigmaDocument {
  const shapes: OverlayShape[] = [
    {
      id: "shape_graph",
      type: "graph2dShape",
      x: 0,
      y: 0,
      rotation: 0,
      anchor: { type: "block", blockId: "p_graph_slot", dx: 40, dy: 8 },
      props: {
        boundsMode: "plot",
        w: 240,
        h: 180,
        spec: {
          kind: "cartesian",
          title: "",
          width: 240,
          height: 180,
          viewBox: { xMin: "-2", xMax: "2", yMin: "-1", yMax: "4" },
          axes: { grid: false, showX: true, showY: true, showTicks: true, xTickStep: "1", yTickStep: "1" },
          curves: [{ id: "curve_parabola", expr: "x^2", mode: "yOfX", color: "#111111" }],
        },
      },
    } as OverlayShape,
    {
      id: "shape_graph_label",
      type: "text",
      x: 0,
      y: 0,
      rotation: 0,
      anchor: { type: "shape", shapeId: "shape_graph", rx: 1, ry: 0, dx: -40, dy: 0 },
      props: {
        w: 120,
        h: 19,
        color: "#111111",
        size: "s",
        blocks: [{ type: "paragraph", id: "shape_graph_label_p", children: [{ type: "text", text: "FLOW_GRAPH_LABEL" }] }],
      },
    },
    {
      id: "shape_table",
      type: "tableShape",
      x: 0,
      y: 0,
      rotation: 0,
      anchor: { type: "block", blockId: "p_table_host", dy: 40 },
      props: {
        w: 200,
        h: 60,
        table: {
          version: 1,
          kind: "plain",
          columns: [{ id: "column_0", width: { mode: "auto" } }, { id: "column_1", width: { mode: "auto" } }],
          rows: [{ id: "row_0", height: { mode: "auto" } }],
          cells: [
            { id: "cell_0_0", rowId: "row_0", columnId: "column_0", content: [{ type: "paragraph", id: "cell_0_0_p", children: [{ type: "text", text: "FLOW_TABLE_CELL" }] }] },
            { id: "cell_0_1", rowId: "row_0", columnId: "column_1", content: [{ type: "paragraph", id: "cell_0_1_p", children: [{ type: "text", text: "42" }] }] },
          ],
          grid: { borderColor: "#111827", borderWidth: 1 },
          defaultCellStyle: {},
        },
      },
    } as OverlayShape,
    {
      id: "shape_page_note",
      type: "text",
      x: 400,
      y: 600,
      rotation: 0,
      anchor: { type: "page" },
      props: {
        w: 120,
        h: 19,
        color: "#111111",
        size: "s",
        blocks: [{ type: "paragraph", id: "shape_page_note_p", children: [{ type: "text", text: "FLOW_PAGE_NOTE" }] }],
      },
    },
  ];

  return {
    version: "2.0",
    docId: "doc_flow_test",
    metadata: { title: "Flow test" },
    content: [
      { type: "heading", id: "h_title", level: 1, children: [{ type: "text", text: "FLOW_HEADING" }] },
      {
        type: "paragraph",
        id: "p_intro",
        children: [
          { type: "text", text: "FLOW_PARAGRAPH " },
          { type: "mathInline", id: "m_intro", tex: "x^2+1", display: "inline" },
        ],
      },
      {
        type: "list",
        id: "list_points",
        listType: "bullet",
        items: [
          { type: "listItem", id: "li_one", children: [{ type: "text", text: "FLOW_ITEM_ONE" }] },
          { type: "listItem", id: "li_two", children: [{ type: "text", text: "FLOW_ITEM_TWO" }] },
        ],
      },
      { type: "paragraph", id: "p_graph_slot", children: [] },
      { type: "paragraph", id: "p_table_host", children: [{ type: "text", text: "FLOW_TABLE_HOST" }] },
      {
        type: "problem",
        id: "problem_flow",
        tags: [],
        lead: [],
        prompt: [{ type: "paragraph", id: "p_prompt", children: [{ type: "text", text: "FLOW_PROMPT" }] }],
        hints: [{ type: "paragraph", id: "p_hint", children: [{ type: "text", text: "FLOW_HINT" }] }],
        solution: [{ type: "paragraph", id: "p_solution", children: [{ type: "text", text: "FLOW_SOLUTION" }] }],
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
      overlay: { overlaySnapshot: { version: 1, shapes, assets: {} } },
    },
    comments: [{
      id: "comment_author_only",
      anchor: { type: "block", blockId: "p_prompt", quote: "FLOW_PROMPT" },
      messages: [{
        id: "comment_message_author_only",
        authorName: "Author",
        body: [{ type: "text", text: "AUTHOR_ONLY_COMMENT" }],
        createdAt: "2026-07-20T00:00:00.000Z",
      }],
      createdAt: "2026-07-20T00:00:00.000Z",
    }],
  } as SigmaDocument;
}
