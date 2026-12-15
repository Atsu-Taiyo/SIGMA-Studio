import { createGraph3DSpecPreset } from "@/features/drawing";
import type { InlineNode, OverlayShape, ParagraphNode, SigmaBlock, SigmaDocument } from "@/features/document";
import { createBoxBlock, resolveBoxFrame } from "@/lib/box-blocks";
import { createGraph2DSpecPreset } from "@/lib/graph2d";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";

/**
 * Materials that leave every fillable part of a page empty. The editor marks each of them with a
 * guide (「タイトルを入力」, 「本文を入力」, the □ of an unfilled formula slot …); paper must show none.
 */

const outputProfiles: SigmaDocument["outputProfiles"] = {
  student: { showSolutions: false }, teacher: { showSolutions: true }, answerBook: { showSolutions: true, onlySolutions: true },
};
const text = (value: string): InlineNode => ({ type: "text", text: value });
const math = (id: string, tex: string): InlineNode => ({ type: "mathInline", id, tex, display: "inline" });
const paragraph = (id: string, children: InlineNode[] = [], extra: Partial<ParagraphNode> = {}): ParagraphNode => ({
  type: "paragraph", id, children, ...extra,
});

type BoxFrame = ReturnType<typeof resolveBoxFrame>;

/** A box as it is right after its title was cleared: the title is on and holds nothing. */
function untitledBox(styleId: string, name: string, frame: Partial<BoxFrame> = {}): SigmaBlock {
  const box = createBoxBlock(styleId, "", { id: `box_${name}`, bodyId: `box_${name}_body`, bodyText: `${name} の本文` });
  return { ...box, title: undefined, subtitle: undefined, frame: { ...box.frame, ...frame, titleVisible: true } };
}

/** The frames whose empty title cell is laid out differently: floating, band, two cells, tab, plate, notebook, corner. */
export const UNTITLED_BOXES: readonly SigmaBlock[] = [
  untitledBox("fancybox", "fancybox"),
  untitledBox("titlebox", "titlebox"),
  untitledBox("bandbox", "bandbox"),
  untitledBox("splitbox", "splitbox"),
  { ...untitledBox("splitbox", "splitbox_title"), title: [text("見出しだけ")] } as SigmaBlock,
  untitledBox("tabbox", "tabbox"),
  untitledBox("itembox", "plate", { decorations: [{ type: "titlePlate", borderColor: "#111111", radiusPx: 3 }] as BoxFrame["decorations"] }),
  untitledBox("itembox", "itembox"),
  untitledBox("cornerbox", "cornerbox"),
  untitledBox("doublebox", "doublebox"),
  untitledBox("tcolorbox-note", "notebook"),
];

/** Words and marks the editor puts in empty parts of {@link editingGuidesMaterial}. No PDF may hold one. */
export const GUIDE_WORDS = ["入力", "サブタイトル", "▢", "3D", "変更前の絵", "表示範囲", "↵", "⋯"] as const;

/** Blanks an author writes on purpose. They are part of the material and have to be printed. */
export const AUTHORED_BLANKS = { square: "math_square", boxed: "math_boxed" } as const;
/** Slots of a formula template nobody filled in, and a formula with nothing in it. */
export const EMPTY_FORMULA_PARTS = { slots: "math_slots", formula: "math_empty" } as const;

/**
 * Figures held to a block that follows empty parts. Their words show in the saved PDF where a figure
 * ends up once the guides above it are gone.
 */
export const FIGURE_LABELS = { afterBoxes: "枠の下の図", afterFormulas: "数式の下の図" } as const;

function labelShape(label: string, blockId: string, dx: number): OverlayShape {
  return {
    id: `label_${blockId}`, type: "text", x: 0, y: 0, anchor: { type: "block", blockId, dx, dy: 40 },
    props: { w: 160, h: 30, blocks: [paragraph(`label_${blockId}_p`, [text(label)])], color: "#111111", size: "m" },
  };
}

/**
 * From the line above the empty titles to the line below them, in CSS px. An empty cell keeps the
 * height its guide gives it, so this is the same on paper in every UI language: the app's PDF and the
 * CLI's (which runs in English) are both held to it.
 */
export const EMPTY_TITLES_SPAN_PX = 922;
export function emptyTitlesSpan(items: ReadonlyArray<{ x: number; baselineY: number }>): number {
  // Only those two lines start at the left margin; the boxes and the figure are set in.
  const margin = Math.min(...items.map((item) => item.x));
  const baselines = items.filter((item) => item.x < margin + 1).map((item) => item.baselineY);
  return Math.max(...baselines) - Math.min(...baselines);
}

export const GUIDE_TITLE = "案内の見本";

export function editingGuidesMaterial(): SigmaDocument {
  const shapes: OverlayShape[] = [
    labelShape(FIGURE_LABELS.afterBoxes, "after_boxes", 90),
    labelShape(FIGURE_LABELS.afterFormulas, "empty_problem", 0),
    {
      id: "empty_text", type: "text", x: 0, y: 0, anchor: { type: "block", blockId: "figures", dx: 0, dy: 30 },
      props: { w: 120, h: 30, blocks: [paragraph("empty_text_p")], color: "#111111", size: "m" },
    },
    {
      id: "empty_callout", type: "callout", x: 0, y: 0, anchor: { type: "block", blockId: "figures", dx: 140, dy: 30 },
      props: {
        w: 120, h: 50, radius: 8, tail: { baseStart: { x: 40, y: 50 }, baseEnd: { x: 60, y: 50 }, tip: { x: 50, y: 70 } },
        blocks: [paragraph("empty_callout_p")], color: "#111111", size: "m", dash: "solid", strokeWidth: "m",
      },
    },
    {
      id: "empty_table", type: "tableShape", x: 0, y: 0, anchor: { type: "block", blockId: "figures", dx: 280, dy: 30 },
      props: { w: 140, h: 60, table: {
        version: 1, kind: "plain",
        columns: [0, 1].map(index => ({ id: `col_${index}`, width: { mode: "fixed", value: 70 } })),
        rows: [0, 1].map(index => ({ id: `row_${index}`, height: { mode: "fixed", value: 30 } })),
        cells: [0, 1, 2, 3].map(index => ({
          id: `cell_${index}`, rowId: `row_${Math.floor(index / 2)}`, columnId: `col_${index % 2}`, content: [paragraph(`cell_text_${index}`)],
        })),
        grid: { borderColor: "#334155", borderWidth: 1 }, defaultCellStyle: { fontSize: 10 },
      } },
    },
    {
      // Written by an AI or an import: no picture has been made for it yet.
      id: "graph3d_without_picture", type: "graph3dShape", x: 0, y: 0, anchor: { type: "block", blockId: "figures", dx: 440, dy: 30 },
      props: { w: 160, h: 120, spec: createGraph3DSpecPreset("revolution", buildGraph3DPresetNames(createTranslator("ja", "shape"))) },
    },
    {
      id: "graph2d_out_of_range", type: "graph2dShape", x: 0, y: 0, anchor: { type: "block", blockId: "figures", dx: 0, dy: 110 },
      props: { boundsMode: "plot", w: 200, h: 120, spec: {
        ...createGraph2DSpecPreset("quadratic"), title: "", width: 240, height: 160, showFormulaLabels: false,
        curves: [{ ...createGraph2DSpecPreset("quadratic").curves[0]!, expr: "x^2+100", exprTex: "x^2+100" }],
      } },
    },
  ];
  return {
    version: "2.0",
    docId: "editing_guides",
    metadata: { title: GUIDE_TITLE, styleUnits: { fontSize: "pt" } },
    content: [
      paragraph("intro", [text("本文のはじめ")]),
      ...UNTITLED_BOXES,
      paragraph("after_boxes", [text("枠のあと")]),
      paragraph("formulas", [
        text("数式"),
        math(EMPTY_FORMULA_PARTS.slots, String.raw`\frac{\placeholder{}}{\placeholder{}}`),
        text("と"),
        math(EMPTY_FORMULA_PARTS.formula, ""),
        text("と"),
        math(AUTHORED_BLANKS.square, String.raw`\square+3`),
        text("と"),
        math(AUTHORED_BLANKS.boxed, String.raw`\boxed{\quad}`),
        text("。"),
      ]),
      { type: "problem", id: "empty_problem", tags: [], lead: [], prompt: [], solution: [], hints: [] },
      paragraph("figures", [text("図形")], { pagination: { break: true } }),
      ...Array.from({ length: 14 }, (_, index) => paragraph(`spacer_${index}`, [text("　")])),
      paragraph("last", [text("終わりの行")]),
    ],
    outputProfiles,
    pageLayout: {
      preset: "A4", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 }, marginsMm: { top: 22, right: 16, bottom: 22, left: 16 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
      header: { enabled: true, heightMm: 9, offsetMm: 7, showOnFirstPage: true, blocks: [paragraph("header_empty")] },
      footer: { enabled: true, heightMm: 9, offsetMm: 7, showOnFirstPage: true, blocks: [paragraph("footer_empty")] },
      overlay: { overlaySnapshot: { version: 1, shapes, assets: {} } },
    },
  };
}

/** A new material nobody has typed in: the body itself shows 「本文を入力」. */
export function emptyBodyMaterial(): SigmaDocument {
  return {
    ...editingGuidesMaterial(),
    docId: "empty_body",
    metadata: { title: "空の教材", styleUnits: { fontSize: "pt" } },
    content: [paragraph("only")],
    pageLayout: { ...editingGuidesMaterial().pageLayout!, header: undefined, footer: undefined, overlay: undefined },
  };
}

/**
 * `@` references in the body, a box and a problem (text boxes and tables hold none), among the author's own
 * colour, underline and highlight. Without them, the same words: on paper the two are one picture.
 */
export function referencesMaterial(withReferences: boolean): SigmaDocument {
  let count = 0;
  const link = (value: string, format: Partial<Extract<InlineNode, { type: "text" }>> = {}): InlineNode => ({
    type: "text", text: value, ...format,
    ...(withReferences ? { reference: { kind: "document", id: `catalog_3f2a7c10-1b2c-4d5e-8f90-a1b2c3d4e5f6#r${++count}` } } : {}),
  });
  const box = createBoxBlock("splitbox", "鉄則", { id: "box", bodyId: "box_body", bodyText: "" });
  return {
    ...editingGuidesMaterial(),
    docId: "references",
    metadata: { title: "参照の見本", styleUnits: { fontSize: "pt" } },
    content: [
      paragraph("intro", [text("これは"), link("鉄則1"), text("を使う。"), link("太字の参照", { marks: ["bold"] }), text("と"), link("枠の参照", { marks: ["boxed"] })]),
      paragraph("authored", [
        text("作者の書式: "), link("赤", { color: "#c02020" }), text("、"), link("下線", { marks: ["underline"] }), text("、"),
        link("波線", { marks: ["underline"], underlineStyle: "wavy" }), text("、"), link("蛍光ペン", { backgroundColor: "#fff2a8" }),
      ]),
      { ...box, blocks: [paragraph("box_body", [text("枠の中の"), link("解説2")])] } as SigmaBlock,
      { type: "problem", id: "problem", tags: [], lead: [], prompt: [paragraph("prompt", [link("解説3"), text("を読んで答えよ。")])], solution: [], hints: [] },
    ],
    pageLayout: { ...editingGuidesMaterial().pageLayout!, header: undefined, footer: undefined, overlay: undefined },
  };
}
