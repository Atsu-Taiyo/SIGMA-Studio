// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { createResolvedOverlayView } from "@/components/editor/overlay-canvas/view-cache";
import { OverlayPreview } from "@/components/editor/page-canvas/overlay-preview";
import { OverlayReferenceScopeContext } from "@/components/editor/page-canvas/overlay-reference-scope-context";
import { PrintPreview } from "@/components/print/PrintPreview";
import {
  getDocumentOverlayReferenceScope,
  type OverlayShape,
  type SigmaDocument,
  type SigmaTableSpec,
} from "@/features/document";
import { getPrintableDocument } from "@/lib/print-renderer";

/**
 * 印刷プレビューと PDF の書き出しは、出力の設定 (生徒用など) で絞った文書を紙面に描く。生徒用で隠す解答に
 * 表があっても、問題文のグラフはその表の今の値で描き、表そのものは出さない。参照の範囲は絞る前の文書から作る
 * (印刷プレビューは `SigmaDocPrintSurface` の `referenceDocument`、PDF は `PagedRenderSurface` が渡す
 * `OverlayReferenceScopeContext`)。
 */
describe("output profiles keep chart references to the whole document", () => {
  it("print preview draws a chart from a table the student profile hides", () => {
    const html = renderToStaticMarkup(<PrintPreview document={createDocument()} profile="student" />);
    expect(html).toContain("PDF_CURRENT_ROW");
    expect(html).not.toContain("PDF_STALE_ROW");
    expect(html).not.toContain("PDF_TABLE_CORNER");
    expect(html).not.toContain("PDF_SOLUTION");
  });

  it("the PDF page canvas draws a chart from a table the student profile hides", () => {
    const source = createDocument();
    const printable = getPrintableDocument(source, "student");
    expect(printable.pageLayout?.overlay?.overlaySnapshot?.shapes.map((shape) => shape.id)).toEqual(["chart"]);

    const withScope = renderPreview(printable, source);
    expect(withScope).toContain("PDF_CURRENT_ROW");
    expect(withScope).not.toContain("PDF_STALE_ROW");
    expect(withScope).not.toContain("PDF_TABLE_CORNER");

    // 範囲を渡さない (編集画面) ときは、描いている文書の図形から引く。
    const withoutScope = renderPreview(printable);
    expect(withoutScope).toContain("PDF_STALE_ROW");
  });
});

function renderPreview(printable: SigmaDocument, referenceDocument?: SigmaDocument): string {
  const resolvedView = createResolvedOverlayView(printable.pageLayout!.overlay!, new Map(), {
    canvasHeight: 2000,
    canvasWidth: 800,
    pageGapPx: 24,
    pageHeightPx: 1123,
    revision: 1,
  });
  const preview = (
    <OverlayPreview
      resolvedView={resolvedView}
      visiblePageRange={{ start: -999, end: 9999, overscan: 0 }}
      stackLayer="all"
    />
  );
  return renderToStaticMarkup(referenceDocument ? (
    <OverlayReferenceScopeContext.Provider value={getDocumentOverlayReferenceScope(referenceDocument)}>
      {preview}
    </OverlayReferenceScopeContext.Provider>
  ) : preview);
}

function createDocument(): SigmaDocument {
  const paragraph = (id: string, text: string) => ({ type: "paragraph" as const, id, children: [{ type: "text" as const, text }] });
  const cell = (rowId: string, columnId: string, text: string) => ({
    id: `${rowId}-${columnId}`,
    rowId,
    columnId,
    content: [paragraph(`${rowId}-${columnId}-p`, text)],
  });
  const table = {
    version: 1,
    kind: "plain",
    columns: [{ id: "c1", width: { mode: "auto" } }, { id: "c2", width: { mode: "auto" } }],
    rows: [{ id: "r1", height: { mode: "auto" } }, { id: "r2", height: { mode: "auto" } }],
    cells: [cell("r1", "c1", "PDF_TABLE_CORNER"), cell("r1", "c2", "Score"), cell("r2", "c1", "PDF_CURRENT_ROW"), cell("r2", "c2", "5")],
    grid: { borderColor: "#111827", borderWidth: 1 },
    defaultCellStyle: {},
  } as SigmaTableSpec;
  const shapes = [
    {
      id: "chart",
      type: "chartShape",
      x: 0,
      y: 0,
      rotation: 0,
      anchor: { type: "block", blockId: "p_prompt", dy: 0 },
      props: {
        w: 320,
        h: 200,
        spec: { version: 1, kind: "bar", orientation: "columns", headerRow: true, labelColumn: true, legend: false, seriesColors: {} },
        sourceTableShapeId: "table",
        dataSnapshot: { labels: ["PDF_STALE_ROW"], series: [{ id: "c2", name: "Score", values: [1] }] },
      },
    },
    {
      id: "table",
      type: "tableShape",
      x: 0,
      y: 0,
      rotation: 0,
      anchor: { type: "block", blockId: "p_solution", dy: 0 },
      props: { w: 200, h: 60, table },
    },
  ] as OverlayShape[];
  return {
    version: "2.0",
    docId: "doc_pdf_references",
    metadata: { title: "PDF references" },
    content: [{
      type: "problem",
      id: "problem_pdf",
      tags: [],
      lead: [],
      prompt: [paragraph("p_prompt", "PDF_PROMPT")],
      hints: [],
      solution: [paragraph("p_solution", "PDF_SOLUTION")],
    }],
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
  } as SigmaDocument;
}
