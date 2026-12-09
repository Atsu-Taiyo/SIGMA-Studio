import { createCanvas } from "@napi-rs/canvas";
import type { InlineNode, OverlayShape, ParagraphNode, SigmaDocument } from "@/features/document";
import { getDefaultPageLayout } from "@/features/document";
import { getGraph3DPreviewSourceHash } from "@/features/drawing/graph3d-preview";
import { createGraph3DSpecPreset } from "@/features/drawing/graph3d-presets";
import { createGraph2DSpecPreset } from "@/lib/graph2d";

/**
 * A material with every kind of content the TeX export meets: body text in several faces, inline
 * math the project typesets natively, math it cannot (web-only and unfinished input), lists, a box,
 * a problem, a header and footer with fields, an added font, and on the figure layer an image, an
 * SVG image, shapes, a text box with math, a table, a function graph and a 3D graph.
 */

export const SAMPLE_TITLE = "TeX書き出しの見本";
export const SAMPLE_ADDED_FONT_ID = "font_0123456789abcdef";
export const SAMPLE_ADDED_FONT_FAMILY = `"Sigma Custom Font ${SAMPLE_ADDED_FONT_ID}"`;

const raw = String.raw;
const text = (value: string, extra: Partial<Extract<InlineNode, { type: "text" }>> = {}): InlineNode => ({ type: "text", text: value, ...extra });
const math = (id: string, tex: string): InlineNode => ({ type: "mathInline", id, tex, display: "inline" });
const paragraph = (id: string, children: InlineNode[], extra: Partial<ParagraphNode> = {}): ParagraphNode => ({ type: "paragraph", id, children, ...extra });

/** Formulas typeset natively on an edited page, by the id of their mathInline node. */
export const NATIVE_FORMULAS: Record<string, string> = {
  m_fraction: raw`\frac{\squared{x}+1}{2}`,
  m_aligned: raw`\begin{aligned}a&=b+c\\&=d\end{aligned}`,
  m_cases: raw`f(x)=\begin{cases}x&(x\geqq 0)\\-x&(x<0)\end{cases}`,
  m_matrix: raw`A=\begin{pmatrix}1&2\\3&4\end{pmatrix}`,
  m_vector: raw`\vv{AB}\cdot\vv{AC}=|\vv{AB}||\vv{AC}|\cos\theta`,
  m_sum: raw`\sum_{k=1}^{n}k^2=\frac{1}{6}n(n+1)(2n+1)`,
  m_integral: raw`\int_{0}^{\pi}\sin x\,dx=2`,
  m_choice: raw`\kyoutsuuchoice{1}`,
  m_physics: raw`\abs{x-1}+\qty(\frac{1}{2})`,
  m_text: raw`\text{面積}=\frac{1}{2}ab\sin C`,
};

/** Formulas that keep their original appearance (`formulas/`), by id. */
export const FALLBACK_FORMULAS: Record<string, string> = {
  m_web: raw`\htmlStyle{color:red}{b}+3`,
  m_unfinished: raw`\frac{1}`,
};

/** Stands in for the preview a saved 3D graph carries: the page, the PDF and the artwork draw this image. */
function surfacePreviewPng(): string {
  const canvas = createCanvas(480, 360);
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, 480, 360);
  for (let row = 0; row < 12; row += 1) {
    context.strokeStyle = `rgb(${40 + row * 15}, 99, 235)`;
    context.beginPath();
    for (let x = 0; x <= 480; x += 8) {
      const y = 80 + row * 18 + Math.sin((x + row * 20) / 40) * 20;
      if (x === 0) context.moveTo(x, y); else context.lineTo(x, y);
    }
    context.stroke();
  }
  return canvas.toDataURL("image/png");
}

function stripesPng(): string {
  const canvas = createCanvas(240, 120);
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, 240, 120);
  for (let index = 0; index < 12; index += 1) {
    context.fillStyle = `rgb(${(index * 37) % 256}, ${(index * 71) % 256}, ${200 - index * 9})`;
    context.fillRect(index * 20, 10, 14, 100);
  }
  return canvas.toDataURL("image/png");
}

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120"><rect x="10" y="10" width="180" height="100" fill="none" stroke="#1d4ed8" stroke-width="2"/><circle cx="60" cy="60" r="30" fill="#fde68a" stroke="#92400e"/><path d="M100 90 L170 30" stroke="#dc2626" stroke-width="3"/><text x="120" y="100" font-size="14">図</text></svg>`;

export function texExportSampleMaterial(): SigmaDocument {
  const png = stripesPng();
  const svg = `data:image/svg+xml;base64,${Buffer.from(SVG).toString("base64")}`;
  const layout = getDefaultPageLayout("A4");
  layout.header = { ...layout.header!, enabled: true };
  layout.footer = {
    ...layout.footer!, enabled: true,
    blocks: [paragraph("footer_body", [text("{page} / {total} ページ")], { align: "center" })],
  };
  const graph = { w: 240, h: 190, spec: { ...createGraph2DSpecPreset("quadratic"), width: 240, height: 190 } };
  const graph3dNames = Object.fromEntries([
    "surface", "surfacePlane", "surfaceContour", "cutHeight", "cylinderZ", "cylinderX", "cylinderY", "cutPlaneH",
    "tricylinderIntersection", "cylinderZPlane", "cylinderXPlane", "cylinderYPlane", "intersectionSection", "sphereRadius",
    "tetrahedron", "sphere", "tetrahedronSphereIntersection", "sectionHeight", "revolution", "cutPlaneS", "section",
  ].map(name => [name, name])) as unknown as Parameters<typeof createGraph3DSpecPreset>[1];
  const surface = createGraph3DSpecPreset("surface", graph3dNames);
  const preview = surfacePreviewPng();
  const shapes: OverlayShape[] = [
    { id: "image_png", type: "image", x: 0, y: 0, anchor: { type: "block", blockId: "figures", dx: 0, dy: 6, reserveSpace: true }, props: { assetId: "stripes", w: 180, h: 90 } },
    { id: "image_svg", type: "image", x: 0, y: 0, anchor: { type: "block", blockId: "figures", dx: 200, dy: 6 }, props: { assetId: "drawing", w: 150, h: 90 } },
    {
      id: "ellipse", type: "geo", x: 0, y: 0, anchor: { type: "block", blockId: "figures", dx: 370, dy: 6 },
      props: { w: 120, h: 40, geo: "ellipse", fill: "none", color: "#2563eb", labelColor: "#111111", dash: "solid", size: "m" },
    },
    {
      id: "note", type: "text", x: 0, y: 0, anchor: { type: "block", blockId: "figures", dx: 370, dy: 56 },
      props: { w: 140, h: 40, color: "#111111", size: "m", fontSize: 10.5, blocks: [paragraph("note_body", [text("注記 "), math("note_math", raw`y=ax^2`)])] },
    },
    {
      id: "table", type: "tableShape", x: 0, y: 0, anchor: { type: "block", blockId: "table_anchor", dx: 0, dy: 6, reserveSpace: true },
      props: { w: 210, h: 60, table: {
        version: 1, kind: "plain",
        columns: [0, 1, 2].map(index => ({ id: `col_${index}`, width: { mode: "fixed", value: 70 } })),
        rows: [0, 1].map(index => ({ id: `row_${index}`, height: { mode: "fixed", value: 30 } })),
        cells: ["x", "0", "1", "f(x)", "", ""].map((value, index) => ({
          id: `cell_${index}`, rowId: `row_${Math.floor(index / 3)}`, columnId: `col_${index % 3}`,
          content: [paragraph(`cell_text_${index}`, index === 4 ? [math("cell_math", raw`\frac{1}{2}`)] : [text(value || "1")])],
        })),
        grid: { borderColor: "#334155", borderWidth: 1 }, defaultCellStyle: { fontSize: 10 },
      } },
    },
    { id: "graph2d", type: "graph2dShape", x: 0, y: 0, anchor: { type: "block", blockId: "graphs", dx: 0, dy: 6, reserveSpace: true }, props: graph },
    {
      id: "graph3d", type: "graph3dShape", x: 0, y: 0, anchor: { type: "block", blockId: "graphs", dx: graph.w + 30, dy: 6 },
      props: { w: 240, h: 180, spec: surface, previewAssetId: "surface_preview", previewSourceHash: getGraph3DPreviewSourceHash(surface) },
    },
  ];
  return {
    version: "2.0", docId: "tex_export_sample",
    metadata: { title: SAMPLE_TITLE, texPreamble: raw`\newcommand{\squared}[1]{#1^2}` },
    content: [
      { type: "heading", id: "heading", level: 1, children: [text("二次関数とベクトル")] },
      paragraph("intro", [
        text("面積は50%で、"), text("重要", { marks: ["bold"], color: "#b91c1c" }), text("な式は "),
        math("m_fraction", NATIVE_FORMULAS.m_fraction), text(" です。記号 ① ℃ ∈ ≦ と_#$&~^\\も書ける。"),
      ]),
      paragraph("formulas_1", [math("m_aligned", NATIVE_FORMULAS.m_aligned), text("　"), math("m_cases", NATIVE_FORMULAS.m_cases)]),
      paragraph("formulas_2", [math("m_matrix", NATIVE_FORMULAS.m_matrix), text("　"), math("m_vector", NATIVE_FORMULAS.m_vector)]),
      paragraph("formulas_3", [math("m_sum", NATIVE_FORMULAS.m_sum), text("　"), math("m_integral", NATIVE_FORMULAS.m_integral)]),
      paragraph("formulas_4", [
        text("選択肢 "), math("m_choice", NATIVE_FORMULAS.m_choice), text("　"), math("m_physics", NATIVE_FORMULAS.m_physics),
        text("　"), math("m_text", NATIVE_FORMULAS.m_text),
      ]),
      paragraph("formulas_5", [
        text("Web専用 "), math("m_web", FALLBACK_FORMULAS.m_web), text("　書きかけ "), math("m_unfinished", FALLBACK_FORMULAS.m_unfinished),
      ]),
      { type: "list", id: "list", listType: "ordered", items: [
        { type: "listItem", id: "item_1", children: [text("軸の方程式を求める。")] },
        { type: "listItem", id: "item_2", children: [text("頂点の座標を求める。")] },
      ] },
      { type: "boxBlock", id: "box", styleId: "fancybox", title: [text("ポイント")], blocks: [paragraph("box_body", [text("平方完成して "), math("box_math", raw`y=a(x-p)^2+q`), text(" の形にする。")])] },
      {
        type: "problem", id: "problem", tags: [], lead: [], hints: [],
        prompt: [paragraph("problem_text", [text("次の関数の最小値を求めよ。"), math("problem_math", raw`f(x)=x^2-4x+7`)])],
        solution: [paragraph("problem_solution", [text("x=2 のとき最小値 3")])],
      },
      paragraph("serif", [text("明朝体の行。", { fontFamily: '"Noto Serif JP", serif' }), text("追加フォント Added 2026", { fontFamily: SAMPLE_ADDED_FONT_FAMILY })]),
      paragraph("figures", [text("図と注記")]),
      paragraph("table_anchor", [text("表")]),
      paragraph("graphs", [text("関数のグラフと立体")], { pagination: { break: true } }),
    ],
    outputProfiles: { student: { showSolutions: false }, teacher: { showSolutions: true }, answerBook: { showSolutions: true, onlySolutions: true } },
    pageLayout: {
      ...layout,
      overlay: { overlaySnapshot: { version: 1, shapes, assets: {
        stripes: { id: "stripes", type: "image", props: { src: png, w: 240, h: 120, mimeType: "image/png", name: "stripes.png", fileSize: png.length, isAnimated: false } },
        surface_preview: { id: "surface_preview", type: "image", props: { src: preview, w: 480, h: 360, mimeType: "image/png", name: "3D preview.png", fileSize: preview.length, isAnimated: false } },
        drawing: { id: "drawing", type: "image", props: { src: svg, w: 200, h: 120, mimeType: "image/svg+xml", name: "drawing.svg", fileSize: SVG.length, isAnimated: false } },
      } } },
    },
  };
}
