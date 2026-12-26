import fc from "fast-check";
import type { InlineNode, OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";
import { createBoxBlock } from "@/lib/box-blocks";

/**
 * A small model of a material made of what breaks layouts: boxes (nested once), problems with and
 * without a frame, manual page breaks, fractions, long formulas, long text, lists and figures anchored
 * to a paragraph. The figures do not reserve their space: the body does not make room for a figure
 * yet (layout-measure.ts), so a figure over text is not a bug to find. fast-check generates and
 * shrinks the model; {@link toMaterial} turns it into the SigmaDoc the app opens. Shrinking works on the model, so a minimal case stays a valid material.
 */
export type Inline =
  | { kind: "text"; chars: number }
  | { kind: "frac" }
  | { kind: "longMath"; terms: number };
export interface Para { kind: "para"; parts: Inline[]; pageBreak?: boolean }
export interface List { kind: "list"; ordered: boolean; items: Inline[][] }
export interface Figure { kind: "figure"; widthPx: number; heightPx: number }
export interface Box { kind: "box"; style: string; /** Titled "まとめ" or "例". An untitled box shows an editor-only placeholder the PDF comparison would count as missing text. */ title: boolean; children: Inner[]; pageBreak?: boolean }
export interface Problem { kind: "problem"; framed: boolean; prompt: Inner[]; solutionMm: number; pageBreak?: boolean }
export type Inner = Para | List | Figure | Box;
export type Item = Para | List | Figure | Box | Problem;
export interface BoxCase { pageHeightMm: number; columns: 1 | 2; items: Item[] }

/** Box styles whose frame is drawn by borders (the detector reads which sides from the CSS). */
export const BOX_STYLES = ["fancybox", "titlebox", "doublebox", "itembox", "bandbox", "dashedbox", "ruledbox", "screenbox", "theorembox", "tcolorbox", "shadebox", "ovalbox"] as const;

export const PAGE_WIDTH_MM = 182;
export const MARGIN_MM = 12;
export const COLUMN_GAP_MM = 8;

const SENTENCE = "放物線 y=x² の頂点を求め、軸と定義域の位置関係で3つの場合に分けて最大値と最小値を調べる。";

const inline: fc.Arbitrary<Inline> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("text" as const), chars: fc.integer({ min: 1, max: 160 }) }) },
  { weight: 1, arbitrary: fc.constant({ kind: "frac" as const }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("longMath" as const), terms: fc.integer({ min: 2, max: 24 }) }) },
);
const parts = fc.array(inline, { minLength: 1, maxLength: 3 });
const para = (breakable: boolean): fc.Arbitrary<Para> => fc.record(
  { kind: fc.constant("para" as const), parts, ...(breakable ? { pageBreak: fc.boolean() } : {}) },
  { requiredKeys: ["kind", "parts"] },
) as fc.Arbitrary<Para>;
const list: fc.Arbitrary<List> = fc.record({ kind: fc.constant("list" as const), ordered: fc.boolean(), items: fc.array(parts, { minLength: 1, maxLength: 5 }) });
const figure: fc.Arbitrary<Figure> = fc.record({ kind: fc.constant("figure" as const), widthPx: fc.integer({ min: 40, max: 320 }), heightPx: fc.integer({ min: 20, max: 220 }) });
const style = fc.constantFrom(...BOX_STYLES);
const box = (inner: fc.Arbitrary<Inner>, breakable: boolean): fc.Arbitrary<Box> => fc.record(
  { kind: fc.constant("box" as const), style, title: fc.boolean(), children: fc.array(inner, { minLength: 1, maxLength: 8 }), ...(breakable ? { pageBreak: fc.boolean() } : {}) },
  { requiredKeys: ["kind", "style", "title", "children"] },
) as fc.Arbitrary<Box>;
const leaf: fc.Arbitrary<Inner> = fc.oneof({ weight: 4, arbitrary: para(false) }, { weight: 1, arbitrary: list }, { weight: 1, arbitrary: figure });
/** Manual breaks only on blocks of the body: the app adds none inside a box (docs/design-rules.md). */
const innerOfBox: fc.Arbitrary<Inner> = fc.oneof({ weight: 5, arbitrary: leaf }, { weight: 1, arbitrary: box(leaf, false) });
const problem: fc.Arbitrary<Problem> = fc.record(
  { kind: fc.constant("problem" as const), framed: fc.boolean(), prompt: fc.array(innerOfBox, { minLength: 1, maxLength: 6 }), solutionMm: fc.constantFrom(0, 0, 20, 45), pageBreak: fc.boolean() },
  { requiredKeys: ["kind", "framed", "prompt", "solutionMm"] },
) as fc.Arbitrary<Problem>;
const item: fc.Arbitrary<Item> = fc.oneof(
  { weight: 3, arbitrary: para(true) },
  { weight: 1, arbitrary: list },
  { weight: 1, arbitrary: figure },
  { weight: 4, arbitrary: box(innerOfBox, true) },
  { weight: 2, arbitrary: problem },
);

export const boxCaseArbitrary: fc.Arbitrary<BoxCase> = fc.record({
  pageHeightMm: fc.integer({ min: 100, max: 257 }),
  columns: fc.constantFrom(1 as const, 1 as const, 2 as const),
  items: fc.array(item, { minLength: 1, maxLength: 8 }),
});

const tex = {
  frac: String.raw`\frac{x^2+2x+1}{x-1}`,
  longMath: (terms: number) => Array.from({ length: terms }, (_, index) => `a_{${index + 1}}x^{${index + 1}}`).join("+"),
};

/** Builds the SigmaDoc. Ids are positional, so the same model always gives the same material. */
export function toMaterial(model: BoxCase, title = "枠の検査"): SigmaDocument {
  const shapes: OverlayShape[] = [];
  let next = 0;
  const id = (prefix: string) => `${prefix}_${(next += 1)}`;
  const inlines = (parts: Inline[]): InlineNode[] => parts.map((part): InlineNode => {
    if (part.kind === "text") return { type: "text", text: SENTENCE.repeat(Math.ceil(part.chars / SENTENCE.length)).slice(0, part.chars) };
    return { type: "mathInline", id: id("m"), tex: part.kind === "frac" ? tex.frac : tex.longMath(part.terms), display: "inline" } as InlineNode;
  });
  const paragraph = (children: InlineNode[], pageBreak?: boolean): SigmaBlock => ({ type: "paragraph", id: id("p"), children, ...(pageBreak ? { pagination: { break: true } } : {}) });
  const block = (node: Item): SigmaBlock => {
    switch (node.kind) {
      case "para": return paragraph(inlines(node.parts), node.pageBreak);
      case "list": return {
        type: "list", id: id("l"), listType: node.ordered ? "ordered" : "bullet",
        items: node.items.map((parts) => ({ type: "listItem", id: id("li"), children: inlines(parts) })),
      } as SigmaBlock;
      case "figure": {
        const anchor = paragraph([{ type: "text", text: "図" }]);
        shapes.push({
          id: id("fig"), type: "geo", x: 0, y: 0, anchor: { type: "block", blockId: anchor.id, dx: 0, dy: 6 },
          props: { w: node.widthPx, h: node.heightPx, geo: "rectangle", fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "m" },
        } as OverlayShape);
        return anchor;
      }
      case "box": {
        const boxId = id("box");
        const children = node.children.map(block);
        return {
          ...createBoxBlock(node.style, node.title ? "まとめ" : "例", { id: boxId, bodyId: children[0]!.id }),
          blocks: children,
          ...(node.pageBreak ? { pagination: { break: true } } : {}),
        } as SigmaBlock;
      }
      case "problem": return {
        type: "problem", id: id("q"), tags: [], lead: [],
        prompt: node.prompt.map(block), solution: [paragraph([{ type: "text", text: "解答" }])], hints: [],
        ...(node.framed ? { frame: { enabled: true, styleId: "doublebox" } } : {}),
        ...(node.solutionMm ? { areaLayout: { solution: { minHeightMm: node.solutionMm } } } : {}),
        ...(node.pageBreak ? { pagination: { break: true } } : {}),
      } as SigmaBlock;
    }
  };
  const content = model.items.map(block);
  return {
    version: "2.0", docId: "doc_layout_audit_box", metadata: { title },
    content,
    // The same profiles as a new material (src/lib/blank-document.ts), so the PDF has the pages the editor shows.
    outputProfiles: { student: {}, teacher: { showSolutions: true, showHints: true }, answerBook: { includeAnswers: true, onlySolutions: true } },
    pageLayout: {
      preset: "custom", orientation: "portrait", pageSize: { widthMm: PAGE_WIDTH_MM, heightMm: model.pageHeightMm },
      marginsMm: { top: MARGIN_MM, right: MARGIN_MM, bottom: MARGIN_MM, left: MARGIN_MM },
      flow: { type: "columns", columnCount: model.columns, columnGapMm: COLUMN_GAP_MM },
      ...(shapes.length ? { overlay: { overlaySnapshot: { version: 1, assets: {}, shapes } } } : {}),
    },
  } as SigmaDocument;
}

/** Ids of blocks that start with a manual break (the pagination audit leaves the push after them alone). */
export function manualBreakIds(material: SigmaDocument): string[] {
  const ids: string[] = [];
  const visit = (blocks: readonly SigmaBlock[]) => {
    for (const block of blocks) {
      if ((block as { pagination?: { break?: boolean } }).pagination?.break) ids.push(block.id);
      for (const key of ["blocks", "prompt", "solution", "lead", "children"] as const) {
        const nested = (block as unknown as Record<string, unknown>)[key];
        if (Array.isArray(nested) && nested.every((child) => typeof child === "object" && child && "type" in child && "id" in child)) visit(nested as SigmaBlock[]);
      }
    }
  };
  visit(material.content);
  return ids;
}

/**
 * The shape of a case without sizes and text lengths: what kinds nest in what, which styles, where
 * the breaks are. Two minimal cases of one bug usually share it, so it goes into the finding's id.
 */
export function shapeOf(model: BoxCase): string {
  const inner = (node: Item): string => {
    switch (node.kind) {
      case "para": return `p(${node.parts.map((part) => part.kind[0]).join("")})${node.pageBreak ? "!" : ""}`;
      case "list": return `${node.ordered ? "ol" : "ul"}${node.items.length}`;
      case "figure": return "fig";
      case "box": return `box:${node.style}${node.title ? "+t" : ""}[${node.children.map(inner).join(",")}]${node.pageBreak ? "!" : ""}`;
      case "problem": return `q${node.framed ? "+f" : ""}${node.solutionMm ? "+s" : ""}[${node.prompt.map(inner).join(",")}]${node.pageBreak ? "!" : ""}`;
    }
  };
  return `${model.columns}col[${model.items.map(inner).join(",")}]`;
}

export function hasOrderedList(model: BoxCase): boolean {
  const visit = (node: Item): boolean => node.kind === "list" ? node.ordered : node.kind === "box" ? node.children.some(visit) : node.kind === "problem" ? node.prompt.some(visit) : false;
  return model.items.some(visit);
}
