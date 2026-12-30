"use client";

import { collectFixedLines, withFixedLineAnchorTops } from "@/components/editor/page-canvas/fixed-lines";
import { sheetBackgrounds } from "@/components/editor/page-canvas/whiteboard-background";
import { probeFlow } from "@/components/editor/page-canvas/flow-probe";
import { buildRenderUnits } from "@/components/editor/page-canvas/render-units";
import { PageRunningRegionView } from "@/components/editor/PageRunningRegionView";
import { HeadingNumberingProvider } from "@/components/editor/text-flow/HeadingNumberingContext";
import { ProblemNumberingProvider } from "@/components/editor/text-flow/ProblemNumberingContext";
import { measureDrawnBlocks } from "@/components/print/print-flow/measure-drawn-blocks";
import { planPrintPages, type PrintPagePiece } from "@/components/print/print-flow/plan-print-pages";
import { PrintNaturalFlow, PrintPagePieces } from "@/components/print/print-flow/print-flow-view";
import {
  getDocumentOverlayReferenceScope,
  getPageMetrics,
  normalizeOverlaySnapshot,
  PAGE_GAP_PX,
  type OutputProfileName,
  type PageOverlay,
  type SigmaDocument,
} from "@/features/document";
import {
  getShapeBounds,
  moveShape,
  resolveShapesPosition,
  type MeasuredBlock,
} from "@/features/drawing";
import { MathEnvironmentValueProvider, PageColumnRules } from "@/features/rendering/adapters/react";
import { exportOverlaySvg } from "@/features/rendering/adapters/svg";
import type { ProblemDisplayFilter } from "@/features/rendering/core";
import { collectManualBreakHostIds } from "@/features/text-editing";
import { observeCornerBoxReferenceHeights } from "@/lib/box-blocks";
import { resolveDocumentTitle } from "@/lib/document-title";
import { collectBlocksById } from "@/lib/document-tree";
import { getHeadingNumberMap } from "@/lib/heading-numbering";
import { useT } from "@/lib/i18n/react";
import { createId } from "@/lib/id";
import { createMathRenderEnvironment } from "@/lib/math-environment";
import { getPrintableDocument } from "@/lib/print-renderer";
import { getProblemNumberMap } from "@/lib/problem-numbering";
import { expandInkOverlay } from "@/lib/notebook-ink";
import { useCustomFonts } from "@/lib/use-custom-fonts";
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

const PRINT_CORNERBOX_SELECTOR = ".print-box-block.box-frame--corner[data-box-style='cornerbox']";
const OVERLAY_PAGE_EXTENT_EPSILON_PX = 12;
const NO_PIECES: readonly PrintPagePiece[] = [];
const NO_BLOCK_RECTS: ReadonlyMap<string, MeasuredBlock> = new Map();

interface PrintPagesState {
  key: string;
  /** 片の中身。測り直しても同じなら、描き直さない。 */
  signature: string;
  pages: PrintPagePiece[][];
}

interface PrintBlockRectsState {
  key: string;
  rects: Map<string, MeasuredBlock>;
}

interface PrintPreviewProps {
  document: SigmaDocument;
  profile: OutputProfileName;
  displayMode?: PrintPreviewDisplayMode;
}

export type PrintPreviewDisplayMode = "vertical" | "spread" | "grid";

interface PrintPreviewPageNavigatorProps {
  document: SigmaDocument;
  profile?: OutputProfileName;
  activePageNumber: number;
  onPageSelect?: (pageNumber: number) => void;
  className?: string;
  style?: CSSProperties;
}

interface PrintPreviewPageFrameArgs {
  page: { id: string; number: number };
  totalPages: number;
  pageNode: ReactNode;
}

interface PrintPreviewSurfaceProps extends PrintPreviewProps {
  stackClassName?: string;
  renderPageFrame?: (args: PrintPreviewPageFrameArgs) => ReactNode;
}

export interface SigmaDocPrintSurfaceProps {
  document: SigmaDocument;
  /**
   * 参照を引くためだけに読む、射影する前の文書 (出力の設定や `visibleParts` で絞る前)。グラフの参照元の表は、
   * 見せない部分にあってもここから引く。ここから描くものは無い。
   */
  referenceDocument: SigmaDocument;
  /** 見せる問題の部分。渡さなければ全部見せる。中身の無い部分の行も、ここで隠せば出ない。 */
  problemDisplay?: ProblemDisplayFilter;
  displayMode?: PrintPreviewDisplayMode;
  includePrintPageStyle?: boolean;
  stackClassName?: string;
  renderPageFrame?: (args: PrintPreviewPageFrameArgs) => ReactNode;
}

export function PrintPreview(props: PrintPreviewProps) {
  useCustomFonts();
  return <PrintPreviewSurface {...props} />;
}

export function PrintPreviewPageNavigator({
  document,
  profile = "teacher",
  activePageNumber,
  onPageSelect,
  className,
  style,
}: PrintPreviewPageNavigatorProps) {
  const t = useT("print");
  const renderPageFrame = useCallback(({ page, totalPages, pageNode }: PrintPreviewPageFrameArgs) => {
    const selected = page.number === activePageNumber;
    const selectPage = () => onPageSelect?.(page.number);
    const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Enter" && event.key !== " ") {
        return;
      }

      event.preventDefault();
      selectPage();
    };

    return (
      <div
        key={page.id}
        className={`print-preview-page-nav-item ${selected ? "selected" : ""}`}
        role="listitem"
      >
        <div
          className="print-preview-page-nav-button"
          role="button"
          tabIndex={0}
          aria-current={selected ? "page" : undefined}
          aria-label={t("pagination.page", { page: page.number, total: totalPages })}
          onClick={selectPage}
          onKeyDown={handleKeyDown}
        >
          <div className="print-preview-page-nav-viewport" aria-hidden="true">
            <div className="print-preview-page-nav-scaler">
              {pageNode}
              <span className="print-preview-page-nav-paper-selection" />
            </div>
            <span className="print-preview-page-nav-label">-{page.number}-</span>
          </div>
        </div>
      </div>
    );
  }, [activePageNumber, onPageSelect, t]);

  return (
    <div
      className={["print-preview-page-navigator", className].filter(Boolean).join(" ")}
      data-print-page-navigator="true"
      role="list"
      aria-label={t("pagination.preview")}
      style={style}
    >
      <PrintPreviewSurface
        document={document}
        profile={profile}
        displayMode="vertical"
        stackClassName="print-page-nav-stack"
        renderPageFrame={renderPageFrame}
      />
    </div>
  );
}

function PrintPreviewSurface({
  document,
  profile,
  displayMode = "vertical",
  stackClassName,
  renderPageFrame,
}: PrintPreviewSurfaceProps) {
  const t = useT("print");
  const printable = useMemo(() => getPrintableDocument(document, profile, t), [document, profile, t]);
  return (
    <SigmaDocPrintSurface
      document={printable}
      referenceDocument={document}
      displayMode={displayMode}
      stackClassName={stackClassName}
      renderPageFrame={renderPageFrame}
    />
  );
}

/**
 * UI-free SigmaDoc page renderer shared by the desktop page navigator and the
 * embeddable read-only viewer. The caller owns validation and any output-profile
 * projection; this component renders the supplied document as-is.
 *
 * ページ割りは、編集画面・PDF と同じ 1 つの仕組みに任せる (docs/flow-pagination-architecture.md)。本文を見えない層に
 * 自然な流れで置いて `probeFlow` で測り、`planPrintPages` が返した片をページごとに描く。ここに別の数え方を足さない。
 */
export function SigmaDocPrintSurface({
  document: printable,
  referenceDocument,
  problemDisplay,
  displayMode = "vertical",
  includePrintPageStyle = true,
  stackClassName,
  renderPageFrame,
}: SigmaDocPrintSurfaceProps) {
  const mathFractionSizing = printable.metadata.mathFractionSizing ?? "uniform";
  // 公開ビューア (`@sigma-studio/viewer`) はこのコンポーネントを直接 print surface に使うので、
  // Provider をここに置かないと publish 済み教材で前文マクロが一切効かない。
  // 図形 SVG の書き出しは React の外なので、同じ環境オブジェクトを明示的に渡す。
  const mathEnvironment = useMemo(
    () => createMathRenderEnvironment(printable.metadata.texPreamble, mathFractionSizing),
    [mathFractionSizing, printable.metadata.texPreamble],
  );
  const layout = printable.pageLayout!;
  const metrics = useMemo(() => getPageMetrics(layout), [layout]);
  const pageStride = metrics.page.heightPx + PAGE_GAP_PX;
  const problemNumbers = useMemo(() => getProblemNumberMap(printable.content), [printable.content]);
  const headingNumbers = useMemo(
    () => getHeadingNumberMap(printable.content, printable.metadata.headingNumbering),
    [printable.content, printable.metadata.headingNumbering],
  );
  const units = useMemo(
    () => buildRenderUnits(
      printable.content, null, null, printable.metadata.headingNumbering, problemDisplay, null, problemNumbers,
    ),
    [printable.content, printable.metadata.headingNumbering, problemDisplay, problemNumbers],
  );
  const manualBreaks = useMemo(() => ({
    breakIds: new Set(
      [...collectBlocksById(printable.content).values()].flatMap((block) => (
        "pagination" in block && block.pagination?.break === true ? [block.id] : []
      )),
    ),
    breakHostIds: collectManualBreakHostIds(printable.content),
    // 固定行も文書から読む (編集画面・PDF と同じ指定)。
    fixedLines: collectFixedLines(printable.content),
  }), [printable.content]);
  const surfaceId = useSurfaceId();
  const stackRef = useRef<HTMLElement | null>(null);
  const flowRef = useRef<HTMLDivElement | null>(null);
  const contentKey = useMemo(() => JSON.stringify([printable.content, problemDisplay]), [printable.content, problemDisplay]);
  const layoutKey = useMemo(() => JSON.stringify(layout), [layout]);
  const measurementKey = `${contentKey}\n${layoutKey}`;
  const [measured, setMeasured] = useState<PrintPagesState | null>(null);
  const [measurementRevision, setMeasurementRevision] = useState(0);
  const activePages = measured?.key === measurementKey ? measured.pages : null;
  const [blockRects, setBlockRects] = useState<PrintBlockRectsState | null>(null);
  const measuredBlockRects = blockRects?.key === measurementKey ? blockRects.rects : NO_BLOCK_RECTS;
  // 手書き (2.1) の層は線に広げて描く。置き場所は文字の位置を測れないので、描いた時の座標のまま。
  const resolvedOverlay = useMemo(
    () => resolvePrintOverlay(layout.overlay && expandInkOverlay(layout.overlay, printable.ink), measuredBlockRects),
    [layout.overlay, printable.ink, measuredBlockRects],
  );
  const referenceScope = useMemo(() => getDocumentOverlayReferenceScope(referenceDocument), [referenceDocument]);
  const pageCount = Math.max(
    activePages?.length ?? 1,
    getOverlayPageCount(resolvedOverlay, metrics.page.heightPx, pageStride),
  );
  // The static viewer uses the section markers already placed by the print plan. Blank
  // sections have a zero-height shell, and a continuation inherits its section's paper.
  const papers = useMemo(() => {
    const sectionPages: Record<string, number> = Object.create(null);
    for (const [index, pieces] of (activePages ?? []).entries()) {
      for (const piece of pieces) if (piece.kind === "shell") sectionPages[piece.unitId] = index;
    }
    return sheetBackgrounds(printable.content, layout.background, pageCount, sectionPages, {
      width: metrics.page.widthPx, height: metrics.page.heightPx,
    });
  }, [activePages, layout.background, metrics, pageCount, printable.content]);
  const pageStyle = {
    "--print-page-width": `${metrics.page.widthMm}mm`,
    "--print-page-height": `${metrics.page.heightMm}mm`,
  } as CSSProperties;

  useLayoutEffect(() => {
    const stackRoot = stackRef.current;
    if (!stackRoot) {
      return;
    }

    return observeCornerBoxReferenceHeights(stackRoot, PRINT_CORNERBOX_SELECTOR);
  }, [contentKey, layoutKey, activePages]);

  useLayoutEffect(() => {
    const flow = flowRef.current;
    if (!flow) {
      return;
    }

    let active = true;
    let frameId: number | null = null;
    const requestMeasurement = () => {
      if (!active || frameId !== null) {
        return;
      }
      frameId = window.requestAnimationFrame(() => {
        frameId = null;
        setMeasurementRevision((revision) => revision + 1);
      });
    };

    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(requestMeasurement) : null;
    observer?.observe(flow);
    void document.fonts?.ready.then(requestMeasurement);

    return () => {
      active = false;
      observer?.disconnect();
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
    };
  }, [contentKey, layoutKey]);

  useLayoutEffect(() => {
    const flow = flowRef.current;
    if (!flow) {
      return;
    }

    const tree = probeFlow(flow, {
      // ホストのページが紙面ごと縮めて見せていても、紙面の px で読む。`offsetWidth` は整数に丸まるので使わない。
      // 隠れている間は幅が無い。見えたときに ResizeObserver が測り直す。
      zoomFactor: flow.getBoundingClientRect().width / metrics.page.widthPx || 1,
      ...manualBreaks,
    });
    const pages = planPrintPages(tree, units, metrics);
    const signature = JSON.stringify(pages);
    setMeasured((current) => (
      current?.key === measurementKey && current.signature === signature ? current : { key: measurementKey, signature, pages }
    ));
  }, [manualBreaks, measurementKey, measurementRevision, metrics, units]);

  // 図形の固定先は、描いたページの本文から読む。図形は本文の配置に影響しないので、ページ割りには戻らない。
  const hasOverlayShapes = (layout.overlay?.overlaySnapshot?.shapes.length ?? 0) > 0;
  useLayoutEffect(() => {
    const stackRoot = stackRef.current;
    if (!stackRoot || !activePages || !hasOverlayShapes) {
      return;
    }

    // 固定行の段落に固定した図形は、編集画面と同じく固定した基準線から吊る。
    const rects = withFixedLineAnchorTops(
      measureDrawnBlocks(stackRoot, metrics.page.widthPx, metrics.page.heightPx, pageStride),
      manualBreaks.fixedLines,
      { stride: pageStride, contentTop: metrics.margins.topPx },
    );
    setBlockRects((current) => (
      current?.key === measurementKey && sameBlockRectMap(current.rects, rects) ? current : { key: measurementKey, rects }
    ));
  }, [
    activePages,
    hasOverlayShapes,
    manualBreaks.fixedLines,
    measurementKey,
    measurementRevision,
    metrics.margins.topPx,
    metrics.page.heightPx,
    metrics.page.widthPx,
    pageStride,
  ]);

  return (
    <MathEnvironmentValueProvider environment={mathEnvironment}>
    <ProblemNumberingProvider numbers={problemNumbers}>
    <HeadingNumberingProvider numbers={headingNumbers}>
    <article
      ref={stackRef}
      className={["print-page-stack", `layout-${displayMode}`, stackClassName].filter(Boolean).join(" ")}
      data-print-preview-layout={displayMode}
      data-print-preview-page-count={String(pageCount)}
      style={pageStyle}
    >
      {includePrintPageStyle ? (
        <style>{`@media print { @page { size: ${metrics.page.widthMm}mm ${metrics.page.heightMm}mm; margin: 0; } }`}</style>
      ) : null}
      {Array.from({ length: pageCount }, (_, index) => {
        const page = { id: `page_${index + 1}`, number: index + 1 };
        // ページは viewBox をずらして切り出さず、図形のほうをページの左上が原点になるように動かす。WebKit (Safari) は
        // foreignObject の中の層 (グラフ・文字・数式) に viewBox のずらしを当てず、2 ページ目からの図がページの外に
        // 描かれて消える (WebKit Bug 23113。流す形の `flow-figures.ts` と同じ)。
        const pageTopPx = (page.number - 1) * pageStride;
        const pageOverlay = resolvedOverlay?.overlaySnapshot ? {
          shapes: resolvedOverlay.overlaySnapshot.shapes.map((shape) => moveShape(shape, 0, -pageTopPx)),
          assets: resolvedOverlay.overlaySnapshot.assets,
        } : undefined;
        const pageSize = { width: metrics.page.widthPx, height: metrics.page.heightPx };
        const pageSvgOptions = {
          mathEnvironment,
          viewportPaddingPx: 0,
          referenceScope,
          idPrefix: `${surfaceId}-page-${page.number}-`,
          printed: true,
        };
        const backgroundSvg = pageOverlay
          ? exportOverlaySvg(pageOverlay.shapes, pageOverlay.assets, pageSize, { ...pageSvgOptions, stackLayer: "background" })
          : undefined;
        const foregroundSvg = pageOverlay
          ? exportOverlaySvg(pageOverlay.shapes, pageOverlay.assets, pageSize, { ...pageSvgOptions, stackLayer: "foreground" })
          : undefined;

        const pageNode = (
          <section
            key={page.id}
            className="print-a4-page"
            style={papers[index] ? { ...pageStyle, ...papers[index], backgroundOrigin: "border-box", printColorAdjust: "exact" } : pageStyle}
          >
            <PageColumnRules metrics={metrics} pageNumber={page.number} />
            <PageRunningRegionView
              region={layout.header}
              kind="header"
              title={resolveDocumentTitle(printable)}
              pageNumber={page.number}
              totalPages={pageCount}
              pageNumberStart={layout.pageNumberStart}
              metrics={metrics}
              mathFractionSizing={mathFractionSizing}
            />
            <PageRunningRegionView
              region={layout.footer}
              kind="footer"
              title={resolveDocumentTitle(printable)}
              pageNumber={page.number}
              totalPages={pageCount}
              pageNumberStart={layout.pageNumberStart}
              metrics={metrics}
              mathFractionSizing={mathFractionSizing}
            />
            {backgroundSvg && (
              <div
                className="print-page-overlay-layer background"
                dangerouslySetInnerHTML={{ __html: backgroundSvg }}
              />
            )}
            <div className="print-page-content-layer">
              <PrintPagePieces
                pieces={activePages?.[index] ?? NO_PIECES}
                units={units}
                metrics={metrics}
                mathFractionSizing={mathFractionSizing}
              />
            </div>
            {foregroundSvg && (
              <div
                className="print-page-overlay-layer foreground"
                dangerouslySetInnerHTML={{ __html: foregroundSvg }}
              />
            )}
          </section>
        );

        return renderPageFrame
          ? renderPageFrame({ page, totalPages: pageCount, pageNode })
          : pageNode;
      })}
      <div className="print-measure-layer" aria-hidden="true">
        <PrintNaturalFlow units={units} metrics={metrics} mathFractionSizing={mathFractionSizing} flowRef={flowRef} />
      </div>
    </article>
    </HeadingNumberingProvider>
    </ProblemNumberingProvider>
    </MathEnvironmentValueProvider>
  );
}

const subscribeToNothing = () => () => undefined;
const getServerInstanceId = () => "";

/**
 * 図の SVG の id に付ける、この紙面だけの接頭辞。SVG の `url(#…)` はページで最初の同じ id を指すので、同じ
 * ページのほかの紙面と重なると、その矢じりや切り抜きで描かれる。
 *
 * `useId` が重ならないのは、1 つの React が描く 1 つの根の中だけである (React ごと束ねた script を 2 つ
 * 読み込んだページや、別々にハイドレーションした根では重なる)。そこで紙面ごとの乱数を足す。サーバーの HTML と
 * ハイドレーションの最初の描画は `useId` だけで揃え、乱数はその後に足す。
 */
function useSurfaceId(): string {
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [createdId] = useState(() => `-${createId("surface")}`);
  const instanceId = useSyncExternalStore(subscribeToNothing, () => createdId, getServerInstanceId);
  return `${reactId}${instanceId}`;
}

function resolvePrintOverlay(
  overlay: PageOverlay | undefined,
  blockRects: ReadonlyMap<string, MeasuredBlock>,
): PageOverlay | undefined {
  if (!overlay?.overlaySnapshot) {
    return overlay;
  }

  const snapshot = normalizeOverlaySnapshot(overlay.overlaySnapshot);
  const shapes = resolveShapesPosition(snapshot.shapes, blockRects);
  return {
    ...overlay,
    overlaySnapshot: {
      ...snapshot,
      shapes,
    },
  };
}

/** 図形だけが下のページにあるときも、その紙を出す。 */
function getOverlayPageCount(
  overlay: PageOverlay | undefined,
  pageHeightPx: number,
  pageStridePx: number,
): number {
  const bottom = (overlay?.overlaySnapshot?.shapes ?? []).reduce((lowest, shape) => {
    if (shape.hidden) {
      return lowest;
    }
    const bounds = getShapeBounds(shape);
    return Math.max(lowest, bounds.y + bounds.h);
  }, 0);
  return bottom > pageHeightPx + OVERLAY_PAGE_EXTENT_EPSILON_PX
    ? Math.ceil((bottom - pageHeightPx - OVERLAY_PAGE_EXTENT_EPSILON_PX) / pageStridePx) + 1
    : 1;
}

function sameBlockRectMap(current: Map<string, MeasuredBlock>, next: Map<string, MeasuredBlock>): boolean {
  if (current.size !== next.size) {
    return false;
  }

  for (const [id, rect] of next) {
    const currentRect = current.get(id);
    if (
      !currentRect ||
      Math.abs(currentRect.top - rect.top) > 0.5 ||
      Math.abs((currentRect.left ?? 0) - (rect.left ?? 0)) > 0.5 ||
      Math.abs((currentRect.width ?? 0) - (rect.width ?? 0)) > 0.5 ||
      Math.abs((currentRect.height ?? 0) - (rect.height ?? 0)) > 0.5
    ) {
      return false;
    }
  }

  return true;
}
