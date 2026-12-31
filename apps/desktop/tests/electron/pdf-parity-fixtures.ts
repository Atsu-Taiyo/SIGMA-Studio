import { CHEMISTRY } from "../helpers/chemistry";
import { structureSamples } from "./chemical-structure-fixtures";
import { createCanvas } from "@napi-rs/canvas";
import { createGraph3DSpecPreset, createSolidEdgeDash, getGraph3DPreviewSourceHash, GRAPH_BOUNDS_MODE } from "@/features/drawing";
import type { InlineNode, OverlayAsset, OverlayShape, ParagraphNode, SigmaDocument } from "@/features/document";
import { createGraph2DSpecPreset, fitGraphViewBoxToSquareUnits, getGraphPlotBox } from "@/lib/graph2d";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";
import { a4MixedMaterial, ADDED_FONT_FAMILY } from "./pdf-output-regression.fixture";
import { BENCHMARK_TIKZ, pdfBenchmarkFixture } from "./pdf-export-benchmark.fixture";

const outputProfiles: SigmaDocument["outputProfiles"] = {
  student: { showSolutions: false },
  teacher: { showSolutions: true },
  answerBook: { showSolutions: true, onlySolutions: true },
};

const text = (value: string, extra: Partial<Extract<InlineNode, { type: "text" }>> = {}): InlineNode => ({
  type: "text",
  text: value,
  ...extra,
});
const math = (id: string, tex: string, fontSize?: number): InlineNode => ({
  type: "mathInline",
  id,
  tex,
  display: "inline",
  ...(fontSize ? { fontSize } : {}),
});
const paragraph = (id: string, children: InlineNode[], extra: Partial<ParagraphNode> = {}): ParagraphNode => ({
  type: "paragraph",
  id,
  children,
  ...extra,
});

function deterministicPreviewPng(width: number, height: number, accent: string): string {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#f8fafc";
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 2;
  ctx.strokeRect(4, 4, width - 8, height - 8);
  // Deterministic 3D-like wireframe & shading so both editor and PDF show identical bitmap
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.ellipse(width / 2, height * 0.62, width * 0.3, height * 0.14, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(width * 0.2, height * 0.62);
  ctx.lineTo(width / 2, height * 0.18);
  ctx.lineTo(width * 0.8, height * 0.62);
  ctx.stroke();
  return canvas.toDataURL("image/png");
}

/** 1. Short material (2 pages, A4 portrait): reuses the regression mixed worksheet. */
export function shortParityMaterial(): SigmaDocument {
  return a4MixedMaterial();
}

/**
 * 2. Rich material (2 pages, A4 portrait): covers figures, 2D function graph, 3D solid
 * (both vector solid geo and graph3dShape), table, header, footer, math, and an added font.
 */
export function richParityMaterial(): SigmaDocument {
  const tShape = createTranslator("ja", "shape");
  const graph3dSpec = createGraph3DSpecPreset("revolution", buildGraph3DPresetNames(tShape));
  const graph3dPreviewSrc = deterministicPreviewPng(240, 170, "#0284c7");
  const graph3dHash = getGraph3DPreviewSourceHash(graph3dSpec);
  const figurePng = deterministicPreviewPng(200, 110, "#e11d48");

  const baseGraphSpec = {
    ...createGraph2DSpecPreset("quadratic"),
    title: "",
    width: 240,
    height: 170,
    showFormulaLabels: false,
  };
  const plotBox = getGraphPlotBox(baseGraphSpec);
  const plotW = Math.max(64, baseGraphSpec.width - plotBox.left - plotBox.right);
  const plotH = Math.max(48, baseGraphSpec.height - plotBox.top - plotBox.bottom);
  const graph2d: OverlayShape = {
    id: "rich_graph2d",
    type: "graph2dShape",
    x: 0,
    y: 0,
    anchor: { type: "block", blockId: "rich_graphs_anchor", dx: 0, dy: 28 },
    props: {
      boundsMode: GRAPH_BOUNDS_MODE,
      w: plotW,
      h: plotH,
      spec: fitGraphViewBoxToSquareUnits(baseGraphSpec, plotW, plotH),
    },
  };

  const shapes: OverlayShape[] = [
    graph2d,
    {
      id: "rich_graph3d",
      type: "graph3dShape",
      x: 0,
      y: 0,
      anchor: { type: "block", blockId: "rich_graphs_anchor", dx: 270, dy: 28 },
      props: {
        w: 220,
        h: 155,
        spec: graph3dSpec,
        previewAssetId: "graph3d_preview",
        previewSourceHash: graph3dHash,
      },
    },
    {
      id: "rich_solid_prism",
      type: "geo",
      x: 0,
      y: 0,
      anchor: { type: "block", blockId: "rich_shapes_anchor", dx: 0, dy: 28 },
      props: {
        w: 110,
        h: 100,
        geo: "prism",
        baseSides: 4,
        fill: "none",
        color: "#0f172a",
        labelColor: "#0f172a",
        dash: "solid",
        size: "m",
        solidEdgeDash: createSolidEdgeDash({ geo: "prism", baseSides: 4 }, "solid"),
      },
    },
    {
      id: "rich_figure_png",
      type: "image",
      x: 0,
      y: 0,
      anchor: { type: "block", blockId: "rich_shapes_anchor", dx: 140, dy: 28 },
      props: { assetId: "figure_png", w: 160, h: 90 },
    },
    {
      id: "rich_arrow",
      type: "arrow",
      x: 0,
      y: 0,
      anchor: { type: "block", blockId: "rich_shapes_anchor", dx: 112, dy: 52 },
      props: {
        start: { x: 0, y: 0 },
        end: { x: 24, y: 0 },
        arrowheadStart: "none",
        arrowheadEnd: "arrow",
        fill: "none",
        color: "#2563eb",
        labelColor: "#2563eb",
        dash: "solid",
        size: "m",
      },
    },
    {
      id: "rich_table",
      type: "tableShape",
      x: 0,
      y: 0,
      anchor: { type: "block", blockId: "rich_shapes_anchor", dx: 320, dy: 28 },
      props: {
        w: 210,
        h: 90,
        table: {
          version: 1,
          kind: "plain",
          columns: [0, 1, 2].map((i) => ({ id: `rc_${i}`, width: { mode: "fixed", value: 70 } })),
          rows: [0, 1, 2].map((i) => ({ id: `rr_${i}`, height: { mode: "fixed", value: 30 } })),
          cells: ["項目", "値", "単位", "半径", "3", "cm", "体積", "36π", "cm³"].map((val, i) => ({
            id: `rcell_${i}`,
            rowId: `rr_${Math.floor(i / 3)}`,
            columnId: `rc_${i % 3}`,
            content: [paragraph(`rcell_p_${i}`, [text(val)])],
          })),
          grid: { borderColor: "#334155", borderWidth: 1 },
          defaultCellStyle: { fontSize: 10 },
        },
      },
    },
  ];

  const assets: Record<string, OverlayAsset> = {
    graph3d_preview: {
      id: "graph3d_preview",
      type: "image",
      props: {
        src: graph3dPreviewSrc,
        w: 240,
        h: 170,
        mimeType: "image/png",
        name: "graph3d.png",
        fileSize: graph3dPreviewSrc.length,
        isAnimated: false,
      },
    },
    figure_png: {
      id: "figure_png",
      type: "image",
      props: {
        src: figurePng,
        w: 200,
        h: 110,
        mimeType: "image/png",
        name: "figure.png",
        fileSize: figurePng.length,
        isAnimated: false,
      },
    },
  };

  return {
    version: "2.0",
    docId: "pdf_parity_rich",
    metadata: { title: "図・グラフ・立体・表・ヘッダー検証教材", styleUnits: { fontSize: "pt" } },
    content: [
      { type: "heading", id: "rich_heading", level: 1, children: [text("関数グラフと空間図形の総合演習")] },
      paragraph("rich_added_font", [
        text("追加フォント確認："),
        text("CustomFont Parity 2026", { fontFamily: ADDED_FONT_FAMILY }),
        text("　数式："),
        math("rich_eq_1", String.raw`V=\pi\int_{0}^{2}x^2\,dx=\frac{8}{3}\pi`),
      ]),
      paragraph("rich_underline_ink", [text("下線の字形確認：条件(ii) gy", { marks: ["underline"] })]),
      paragraph("rich_graphs_anchor", [text("1. 関数グラフ（左）と回転体3Dグラフ（右）")]),
      ...Array.from({ length: 8 }, (_, i) => paragraph(`rich_spacer_a_${i}`, [text("　")])),
      paragraph("rich_shapes_anchor", [text("2. 立体図形・画像・矢印・表")]),
      ...Array.from({ length: 6 }, (_, i) => paragraph(`rich_spacer_b_${i}`, [text("　")])),
      paragraph("rich_page2_head", [
        text("第2ページ：ヘッダー・フッターと改ページ後の配置確認。"),
        math("rich_eq_2", String.raw`\sum_{k=1}^{n}k^3=\left\{\frac{n(n+1)}{2}\right\}^2`),
      ], { pagination: { break: true } }),
      paragraph("rich_page2_body", [
        text("明朝体と標準ゴシックの混在：", { fontFamily: '"Noto Serif JP", "Noto Sans Symbols", "STIX Two Math", serif' }),
        text("太字の強調", { marks: ["bold"] }),
        text("、および "),
        text("Added Font Page 2", { fontFamily: ADDED_FONT_FAMILY }),
        text("。"),
      ]),
    ],
    outputProfiles,
    pageLayout: {
      preset: "A4",
      orientation: "portrait",
      pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 22, right: 16, bottom: 22, left: 16 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
      header: {
        enabled: true,
        heightMm: 9,
        offsetMm: 7,
        showOnFirstPage: true,
        blocks: [paragraph("rich_hdr", [text("○○高校 数学科　{title}", { fontSize: 9 })])],
      },
      footer: {
        enabled: true,
        heightMm: 9,
        offsetMm: 7,
        showOnFirstPage: true,
        blocks: [paragraph("rich_ftr", [text("ページ {page} / {total}", { fontSize: 9 })])],
      },
      overlay: { overlaySnapshot: { version: 1, shapes, assets } },
    },
  };
}

/**
 * 3. Math-heavy material (4 pages, A4 2-column = 8 columns): dense inline math, nested fractions,
 * roots, sums, integrals, vectors, serif/bold text.
 */
export function mathHeavyParityMaterial(problems = 8): SigmaDocument {
  const formulas = [
    String.raw`\frac{-b\pm\sqrt{b^2-4ac}}{2a}`,
    String.raw`\int_{0}^{\pi}\sin^2 x\,dx=\frac{\pi}{2}`,
    String.raw`\sum_{k=1}^{n}\frac{1}{k(k+1)}=1-\frac{1}{n+1}`,
    String.raw`\lim_{x\to 0}\frac{\sin x}{x}=1`,
    String.raw`\frac{1+\frac{1}{x}}{1-\frac{1}{x^2}}=\frac{x}{x-1}`,
    String.raw`\vec{a}\cdot\vec{b}=|\vec{a}||\vec{b}|\cos\theta`,
  ];
  const content: SigmaDocument["content"] = [];
  for (let p = 0; p < problems; p += 1) {
    content.push({
      type: "problem",
      id: `mh_problem_${p}`,
      tags: ["数式演習"],
      ...(p > 0 ? { pagination: { break: true } } : {}),
      lead: [
        paragraph(`mh_lead_${p}`, [
          text(`MATH-${p + 1}：微積分・数列の計算演習`, { fontSize: 12, marks: ["bold"] }),
        ]),
      ],
      prompt: Array.from({ length: 12 }, (_, r) =>
        paragraph(`mh_p_${p}_${r}`, [
          text(`(${r + 1}) `, { fontSize: 10 }),
          math(`mh_m_${p}_${r}_a`, formulas[(p + r) % formulas.length], 10),
          text(" と ", { fontSize: 10 }),
          math(`mh_m_${p}_${r}_b`, formulas[(p + r + 2) % formulas.length], 10),
          text(" を計算せよ。", { fontSize: 10 }),
        ], { lineHeight: "1.45" }),
      ),
      solution: Array.from({ length: 8 }, (_, r) =>
        paragraph(`mh_s_${p}_${r}`, [
          text(`解(${r + 1})：`, { fontSize: 10, fontFamily: '"Noto Serif JP", "Noto Sans Symbols", "STIX Two Math", serif' }),
          math(`mh_sm_${p}_${r}`, String.raw`f_{${r + 1}}(x)=\frac{x^{${(r % 3) + 2}}+${p + 1}}{\sqrt{x^2+${r + 1}}}`, 10),
          text(" より整理して得る。", { fontSize: 10 }),
        ], { lineHeight: "1.45" }),
      ),
      hints: [],
    });
  }
  return {
    version: "2.0",
    docId: `pdf_parity_math_heavy_${problems}`,
    metadata: { title: `数式中心教材 ${problems}問`, styleUnits: { fontSize: "pt" } },
    content,
    outputProfiles,
    pageLayout: {
      preset: "A4",
      orientation: "portrait",
      pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 15, right: 14, bottom: 15, left: 14 },
      flow: { type: "columns", columnCount: 2, columnGapMm: 8 },
    },
  };
}

export function chemistryParityMaterial(): SigmaDocument {
  const labels = ["化学式", "陰イオン", "陽イオン", "錯イオン", "同位体", "水和物",
    "反応式", "化学平衡", "反応条件", "沈殿", "物質の状態", "加熱分解", "半反応式"];
  return {
    version: "2.0",
    docId: "pdf_parity_chemistry",
    metadata: { title: "化学式と反応式", styleUnits: { fontSize: "pt" } },
    content: CHEMISTRY.map((tex, i) => paragraph("reaction_" + i, [
      text(labels[i] + "　　"), math("chem_" + i, tex, 16),
    ], { spaceAfterPx: 12 })),
    outputProfiles,
    pageLayout: {
      preset: "A4",
      orientation: "portrait",
      pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 15, right: 14, bottom: 15, left: 14 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
    },
  };
}

export function structureParityMaterial(): SigmaDocument {
  const doc = chemistryParityMaterial();
  doc.docId = "pdf_parity_structures";
  doc.metadata.title = "構造式と電子式";
  doc.content = [paragraph("structures", [text("構造式と電子式", { fontSize: 15, marks: ["bold"] })])];
  doc.pageLayout!.overlay = { overlaySnapshot: { version: 1, shapes: structureSamples(), assets: {} } };
  return doc;
}

export { BENCHMARK_TIKZ, pdfBenchmarkFixture };

/**
 * Bullet lists whose items hold inline formulas, as the layout audit's minimal cases had them
 * (`pnpm run layout:audit`): one item of only a formula, and items mixing long text, a short
 * line, fractions and a long formula. The paper and margins are the audit's.
 */
export function bulletMathParityMaterial(): SigmaDocument {
  const sentence = "放物線 y=x² の頂点を求め、軸と定義域の位置関係で3つの場合に分けて最大値と最小値を調べる。";
  const longMath = (terms: number) => Array.from({ length: terms }, (_, index) => `a_{${index + 1}}x^{${index + 1}}`).join("+");
  const fraction = String.raw`\frac{x^2+2x+1}{x-1}`;
  const item = (id: string, children: InlineNode[]) => ({ type: "listItem" as const, id, children });
  return {
    version: "2.0",
    docId: "pdf_parity_bullet_math",
    metadata: { title: "箇条書きの数式" },
    content: [
      paragraph("bm_lead", [text("箇条書きの数式")]),
      { type: "list", id: "bm_list_1", listType: "bullet", items: [item("bm_li_1", [math("bm_m_1", longMath(2))])] },
      {
        type: "list", id: "bm_list_3", listType: "bullet", items: [
          item("bm_li_2", [text(sentence.slice(0, 45)), text(sentence.slice(0, 3)), math("bm_m_2", longMath(2))]),
          item("bm_li_3", [text(sentence.slice(0, 7))]),
          item("bm_li_4", [math("bm_m_3", fraction), math("bm_m_4", fraction), math("bm_m_5", longMath(4))]),
        ],
      },
    ] as SigmaDocument["content"],
    outputProfiles,
    pageLayout: {
      preset: "custom",
      orientation: "portrait",
      pageSize: { widthMm: 182, heightMm: 100 },
      marginsMm: { top: 12, right: 12, bottom: 12, left: 12 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
    },
  };
}

/**
 * A numbered list whose items start with a formula wider than the line, so the first row of each
 * item holds only its number, and the second number lands on the page end (the layout audit's
 * minimal case). The number must not be cut in two by the page break.
 */
export function listMarkerBreakParityMaterial(): SigmaDocument {
  const wide = Array.from({ length: 19 }, (_, index) => `a_{${index + 1}}x^{${index + 1}}`).join("+");
  const doc = bulletMathParityMaterial();
  return {
    ...doc,
    docId: "pdf_parity_list_marker_break",
    metadata: { title: "改ページにかかるリストの番号" },
    content: [
      ...Array.from({ length: 6 }, (_, index) => paragraph(`lm_line_${index}`, [text("放物線 y=x² の")])),
      {
        type: "list", id: "lm_list", listType: "ordered", items: [
          { type: "listItem", id: "lm_li_1", children: [math("lm_m_1", wide)] },
          { type: "listItem", id: "lm_li_2", children: [math("lm_m_2", wide)] },
          { type: "listItem", id: "lm_li_3", children: [text("放物線 y=x² の頂点を求め、軸と定義")] },
        ],
      },
    ] as SigmaDocument["content"],
  };
}
