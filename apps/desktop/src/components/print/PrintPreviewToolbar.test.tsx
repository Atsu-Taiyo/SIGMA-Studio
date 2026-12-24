import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { PrintPreviewToolbar } from "./PrintPreviewToolbar";

describe("PrintPreviewToolbar", () => {
  it("shows the page state and the one action of the page", () => {
    const html = renderToStaticMarkup(
      <PrintPreviewToolbar
        renderState="ready"
        pageCount={2}
        isExporting={false}
        onExport={vi.fn()}
      />,
    );

    expect(html).toContain("PDFプレビュー");
    expect(html).toContain("全2ページ");
    expect(html).toContain("PDFを出力する");
    expect(html.match(/<button/g)).toHaveLength(1);
  });

  it("uses shimmer metadata and a disabled processing action while pending", () => {
    const html = renderToStaticMarkup(
      <PrintPreviewToolbar
        renderState="pending"
        pageCount={0}
        isExporting
        onExport={vi.fn()}
      />,
    );

    expect(html).toContain("print-preview-toolbar-meta-shimmer");
    expect(html).toContain("PDFを出力しています");
    expect(html).toContain("disabled");
  });

  it("disables the action while exporting", () => {
    const html = renderToStaticMarkup(
      <PrintPreviewToolbar
        renderState="ready"
        pageCount={2}
        isExporting
        onExport={vi.fn()}
      />,
    );

    expect(html).toContain("PDFを出力しています");
    expect(html).toContain("disabled");
  });

  it("hides pending metadata when the document is unavailable", () => {
    const html = renderToStaticMarkup(
      <PrintPreviewToolbar
        documentUnavailable
        renderState="pending"
        pageCount={0}
        isExporting={false}
        onExport={vi.fn()}
      />,
    );

    expect(html).toContain("PDFプレビュー");
    expect(html).not.toContain("print-preview-toolbar-meta");
    expect(html).not.toContain("print-preview-toolbar-meta-shimmer");
  });

  it("reports a stalled preview and keeps export unavailable", () => {
    const html = renderToStaticMarkup(
      <PrintPreviewToolbar
        renderState="stalled"
        pageCount={0}
        isExporting={false}
        onExport={vi.fn()}
      />,
    );

    expect(html).toContain("プレビューの準備に失敗しました");
    expect(html).toContain("紙面の準備が終わると出力できます");
    expect(html).toContain("disabled");
    expect(html).not.toContain("print-preview-toolbar-meta-shimmer");
  });

  it("disables export when the runtime prerequisite is unavailable", () => {
    const html = renderToStaticMarkup(
      <PrintPreviewToolbar
        renderState="ready"
        pageCount={2}
        isExporting={false}
        exportUnavailableReason="PDFの出力はデスクトップ版で使えます"
        onExport={vi.fn()}
      />,
    );

    expect(html).toContain("PDFの出力はデスクトップ版で使えます");
    expect(html).toContain("disabled");
  });
});
