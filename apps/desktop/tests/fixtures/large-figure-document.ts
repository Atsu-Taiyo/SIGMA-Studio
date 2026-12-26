/**
 * A long generated material with thousands of figures, shaped like a problem set imported from a
 * print layout: two columns of one-line paragraphs, each with several inline formulas (spacers made
 * of `\rule`/`\kern` and `\rlap` glyph placements among them), a column break at the end of every
 * column, a running header and footer with their own text on every page, and small figures (line
 * segments, formula labels, frames, arrows, arcs) placed at fixed positions on the pages.
 *
 * Generated, never captured: every value is a pure function of its index, so two calls with the same
 * size give byte-identical JSON. The size is a parameter so a test can check how the cost grows with
 * the number of pages and of figures.
 */
import { perfSentence, perfTex } from "./perf-fixture-content";
import type { OverlayShape } from "@/components/editor/overlay-canvas/types";
import type { InlineNode, ParagraphNode, PageRunningRegionPageContent, SigmaDocument } from "@/types/sigma-doc";

/** One-line paragraphs in one column of one page. */
export const LARGE_FIGURE_LINES_PER_COLUMN = 18;
/** Height of an A4 page in CSS pixels: the page-anchored figures of page `n` start at `n` times this. */
const PAGE_HEIGHT_PX = 1122.5;
const COLUMN_WIDTH_PX = 300;

export interface LargeFigureDocumentSize {
  pages: number;
  /** Overlay shapes in the material, spread evenly over the pages. */
  figures: number;
}

export const LARGE_FIGURE_DEFAULT_SIZE: LargeFigureDocumentSize = { pages: 40, figures: 2_200 };

export function createLargeFigureDocument(size: LargeFigureDocumentSize = LARGE_FIGURE_DEFAULT_SIZE): SigmaDocument {
  const content: ParagraphNode[] = [];
  for (let page = 0; page < size.pages; page += 1) {
    for (let column = 0; column < 2; column += 1) {
      for (let line = 0; line < LARGE_FIGURE_LINES_PER_COLUMN; line += 1) {
        const index = (page * 2 + column) * LARGE_FIGURE_LINES_PER_COLUMN + line;
        content.push({
          ...bodyLine(`lf_p_${index}`, index),
          // The first line of every column after the first starts a new column.
          ...(line === 0 && index > 0 ? { pagination: { break: true } } : {}),
        });
      }
    }
  }
  const shapes = Array.from({ length: size.figures }, (_, index) => createShape(index, size));
  return {
    version: "2.0",
    docId: `doc_large_figures_${size.pages}_${size.figures}`,
    metadata: { title: `図の多い教材 ${size.pages}ページ・図${size.figures}個`, styleUnits: { fontSize: "pt" } },
    content,
    outputProfiles: {
      student: { showSolutions: false, showHints: false },
      teacher: { showSolutions: true, showHints: true },
      answerBook: { onlySolutions: true, includeAnswers: true },
    },
    pageLayout: {
      preset: "A4",
      orientation: "portrait",
      pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 16, right: 14, bottom: 14, left: 14 },
      flow: { type: "columns", columnCount: 2, columnGapMm: 12 },
      header: { enabled: true, heightMm: 7, offsetMm: 7, showOnFirstPage: true, blocks: [], pageContents: runningRegion(size.pages, "header") },
      footer: { enabled: true, heightMm: 4.5, offsetMm: 7.8, showOnFirstPage: true, blocks: [], pageContents: runningRegion(size.pages, "footer") },
      overlay: { overlaySnapshot: { version: 1, shapes, assets: {} } },
    },
  };
}

function bodyLine(id: string, index: number): ParagraphNode {
  const children: InlineNode[] = [
    { type: "text", text: "\u200b", fontSize: 0.75 },
    { type: "text", text: perfSentence(index).slice(0, 8 + (index % 9)), fontSize: 9.6 },
  ];
  // About 2.5 formulas a line: glyphs placed with \rlap, a real formula, and a strut that sets the
  // line height, as an import from a print layout writes them.
  children.push({ type: "mathInline", id: `${id}_m0`, tex: `\\rlap{\\kern{-0.1em}\\smash{${"abcdn"[index % 5]}}}\\kern{0.31em}`, display: "inline", fontSize: 9.6 });
  if (index % 2 === 0) children.push({ type: "mathInline", id: `${id}_m1`, tex: perfTex(index), display: "inline", fontSize: 9.6 });
  children.push({ type: "mathInline", id: `${id}_m2`, tex: `\\rule[-${(1 + (index % 5) * 0.2).toFixed(2)}em]{0em}{${(3 + (index % 7) * 0.5).toFixed(2)}em}`, display: "inline", fontSize: 0.98 });
  return { type: "paragraph", id, lineHeight: "0.8", ...(index % 4 === 0 ? { spaceAfterPx: 4 + (index % 6) * 3 } : {}), children };
}

function runningRegion(pages: number, region: "header" | "footer"): PageRunningRegionPageContent[] {
  return Array.from({ length: pages }, (_, page) => ({
    page: page + 1,
    blocks: [{
      type: "paragraph", id: `lf_${region}_${page}`, lineHeight: "1",
      children: [{ type: "text", text: region === "header" ? `図の多い教材 解答 ${page + 1}` : `${page + 1}`, fontSize: region === "header" ? 13 : 9 }],
    }],
  }));
}

function createShape(index: number, size: LargeFigureDocumentSize): OverlayShape {
  const perPage = Math.ceil(size.figures / size.pages);
  const page = Math.floor(index / perPage);
  const slot = index % perPage;
  const column = slot % 2;
  const x = 60 + column * (COLUMN_WIDTH_PX + 45) + (slot % 7) * 30;
  const y = page * PAGE_HEIGHT_PX + 90 + (Math.floor(slot / 2) % 40) * 24;
  const base = { id: `lf_shape_${index}`, x, y, locked: false, anchor: { type: "page" as const } };
  const kind = index % 20;
  if (kind < 11) {
    return {
      ...base, type: "line",
      props: {
        strokeScale: 0.32, kind: "polyline", closed: false, fill: "none", color: "#000000", labelColor: "#000000",
        points: [{ x: 0, y: 0 }, { x: 18 + (index % 5) * 8, y: kind === 3 ? 12 : 0 }], dash: "solid", size: "s",
      },
    };
  }
  if (kind < 18) {
    const math = kind < 15;
    return {
      ...base, type: "text",
      props: {
        w: 120, h: 24, color: "#000000", fontSize: 11.5, size: "s", textScaleX: 1, textWrap: "none",
        blocks: [{
          type: "paragraph", id: `lf_shape_${index}_p`, align: "center", lineHeight: "1",
          children: math
            ? [{ type: "mathInline", id: `lf_shape_${index}_m`, tex: `S=\\frac{1}{2}\\left(${perfTex(index)}\\right)`, display: "inline", fontSize: 11.5 }]
            : [{ type: "text", text: perfSentence(index).slice(0, 7), fontSize: 11.5 }],
        }],
      },
    };
  }
  if (kind === 18) {
    return {
      ...base, type: "geo",
      props: { w: 80, h: 30, geo: "rectangle", fill: "none", color: "#000000", labelColor: "#000000", dash: "solid", size: "s", strokeScale: 0.5 },
    };
  }
  return index % 40 === 19
    ? { ...base, type: "arc", props: { r: 14, startAngle: 0, endAngle: 120, color: "#000000", dash: "solid", size: "s" } }
    : {
      ...base, type: "arrow",
      props: { start: { x: 0, y: 0 }, end: { x: 40, y: 0 }, arrowheadEnd: "arrow", fill: "none", color: "#000000", labelColor: "#000000", dash: "solid", size: "s" },
    };
}
