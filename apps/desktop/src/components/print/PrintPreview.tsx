"use client";
import { PageColumnRules } from "@/features/rendering/adapters/react";

import { ProblemNumberingProvider } from "@/components/editor/text-flow/ProblemNumberingContext";

import {
  getMeasuredLineBreakOffsets,
  measureBlockTops,
  measureElementLineBoxes,
} from "@/components/editor/overlay-canvas/anchor";
import { PageRunningRegionView } from "@/components/editor/PageRunningRegionView";
import {
  buildProblemAreaPrintUnits,
  FixedSectionColumnsProvider,
  PrintBlock,
  type PrintContentUnit,
  type PrintPaginatedColumn,
} from "@/components/print/print-static-blocks";
import { getLayoutSectionColumns, migrateLegacyLayoutColumns } from "@/features/text-editing/model";
import {
  HeadingNumberingProvider,
} from "@/components/editor/text-flow/HeadingNumberingContext";
import { createFixedColumnWidth, getSafeProblemAreaMinHeightPx, resolveFlowFragmentStep } from "@/features/rendering/core";
import {
  blockSpaceAfterPx,
  getDocumentOverlayReferenceScope,
  normalizeOverlaySnapshot,
  estimateBlockHeightPx,
  getPageMetrics,
  MM_TO_PX,
  PAGE_GAP_PX,
  type SigmaBlock,
  type SigmaDocument,
  type OutputProfileName,
  type PageOverlay,
  type ProblemAreaBlock,
  type RichBlock,
} from "@/features/document";
import {
  getShapeBounds,
  moveShape,
  resolveShapesPosition,
  type MeasuredBlock,
} from "@/features/drawing";
import { MathEnvironmentValueProvider } from "@/features/rendering/adapters/react";
import { exportOverlaySvg } from "@/features/rendering/adapters/svg";
import { createMathRenderEnvironment } from "@/lib/math-environment";
import { hasManualBreakInside, isProblemAreaFlowEligible } from "@/features/rendering/core";
import { getProblemNumberMap } from "@/lib/problem-numbering";
import { getHeadingNumberMap } from "@/lib/heading-numbering";
import { getPrintableDocument } from "@/lib/print-renderer";
import { useT } from "@/lib/i18n/react";
import { createId } from "@/lib/id";
import {
  boxBlockHasHeader,
  boxFrameChromeInsetPx,
  observeCornerBoxReferenceHeights,
  resolveBoxFrame,
} from "@/lib/box-blocks";
import {
  getPrintProblemFrameFragmentChromeHeightMm,
  type ProblemFrameFragmentRole,
} from "@/lib/problem-frame";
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
const MAX_PRINT_PAGES = 1_000;
const MAX_PRINT_SLICES_PER_BLOCK = 1_000;
const MAX_PRINT_SLICES_PER_PAGINATION = 10_000;

interface PrintFragmentBudget {
  remainingSlices: number;
}

export type { PrintContentUnit } from "@/components/print/print-static-blocks";

interface PrintPaginatedPage {
  id: string;
  number: number;
  blocks: PrintContentUnit[];
  columns: PrintPaginatedColumn[];
  estimatedContentHeightPx: number;
  oversizedBlockIds: string[];
}

/** 測った高さ (`getBoundingClientRect`) に入っていない、ブロックの余白 (px)。 */
interface PrintBlockSpacing {
  /** 外の余白。隣と相殺する前の値で、並べて残る量は `stackFlowBoxes` だけが決める。 */
  marginTop: number;
  marginBottom: number;
  /** そのうち、自分の余白を 0 にしても残る、中の余白 (箇条書きの項目の余白)。 */
  innerMarginTop: number;
  innerMarginBottom: number;
  /** 囲み枠だけ: 枠の縁から最初の中身まで (枠線・内側の余白・見出し) と、最後の中身から下の縁まで。 */
  insetTop?: number;
  insetBottom?: number;
  /** 囲み枠だけ: 見出しの札が、枠の上の縁より上に出ている高さ。枠を切って描くときも、この分から見せる。 */
  overhangTop?: number;
}

/**
 * 縦に積むもの 1 つの寸法 (px)。段・問題の領域・囲み枠・段組の列のどこに置くときも、収まるかの判定と置いた後の高さを、
 * この箱を `stackFlowBoxes` で積んだ同じ値から出す。
 */
interface PrintFlowBox {
  marginTop: number;
  /** 枠線と内側の余白を含む高さ (border box)。 */
  height: number;
  marginBottom: number;
  /** 先頭と末尾の余白を 0 にする入れ物 (囲み枠など) に入れても、中に残る余白。 */
  innerMarginTop: number;
  innerMarginBottom: number;
  /** `height` の末尾にある、段の下にはみ出しても字の切れない空き。収まるかの判定から除く。 */
  blankBelow: number;
}

interface PrintContentMeasurement {
  height: number;
  /** 以下は、この単位とその中のブロックを id で引く。 */
  descendantHeights: Map<string, number>;
  spacing: Map<string, PrintBlockSpacing>;
  breakOffsets: Map<string, number[]>;
}

interface PrintMeasurementState {
  key: string;
  pages: PrintPaginatedPage[];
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
  page: PrintPaginatedPage;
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
 * UI-free SigmaDoc page renderer shared by the desktop print preview and the
 * embeddable read-only viewer. The caller owns validation and any output-profile
 * projection; this component renders the supplied document as-is.
 */
export function SigmaDocPrintSurface({
  document: printable,
  referenceDocument,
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
  const metrics = getPageMetrics(layout);
  const pageStride = metrics.page.heightPx + PAGE_GAP_PX;
  const printContent = useMemo(() => buildPrintContent(printable.content), [printable.content]);
  const problemNumbers = useMemo(() => getProblemNumberMap(printable.content), [printable.content]);
  const headingNumbers = useMemo(
    () => getHeadingNumberMap(printable.content, printable.metadata.headingNumbering),
    [printable.content, printable.metadata.headingNumbering],
  );
  const surfaceId = useSurfaceId();
  const stackRef = useRef<HTMLElement | null>(null);
  const measureRef = useRef<HTMLDivElement | null>(null);
  const estimatedPrintContentHeights = useMemo(
    () => printContent.map((unit) => estimatePrintContentUnitHeight(unit, metrics.content.heightPx)),
    [metrics.content.heightPx, printContent],
  );
  const fallbackContentPages = useMemo(
    () => paginateMeasuredPrintBlocks(
      printContent,
      estimatedPrintContentHeights,
      metrics.flow.columnCount,
      metrics.content.heightPx,
      0,
      new Map(),
      metrics.flow.columnGapMm,
    ),
    [estimatedPrintContentHeights, metrics.content.heightPx, metrics.flow.columnCount, metrics.flow.columnGapMm, printContent],
  );
  const contentKey = useMemo(() => JSON.stringify(printContent), [printContent]);
  const layoutKey = useMemo(() => JSON.stringify(layout), [layout]);
  const measurementKey = `${contentKey}\n${layoutKey}`;
  const emptyBlockRects = useMemo(() => new Map<string, MeasuredBlock>(), []);
  const [measurement, setMeasurement] = useState<PrintMeasurementState | null>(null);
  const [measurementRevision, setMeasurementRevision] = useState(0);
  const activeMeasurement = measurement?.key === measurementKey ? measurement : null;
  const contentPages = activeMeasurement?.pages ?? fallbackContentPages;
  const [blockRects, setBlockRects] = useState<PrintBlockRectsState | null>(null);
  const measuredBlockRects = blockRects?.key === measurementKey ? blockRects.rects : emptyBlockRects;
  const resolvedOverlay = useMemo(
    () => resolvePrintOverlay(layout.overlay, measuredBlockRects),
    [layout.overlay, measuredBlockRects],
  );
  const referenceScope = useMemo(() => getDocumentOverlayReferenceScope(referenceDocument), [referenceDocument]);
  const pages = useMemo(
    () => extendPagesForOverlay(
      contentPages,
      resolvedOverlay,
      metrics.flow.columnCount,
      metrics.page.heightPx,
      pageStride,
    ),
    [contentPages, metrics.flow.columnCount, metrics.page.heightPx, pageStride, resolvedOverlay],
  );
  const pageStyle = {
    "--print-page-width": `${metrics.page.widthMm}mm`,
    "--print-page-height": `${metrics.page.heightMm}mm`,
    "--print-margin-top": `${metrics.margins.topPx}px`,
    "--print-margin-right": `${metrics.margins.rightPx}px`,
    "--print-margin-bottom": `${metrics.margins.bottomPx}px`,
    "--print-margin-left": `${metrics.margins.leftPx}px`,
    "--print-column-count": String(metrics.flow.columnCount),
    "--print-column-gap": `${metrics.flow.columnGapMm}mm`,
    "--print-content-side-inset": `${PRINT_CONTENT_SIDE_INSET_PX}px`,
    // 本文が折り返す幅。測る層も、ページのどの段も、この式で組む。
    "--print-column-width": createFixedColumnWidth(1 / metrics.flow.columnCount, metrics.flow.columnCount, `${metrics.flow.columnGapMm}mm`),
  } as CSSProperties;

  useLayoutEffect(() => {
    const stackRoot = stackRef.current;
    if (!stackRoot) {
      return;
    }

    return observeCornerBoxReferenceHeights(stackRoot, PRINT_CORNERBOX_SELECTOR);
  }, [contentKey, layoutKey]);

  useLayoutEffect(() => {
    const measureRoot = measureRef.current;
    if (!measureRoot) {
      return;
    }

    let active = true;
    let frameId: number | null = null;
    const requestMeasurement = () => {
      if (!active || frameId !== null) {
        return;
      }
      const schedule = typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
        ? window.requestAnimationFrame.bind(window)
        : (callback: FrameRequestCallback) => window.setTimeout(callback, 0);
      frameId = schedule(() => {
        frameId = null;
        if (active) {
          setMeasurementRevision((revision) => revision + 1);
        }
      });
    };

    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(requestMeasurement) : null;
    observer?.observe(measureRoot);
    if (typeof document !== "undefined" && document.fonts) {
      void document.fonts.ready.then(requestMeasurement);
    }

    return () => {
      active = false;
      observer?.disconnect();
      if (frameId !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame?.(frameId);
        window.clearTimeout(frameId);
      }
    };
  }, [contentKey, layoutKey]);

  useLayoutEffect(() => {
    const measureRoot = measureRef.current;
    if (!measureRoot) {
      return;
    }

    const measurements = measurePrintContentUnits(measureRoot, printContent);
    const heights = measurements.map((measurement) => measurement.height);
    const measuredDescendantHeights = new Map(measurements.flatMap((measurement) => [...measurement.descendantHeights]));
    const measuredSpacing = new Map(measurements.flatMap((measurement) => [...measurement.spacing]));
    const measuredBlockBreakOffsets = new Map(measurements.flatMap((measurement) => [...measurement.breakOffsets]));
    const nextPages = paginateMeasuredPrintBlocks(
      printContent,
      heights,
      metrics.flow.columnCount,
      metrics.content.heightPx,
      0,
      measuredDescendantHeights,
      metrics.flow.columnGapMm,
      measuredBlockBreakOffsets,
      undefined,
      measuredSpacing,
    );

    setMeasurement((current) => (
      current?.key === measurementKey && samePrintPagination(current.pages, nextPages)
        ? current
        : { key: measurementKey, pages: nextPages }
    ));
  }, [
    contentKey,
    layoutKey,
    measurementKey,
    measurementRevision,
    metrics.content.heightPx,
    metrics.flow.columnCount,
    metrics.flow.columnGapMm,
    printContent,
  ]);

  // 図形の固定先は、描いたページの本文から読む。図形は本文の配置に影響しないので、ページ割りには戻らない。
  const hasOverlayShapes = (layout.overlay?.overlaySnapshot?.shapes.length ?? 0) > 0;
  useLayoutEffect(() => {
    const stackRoot = stackRef.current;
    if (!stackRoot || !activeMeasurement || !hasOverlayShapes) {
      return;
    }

    const rects = measureRenderedPageBlocks(stackRoot, metrics.page.widthPx, metrics.page.heightPx, pageStride);
    setBlockRects((current) => (
      current?.key === measurementKey && sameBlockRectMap(current.rects, rects) ? current : { key: measurementKey, rects }
    ));
  }, [
    activeMeasurement,
    hasOverlayShapes,
    measurementKey,
    measurementRevision,
    metrics.page.heightPx,
    metrics.page.widthPx,
    pageStride,
  ]);

  return (
    <MathEnvironmentValueProvider environment={mathEnvironment}>
    <ProblemNumberingProvider numbers={problemNumbers}>
    <HeadingNumberingProvider numbers={headingNumbers}>
    <FixedSectionColumnsProvider>
    <article
      ref={stackRef}
      className={["print-page-stack", `layout-${displayMode}`, stackClassName].filter(Boolean).join(" ")}
      data-print-preview-layout={displayMode}
      data-print-preview-page-count={String(pages.length)}
      style={pageStyle}
    >
      {includePrintPageStyle ? (
        <style>{`@media print { @page { size: ${metrics.page.widthMm}mm ${metrics.page.heightMm}mm; margin: 0; } }`}</style>
      ) : null}
      {pages.map((page) => {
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
            style={pageStyle}
          >
            <PageColumnRules metrics={metrics} pageNumber={page.number} />
            <PageRunningRegionView
              region={layout.header}
              kind="header"
              title={printable.metadata.title}
              pageNumber={page.number}
              totalPages={pages.length}
              pageNumberStart={layout.pageNumberStart}
              metrics={metrics}
              mathFractionSizing={mathFractionSizing}
            />
            <PageRunningRegionView
              region={layout.footer}
              kind="footer"
              title={printable.metadata.title}
              pageNumber={page.number}
              totalPages={pages.length}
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
                {getPageFullSpanBlocks(page).map((unit, index) => (
                  <div className="print-page-full-span-block" key={`${page.id}-full-${unit.id}-${index}`}>
                    <PrintBlock unit={unit} columnGapMm={metrics.flow.columnGapMm} mathFractionSizing={mathFractionSizing} />
                  </div>
                ))}
                <div className="print-page-columns">
                  {page.columns.map((column) => (
                    <div className="print-page-column" key={`${page.id}-${column.id}`}>
                    {getColumnFlowBlocks(column).map((unit, index) => (
                      <PrintBlock
                        key={`${unit.id}-${index}`}
                        unit={unit}
                        columnGapMm={metrics.flow.columnGapMm}
                        mathFractionSizing={mathFractionSizing}
                      />
                    ))}
                  </div>
                ))}
              </div>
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
          ? renderPageFrame({ page, totalPages: pages.length, pageNode })
          : pageNode;
      })}
      <div className="print-measure-layer" ref={measureRef} style={pageStyle} aria-hidden="true">
        <div className="print-measure-content">
          {printContent.map((unit, index) => (
            <div
              className={isFullSpanPrintUnit(unit) ? "print-measure-unit is-full-span" : "print-measure-unit"}
              data-print-measure-index={index}
              key={`${unit.id}-${index}`}
            >
              <PrintBlock unit={unit} columnGapMm={metrics.flow.columnGapMm} mathFractionSizing={mathFractionSizing} />
            </div>
          ))}
        </div>
      </div>
    </article>
    </FixedSectionColumnsProvider>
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

export function buildPrintContent(content: SigmaBlock[]): PrintContentUnit[] {
  const problemNumbers = getProblemNumberMap(content);

  return content.flatMap((block): PrintContentUnit[] => {
    if (block.type !== "problem") {
      return [{
        type: "block",
        id: block.id,
        block,
        pagination: block.pagination,
      }];
    }

    return buildProblemAreaPrintUnits(block, problemNumbers.get(block.id));
  });
}

/** Delegates to the shared predicate in features/rendering/core; see isProblemAreaColumnBlockFlowEligible in page-canvas/render-units.ts for the editor mirror. */
function isFlowableProblemArea(
  unit: PrintContentUnit,
  gapFreeHeightPx: number,
  segmentHeightPx: number,
): boolean {
  return unit.type === "problemArea" && isProblemAreaFlowEligible({
    isFullSpan: unit.columnSpan === "full",
    isFramedArea: unit.hasFrame,
    blocks: unit.blocks,
    gapFreeHeightPx,
    segmentHeightPx,
  });
}

export function estimatePrintContentUnitHeight(unit: PrintContentUnit, contentHeightPx: number): number {
  if (unit.type === "block") {
    return estimateBlockHeightPx(unit.block);
  }

  if (unit.type === "boxFragment") {
    return unit.estimatedHeightPx;
  }

  if (unit.type === "layoutSectionFragment") {
    return unit.estimatedHeightPx;
  }

  if (unit.type === "blockSlice") {
    return unit.sliceHeight;
  }

  if (unit.type === "problemAreaFragment") {
    return unit.estimatedHeightPx;
  }

  return Math.max(
    unit.blocks.reduce((height, block) => height + estimateBlockHeightPx(block), 0),
    getSafeProblemAreaMinHeightPx(unit.minHeightMm ?? 0, contentHeightPx),
  );
}

/** Exported for `PrintPreview.test.tsx`: 紙面のページ割りを DOM 抜きで固定するため。 */
export function paginateMeasuredPrintBlocks(
  blocks: PrintContentUnit[],
  heights: number[],
  columnCount: number,
  contentHeightPx: number,
  firstPageHeaderHeightPx: number,
  measuredDescendantHeights: Map<string, number>,
  defaultColumnGapMm: number,
  measuredBlockBreakOffsets: Map<string, number[]> = new Map(),
  sharedFragmentBudget?: PrintFragmentBudget,
  measuredSpacing: ReadonlyMap<string, PrintBlockSpacing> = new Map(),
): PrintPaginatedPage[] {
  const spacingOf = (id: string) => measuredSpacing.get(id) ?? NO_PRINT_BLOCK_SPACING;
  const measuredFlowBox = (id: string, height: number, blankBelow: number): PrintFlowBox => {
    const { marginTop, marginBottom, innerMarginTop, innerMarginBottom } = spacingOf(id);
    return { marginTop, height, marginBottom, innerMarginTop, innerMarginBottom, blankBelow };
  };
  const childFlowBox = (child: SigmaBlock | RichBlock) => measuredFlowBox(
    child.id,
    getMeasuredOrEstimatedBlockHeight(child, measuredDescendantHeights),
    blockSpaceAfterPx(child),
  );
  const fragmentBudget = sharedFragmentBudget ?? { remainingSlices: MAX_PRINT_SLICES_PER_PAGINATION };
  const pages: PrintPaginatedPage[] = [];
  let pageNumber = 1;
  let columns = createEmptyPrintPage(pageNumber, columnCount).columns;
  let columnIndex = 0;
  let pageBudgetExhausted = false;

  const pageHasContent = () => columns.some((column) => column.blocks.length > 0);
  const pageHasColumnContent = () => columns.some((column) => column.blocks.some((block) => !isFullSpanPrintUnit(block)));
  const currentColumn = () => columns[columnIndex];
  const currentColumnHeight = () => Math.max(0, contentHeightPx - (pageNumber === 1 ? firstPageHeaderHeightPx : 0));
  const flushPage = (force = false) => {
    if (!force && !pageHasContent()) {
      return;
    }
    if (pages.length >= MAX_PRINT_PAGES - 1) {
      if (!pageBudgetExhausted) {
        pages.push({
          id: `page_${pageNumber}`,
          number: pageNumber,
          blocks: columns.flatMap((column) => column.blocks),
          columns,
          estimatedContentHeightPx: columns.reduce((height, column) => height + column.estimatedContentHeightPx, 0),
          oversizedBlockIds: columns.flatMap((column) => column.oversizedBlockIds),
        });
      }
      pageBudgetExhausted = true;
      return;
    }

    pages.push({
      id: `page_${pageNumber}`,
      number: pageNumber,
      blocks: columns.flatMap((column) => column.blocks),
      columns,
      estimatedContentHeightPx: columns.reduce((height, column) => height + column.estimatedContentHeightPx, 0),
      oversizedBlockIds: columns.flatMap((column) => column.oversizedBlockIds),
    });
    pageNumber += 1;
    columns = createEmptyPrintPage(pageNumber, columnCount).columns;
    columnIndex = 0;
  };
  const advanceColumn = () => {
    if (columnIndex < columnCount - 1) {
      columnIndex += 1;
      return;
    }

    flushPage();
    if (pageBudgetExhausted) {
      columnIndex = columnCount - 1;
    }
  };
  const advanceForExplicitBreak = () => {
    advanceColumn();
  };
  const columnHasFlowContent = (column: PrintPaginatedColumn) => column.blocks.some((unit) => !isFullSpanPrintUnit(unit));
  const pageContainsOnlyMatchingLead = (
    unit: Extract<PrintContentUnit, { type: "problemArea" }>,
  ) => {
    const placed = columns.flatMap((column) => column.blocks);
    return placed.length > 0 && placed.every((candidate) => (
      (candidate.type === "problemArea" || candidate.type === "problemAreaFragment")
      && candidate.area === "lead"
      && candidate.problemId === unit.problemId
    ));
  };
  const stackOnColumn = (column: PrintPaginatedColumn, box: PrintFlowBox) => stackFlowBoxes({
    ...EMPTY_FLOW_BOX,
    height: column.estimatedContentHeightPx,
    marginBottom: column.marginBelowPx,
  }, box);
  /** 今の段の続きに置いて、字も枠も段の下で切れないか。 */
  const fitsColumn = (column: PrintPaginatedColumn, box: PrintFlowBox) => (
    flowBoxInkHeight(stackOnColumn(column, box)) <= currentColumnHeight() + 0.5
  );
  const fitsCurrentColumn = (box: PrintFlowBox) => fitsColumn(currentColumn(), box);
  /** 空の段なら切れないか。1 ページ目だけ低い段 (段組の続き) とは比べない。 */
  const fitsEmptyColumn = (box: PrintFlowBox) => box.marginTop + flowBoxInkHeight(box) <= contentHeightPx + 0.5;
  /** 今の段の続きに、上の余白が `marginTop` のものを置ける高さ。 */
  const currentColumnRemainingHeight = (marginTop = 0) => Math.max(
    0,
    currentColumnHeight() - stackOnColumn(currentColumn(), { ...EMPTY_FLOW_BOX, marginTop }).height,
  );
  /** 今の段の続きに置けない間、次の段へ進む。ページ幅の領域しか無い段では、ほかの段にも空きが無いので次のページへ進む。 */
  const advanceWhile = (isBlocked: () => boolean) => {
    while (!pageBudgetExhausted && currentColumn().estimatedContentHeightPx > 0.5 && isBlocked()) {
      if (columnHasFlowContent(currentColumn())) {
        advanceColumn();
      } else {
        flushPage();
      }
    }
  };
  const advanceColumnFlow = (column: PrintPaginatedColumn, box: PrintFlowBox) => {
    const stacked = stackOnColumn(column, box);
    column.estimatedContentHeightPx = stacked.height;
    column.marginBelowPx = stacked.marginBottom;
  };
  const placeFlowUnit = (unit: PrintContentUnit, box: PrintFlowBox) => {
    const column = currentColumn();
    column.blocks.push(unit);
    advanceColumnFlow(column, box);
    if (box.height > currentColumnHeight()) {
      column.oversizedBlockIds.push(unit.id);
    }
  };
  /**
   * True when a box has a single child too tall to ever fit a full column, so it
   * cannot be split cleanly at child boundaries — the whole box must be split
   * visually (pixel-sliced) instead.
   */
  const boxHasOverTallChild = (boxBlock: Extract<SigmaBlock, { type: "boxBlock" }>) => {
    const spacing = spacingOf(boxBlock.id);
    const insets = getPrintBoxInsets(boxBlock, spacing);
    return boxBlock.blocks.some((child) => (
      (spacing.overhangTop ?? 0) + insets.top + trimFlowBox(childFlowBox(child)).height + insets.bottom > contentHeightPx + 0.5
    ));
  };
  const placeBreakableBox = (
    unit: Extract<PrintContentUnit, { type: "block" }>,
    unitBox: PrintFlowBox,
  ): boolean => {
    const boxBlock = unit.block;
    // Break the box whenever it does not fit the space remaining in the current
    // column (not only when it is taller than a whole column): a box flows like
    // body text, filling the rest of the current column/page and continuing,
    // open-edged, on the next.
    if (boxBlock.type !== "boxBlock" || boxBlock.blocks.length === 0) {
      return false;
    }

    if (fitsCurrentColumn(unitBox)) {
      return false;
    }

    const fragments: Array<Extract<PrintContentUnit, { type: "boxFragment" }>> = [];
    const spacing = spacingOf(boxBlock.id);
    const insets = getPrintBoxInsets(boxBlock, spacing);
    const childBoxes = boxBlock.blocks.map((child) => childFlowBox(child));
    // 断片の外の余白は、上に出た見出しの札の分だけ。中身の先頭と末尾の余白も 0 になる (`.print-box-fragment`・`.print-box-body`)。
    const fragmentBox = (content: PrintFlowBox, isFirstFragment: boolean): PrintFlowBox => ({
      ...EMPTY_FLOW_BOX,
      marginTop: isFirstFragment ? spacing.overhangTop ?? 0 : 0,
      height: (isFirstFragment ? insets.top : insets.openTop) + trimFlowBox(content).height + insets.bottom,
    });
    let childIndex = 0;

    while (childIndex < boxBlock.blocks.length) {
      const isFirstFragment = fragments.length === 0;
      advanceWhile(() => currentColumnRemainingHeight() < Math.min(72, currentColumnHeight() * 0.22));
      const firstChildBox = fragmentBox(childBoxes[childIndex], isFirstFragment);
      advanceWhile(() => !fitsCurrentColumn(firstChildBox) && firstChildBox.height <= currentColumnHeight() + 0.5);

      const firstChildIndex = childIndex;
      let content = childBoxes[childIndex];
      childIndex += 1;
      while (childIndex < boxBlock.blocks.length) {
        const extended = stackFlowBoxes(content, childBoxes[childIndex]);
        if (!fitsCurrentColumn(fragmentBox(extended, isFirstFragment))) {
          break;
        }
        content = extended;
        childIndex += 1;
      }

      const placedBox = fragmentBox(content, isFirstFragment);
      const fragment: Extract<PrintContentUnit, { type: "boxFragment" }> = {
        type: "boxFragment",
        id: `${boxBlock.id}:fragment:${fragments.length}`,
        sourceId: boxBlock.id,
        block: boxBlock,
        blocks: boxBlock.blocks.slice(firstChildIndex, childIndex),
        fragmentRole: "middle",
        estimatedHeightPx: placedBox.height,
        totalHeight: unitBox.height,
        includeTitle: isFirstFragment,
        marginTopPx: placedBox.marginTop,
        pagination: isFirstFragment ? unit.pagination : undefined,
      };
      fragments.push(fragment);
      placeFlowUnit(fragment, placedBox);

      if (childIndex < boxBlock.blocks.length) {
        advanceColumn();
      }
    }

    fragments.forEach((fragment, index) => {
      fragment.fragmentRole = fragments.length === 1
        ? "single"
        : index === 0
          ? "first"
          : index === fragments.length - 1
            ? "last"
            : "middle";
    });

    return true;
  };
  const placeOverTallBlock = (
    unit: Extract<PrintContentUnit, { type: "block" }>,
    unitBox: PrintFlowBox,
  ): void => {
    const totalHeight = unitBox.height;
    const breakOffsets = getBlockSliceBreakOffsets(
      unit.block,
      totalHeight,
      measuredDescendantHeights,
      measuredBlockBreakOffsets.get(unit.id),
    );
    const slices: Array<Extract<PrintContentUnit, { type: "blockSlice" }>> = [];
    let sliceTop = 0 - (spacingOf(unit.id).overhangTop ?? 0);
    let sliceIndex = 0;
    const sliceBudget = Math.min(MAX_PRINT_SLICES_PER_BLOCK, fragmentBudget.remainingSlices);
    if (sliceBudget <= 0) {
      placeFlowUnit(unit, unitBox);
      return;
    }

    for (let guard = 0; sliceTop < totalHeight - 0.5 && guard < sliceBudget - 1; guard += 1) {
      // Don't start a slice on the last sliver of a column — continue on the next one.
      advanceWhile(() => currentColumnRemainingHeight() < Math.min(48, currentColumnHeight() * 0.2));
      const available = Math.max(1, currentColumnRemainingHeight());
      const remaining = totalHeight - sliceTop;
      const step = resolveFlowFragmentStep({
        available,
        breakOffsets,
        fullSegmentHeight: currentColumnHeight(),
        remaining,
        sourceOffsetY: sliceTop,
      });
      if (step.advanceToNextSegment) {
        advanceColumn();
        continue;
      }
      const sliceHeight = step.height;

      const slice: Extract<PrintContentUnit, { type: "blockSlice" }> = {
        type: "blockSlice",
        id: `${unit.id}:slice:${sliceIndex}`,
        sourceId: unit.id,
        block: unit.block,
        sliceTop,
        sliceHeight,
        totalHeight,
        fragmentRole: "middle",
        pagination: sliceIndex === 0 ? unit.pagination : undefined,
      };
      slices.push(slice);
      fragmentBudget.remainingSlices -= 1;
      placeFlowUnit(slice, { ...EMPTY_FLOW_BOX, height: sliceHeight });
      sliceTop += sliceHeight;
      sliceIndex += 1;

      if (sliceTop < totalHeight - 0.5) {
        advanceColumn();
      }
    }

    if (sliceTop < totalHeight - 0.5) {
      const sliceHeight = totalHeight - sliceTop;
      const slice: Extract<PrintContentUnit, { type: "blockSlice" }> = {
        type: "blockSlice",
        id: `${unit.id}:slice:${sliceIndex}`,
        sourceId: unit.id,
        block: unit.block,
        sliceTop,
        sliceHeight,
        totalHeight,
        fragmentRole: "middle",
        pagination: sliceIndex === 0 ? unit.pagination : undefined,
      };
      slices.push(slice);
      fragmentBudget.remainingSlices -= 1;
      placeFlowUnit(slice, { ...EMPTY_FLOW_BOX, height: sliceHeight });
    }

    slices.forEach((slice, index) => {
      slice.fragmentRole = slices.length === 1
        ? "single"
        : index === 0
          ? "first"
          : index === slices.length - 1
            ? "last"
            : "middle";
    });

  };
  const createLayoutSectionFragments = (
    layoutSection: Extract<SigmaBlock, { type: "layoutSection" }>,
    fitsWhole: boolean,
    pagination?: SigmaBlock["pagination"],
    availableFirstHeightPx = currentColumnRemainingHeight(),
    fragmentChromeHeightPx = 0,
  ): Array<Extract<PrintContentUnit, { type: "layoutSectionFragment" }>> | null => {
    const containsBoxBlock = layoutSection.children.some((child) => child.type === "boxBlock");
    const childBreak = hasManualBreakInside(layoutSection.children);
    if (!containsBoxBlock && !childBreak && fitsWhole) {
      return null;
    }

    // 段ごとに、その段の子だけを別々にページへ割る。左の段から順に流すと、右の段の子が左の段の幅で描かれ
    // (測ったのは右の段の幅)、幅の違う段組で字が欠けるか重なる。
    const sectionColumns = getLayoutSectionColumns(migrateLegacyLayoutColumns(layoutSection));
    const sectionColumnCount = sectionColumns.length;
    const layoutColumnGapMm = layoutSection.layout.columnGapMm ?? defaultColumnGapMm;
    const sectionSegmentHeightPx = Math.max(1, contentHeightPx - fragmentChromeHeightPx);
    const availableSectionSegmentHeightPx = Math.max(
      0,
      Math.min(currentColumnHeight(), availableFirstHeightPx) - fragmentChromeHeightPx,
    );
    const firstSectionSegmentHeightPx = availableSectionSegmentHeightPx <= 0.5
      ? sectionSegmentHeightPx
      : availableSectionSegmentHeightPx;
    const columnPages = sectionColumns.map((children) => paginateMeasuredPrintBlocks(
      children.map((child): PrintContentUnit => ({
        type: "block",
        id: child.id,
        block: child,
        pagination: child.pagination,
      })),
      children.map((child) => (
        getMeasuredOrEstimatedBlockHeight(child, measuredDescendantHeights, Math.max(12, Math.floor(54 / sectionColumnCount)))
      )),
      1,
      sectionSegmentHeightPx,
      sectionSegmentHeightPx - firstSectionSegmentHeightPx,
      measuredDescendantHeights,
      layoutColumnGapMm,
      measuredBlockBreakOffsets,
      fragmentBudget,
      measuredSpacing,
    ));
    const fragmentCount = Math.max(1, ...columnPages.map((pages) => pages.length));
    const sectionPages = Array.from({ length: fragmentCount }, (_, fragmentIndex) => ({
      columns: columnPages.map((pages, columnIndex): PrintPaginatedColumn => ({
        ...(pages[fragmentIndex]?.columns[0] ?? createEmptyPrintPage(1, 1).columns[0]),
        id: `column_${columnIndex + 1}`,
        number: columnIndex + 1,
      })),
    }));
    const fragments = sectionPages.map((sectionPage, fragmentIndex): Extract<PrintContentUnit, { type: "layoutSectionFragment" }> => ({
      type: "layoutSectionFragment",
      id: `${layoutSection.id}:layout-fragment:${fragmentIndex}`,
      sourceId: layoutSection.id,
      block: layoutSection,
      columns: sectionPage.columns,
      fragmentRole: "middle",
      estimatedHeightPx: Math.max(
        32,
        ...sectionPage.columns.map((column) => column.estimatedContentHeightPx + column.marginBelowPx),
      ),
      columnGapMm: layoutColumnGapMm,
      pagination: fragmentIndex === 0 ? pagination : undefined,
    }));
    fragments.forEach((fragment, index) => {
      fragment.fragmentRole = fragments.length === 1
        ? "single"
        : index === 0 ? "first" : index === fragments.length - 1 ? "last" : "middle";
    });
    return fragments;
  };
  const placeFlowableProblemArea = (
    unit: Extract<PrintContentUnit, { type: "problemArea" }>,
    gapFreeHeightPx: number,
  ): boolean => {
    const safeMinHeightPx = getSafeProblemAreaMinHeightPx(unit.minHeightMm ?? 0, contentHeightPx);
    const hasReservationOnly = unit.blocks.length === 0 && safeMinHeightPx > 0;
    if ((!isFlowableProblemArea(unit, gapFreeHeightPx, contentHeightPx) && !hasReservationOnly) || (unit.blocks.length === 0 && !hasReservationOnly)) {
      return false;
    }

    // A full-span area has no "next column" to flow into — its only unit of
    // movement is a whole page, and every column must reserve the same height for
    // it (mirroring the atomic full-span placement above). A framed (non-full-span)
    // area behaves exactly like an ordinary flowable area otherwise.
    const isFullSpanFlow = unit.columnSpan === "full";
    const advanceAreaFlow = () => {
      if (isFullSpanFlow) {
        flushPage();
      } else {
        advanceColumn();
      }
    };

    const fragments: Array<Extract<PrintContentUnit, { type: "problemAreaFragment" }>> = [];
    const fragmentColumns: PrintPaginatedColumn[] = [];
    let emittedSliceContentBeforeFirstFragment = false;
    const insetPxForRole = (role: ProblemFrameFragmentRole) => (unit.hasFrame
      ? getPrintProblemFrameFragmentChromeHeightMm(unit.frameStyleId, role, unit.frameCustom, unit.areaLayout, unit.frame) * MM_TO_PX
      : (opensFragment(role) ? unit.areaLayout?.paddingPx?.top ?? 0 : 0) + (unit.areaLayout?.paddingPx?.bottom ?? 0));
    const ownSpacing = spacingOf(unit.id);
    const hasNumberColumn = unit.isFirstProblemArea && unit.problemNumber !== undefined;
    const numberHeight = hasNumberColumn
      ? (unit.numbering?.heightPx ?? unit.numberFontSize * (96 / 72) * 1.9) + (unit.numbering?.offsetYPx ?? 0)
      : 0;
    /** 中身 (積んだ `content`) を領域の断片 1 つに入れた箱。断片を置けるかの判定も、置いた後の高さも、ここから出す。 */
    const areaFragmentBox = (content: PrintFlowBox, role: ProblemFrameFragmentRole): PrintFlowBox => {
      // 教材で内側の余白を決めた領域は先頭と末尾の余白が 0 (`[data-problem-padding="explicit"]`)、枠の中と番号の横では
      // 中に残り、どれでもない領域では領域の余白と相殺して外に出る。
      const inner = unit.areaLayout?.paddingPx
        ? { ...trimFlowBox(content), blankBelow: 0 }
        : unit.hasFrame || hasNumberColumn
          ? { ...containFlowBox(content), blankBelow: 0 }
          : content;
      const contentHeight = Math.max(inner.height, opensFragment(role) ? numberHeight : 0);
      return {
        ...EMPTY_FLOW_BOX,
        marginTop: Math.max(
          inner.marginTop,
          opensFragment(role) ? Math.max(ownSpacing.marginTop, unit.areaLayout?.marginTopPx ?? 0) : 0,
        ),
        height: contentHeight + insetPxForRole(role),
        marginBottom: Math.max(
          inner.marginBottom,
          closesFragment(role) ? Math.max(ownSpacing.marginBottom, unit.areaLayout?.marginBottomPx ?? 0) : 0,
        ),
        blankBelow: Math.max(0, inner.blankBelow - (contentHeight - inner.height)),
      };
    };
    const nextRole = (isLast: boolean): ProblemFrameFragmentRole => (
      fragments.length === 0 && !emittedSliceContentBeforeFirstFragment
        ? (isLast ? "single" : "first")
        : (isLast ? "last" : "middle")
    );
    /** 今の段の続きに次の断片を置くとき、その中身に使える高さ。 */
    const fragmentCapacityPx = (role: ProblemFrameFragmentRole) => (
      currentColumnRemainingHeight(areaFragmentBox(EMPTY_FLOW_BOX, role).marginTop) - insetPxForRole(role)
    );
    if (
      unit.isFirstProblemArea
      && safeMinHeightPx > 0.5
      && safeMinHeightPx <= contentHeightPx + 0.5
      && currentColumn().estimatedContentHeightPx > 0.5
      && !fitsCurrentColumn({ ...areaFragmentBox(EMPTY_FLOW_BOX, "single"), height: safeMinHeightPx })
    ) {
      advanceAreaFlow();
    }

    let runBlocks: ProblemAreaBlock[] = [];
    let runContent: PrintFlowBox = EMPTY_FLOW_BOX;
    let lastPlacedContentIsAreaFragment = false;
    let occupiedAreaHeightPx = 0;

    const placeFragment = (
      fragmentBlocks: ProblemAreaBlock[],
      content: PrintFlowBox,
      isLastFragment: boolean,
      layoutSectionFragment?: Extract<PrintContentUnit, { type: "layoutSectionFragment" }>,
      blockSlice?: Extract<PrintContentUnit, { type: "blockSlice" }>,
    ) => {
      const fragmentIndex = fragments.length;
      const fragmentRole = nextRole(isLastFragment);
      const box = areaFragmentBox(content, fragmentRole);
      const fragment: Extract<PrintContentUnit, { type: "problemAreaFragment" }> = {
        type: "problemAreaFragment",
        id: `${unit.id}:area-fragment:${fragmentIndex}`,
        sourceId: unit.id,
        problemId: unit.problemId,
        area: unit.area,
        blocks: fragmentBlocks,
        layoutSectionFragment,
        blockSlice,
        fragmentRole,
        estimatedHeightPx: box.height,
        minHeightMm: undefined,
        problemNumber: unit.problemNumber,
        numberFontSize: unit.numberFontSize,
        numbering: unit.numbering,
        fontFamily: unit.fontFamily,
        areaLayout: unit.areaLayout,
        frame: unit.frame,
        hasFrame: unit.hasFrame,
        frameStyleId: unit.frameStyleId,
        frameCustom: unit.frameCustom,
        columnSpan: unit.columnSpan,
        isFirstProblemArea: unit.isFirstProblemArea,
        isLastProblemArea: unit.isLastProblemArea,
        pagination: fragmentIndex === 0 ? unit.pagination : undefined,
      };
      fragments.push(fragment);
      lastPlacedContentIsAreaFragment = true;
      if (isFullSpanFlow) {
        if (pageHasColumnContent() && !pageContainsOnlyMatchingLead(unit)) {
          flushPage();
        }
        if (pageHasContent() && !columns.every((column) => fitsColumn(column, box))) {
          flushPage();
        }
      }
      const heightBefore = currentColumn().estimatedContentHeightPx;
      if (isFullSpanFlow) {
        columns[0].blocks.push(fragment);
        columns.forEach((column) => advanceColumnFlow(column, containFlowBox(box)));
        fragmentColumns.push(columns[0]);
      } else {
        fragmentColumns.push(currentColumn());
        placeFlowUnit(fragment, box);
      }
      // 確保する高さは領域の中の高さなので、最初の断片の上の余白は入れず、断片どうしの間の余白は入れる。
      occupiedAreaHeightPx += fragmentIndex === 0
        ? box.height
        : currentColumn().estimatedContentHeightPx - heightBefore;
    };
    const flushRun = (isLastFragment = false) => {
      if (runBlocks.length === 0) {
        return;
      }

      placeFragment(runBlocks, runContent, isLastFragment);
      runBlocks = [];
      runContent = EMPTY_FLOW_BOX;
    };

    const placeFramedOverTallChild = (
      child: ProblemAreaBlock,
      childBox: PrintFlowBox,
      isLastAreaChild: boolean,
    ) => {
      const childHeight = childBox.height;
      const breakOffsets = getBlockSliceBreakOffsets(
        child,
        childHeight,
        measuredDescendantHeights,
        measuredBlockBreakOffsets.get(child.id),
      );
      let sliceTop = 0 - (spacingOf(child.id).overhangTop ?? 0);
      let sliceIndex = 0;
      const sliceBudget = Math.min(MAX_PRINT_SLICES_PER_BLOCK, fragmentBudget.remainingSlices);
      if (sliceBudget <= 0) {
        placeFragment([child], childBox, isLastAreaChild);
        return;
      }
      for (let guard = 0; sliceTop < childHeight - 0.5 && guard < sliceBudget - 1; guard += 1) {
        advanceWhile(() => currentColumnRemainingHeight() < Math.min(48, currentColumnHeight() * 0.2));
        const remaining = childHeight - sliceTop;
        // 最後の子では、残りを全部置けた断片が下の縁を持つ。縁のぶんを先に除いておく。
        const role = nextRole(isLastAreaChild);
        const available = Math.max(1, fragmentCapacityPx(role));
        const step = resolveFlowFragmentStep({
          available,
          breakOffsets,
          fullSegmentHeight: Math.max(1, currentColumnHeight() - insetPxForRole(role)),
          remaining,
          sourceOffsetY: sliceTop,
        });
        if (step.advanceToNextSegment) {
          advanceAreaFlow();
          continue;
        }
        const slice: Extract<PrintContentUnit, { type: "blockSlice" }> = {
          type: "blockSlice",
          id: `${child.id}:slice:${sliceIndex}`,
          sourceId: child.id,
          block: child,
          sliceTop,
          sliceHeight: step.height,
          totalHeight: childHeight,
          fragmentRole: "middle",
          pagination: sliceIndex === 0 ? child.pagination : undefined,
        };
        const sliceIsLastFragment = isLastAreaChild && step.height >= remaining - 0.5;
        placeFragment([], { ...EMPTY_FLOW_BOX, height: step.height }, sliceIsLastFragment, undefined, slice);
        fragmentBudget.remainingSlices -= 1;
        sliceTop += step.height;
        sliceIndex += 1;
        if (sliceTop < childHeight - 0.5) {
          advanceAreaFlow();
        }
      }
      if (sliceTop < childHeight - 0.5) {
        const sliceHeight = childHeight - sliceTop;
        const slice: Extract<PrintContentUnit, { type: "blockSlice" }> = {
          type: "blockSlice",
          id: `${child.id}:slice:${sliceIndex}`,
          sourceId: child.id,
          block: child,
          sliceTop,
          sliceHeight,
          totalHeight: childHeight,
          fragmentRole: "middle",
          pagination: sliceIndex === 0 ? child.pagination : undefined,
        };
        placeFragment([], { ...EMPTY_FLOW_BOX, height: sliceHeight }, isLastAreaChild, undefined, slice);
        fragmentBudget.remainingSlices -= 1;
      }
    };

    for (const [childIndex, child] of unit.blocks.entries()) {
      if (child.pagination?.break === true) {
        // "Is there content to break away from?" must count this area's own pending
        // run and already-emitted fragments, not just the shared column state: the
        // run has not reached the column yet, and a full-span fragment is
        // deliberately excluded from columnHasFlowContent (it is not "column flow"
        // content). Without those two, a break on the second block of an area that
        // starts a fresh column would emit two fragments into the SAME column —
        // drawing an open frame across a break that moved nothing.
        const hasContentBeforeBreak = fragments.length > 0
          || runBlocks.length > 0
          || (!isFullSpanFlow && (columnHasFlowContent(currentColumn()) || columnIndex > 0));
        flushRun();
        if (hasContentBeforeBreak) {
          advanceAreaFlow();
        }
      }

      const childBox = childFlowBox(child);
      const isLastAreaChild = childIndex === unit.blocks.length - 1;
      if (child.type === "layoutSection") {
        flushRun();
        if (currentColumnRemainingHeight() <= 0.5) {
          advanceAreaFlow();
        }
        const role = nextRole(isLastAreaChild);
        const sectionFragments = createLayoutSectionFragments(
          child,
          fitsEmptyColumn(areaFragmentBox(childBox, role)),
          child.pagination,
          currentColumnRemainingHeight(areaFragmentBox(EMPTY_FLOW_BOX, role).marginTop),
          insetPxForRole(role),
        );
        if (sectionFragments) {
          sectionFragments.forEach((sectionFragment, sectionFragmentIndex) => {
            const isLastSectionFragment = isLastAreaChild && sectionFragmentIndex === sectionFragments.length - 1;
            const sectionBox = layoutSectionFragmentFlowBox(sectionFragment);
            advanceWhile(() => !fitsCurrentColumn(areaFragmentBox(sectionBox, nextRole(isLastSectionFragment))));
            placeFragment([], sectionBox, isLastSectionFragment, sectionFragment);
            if (sectionFragmentIndex < sectionFragments.length - 1) {
              advanceAreaFlow();
            }
          });
        } else {
          const sectionBox = areaFragmentBox(childBox, role);
          advanceWhile(() => !fitsCurrentColumn(sectionBox) && fitsEmptyColumn(sectionBox));
          placeFragment([child], childBox, isLastAreaChild);
        }
        continue;
      }

      if (!fitsEmptyColumn(areaFragmentBox(childBox, nextRole(isLastAreaChild)))) {
        flushRun();
        if (unit.hasFrame || hasNumberColumn || isFullSpanFlow || insetPxForRole("single") > 0) {
          placeFramedOverTallChild(child, childBox, isLastAreaChild);
        } else {
          if (fragments.length === 0) {
            emittedSliceContentBeforeFirstFragment = true;
          }
          placeOverTallBlock({
            type: "block",
            id: child.id,
            block: child,
            pagination: child.pagination,
          }, childBox);
          occupiedAreaHeightPx += childBox.height;
          lastPlacedContentIsAreaFragment = false;
        }
        continue;
      }

      const extendedRun = runBlocks.length > 0 ? stackFlowBoxes(runContent, childBox) : childBox;
      if (runBlocks.length > 0 && !fitsCurrentColumn(areaFragmentBox(extendedRun, nextRole(isLastAreaChild)))) {
        flushRun();
        advanceAreaFlow();
      }
      if (runBlocks.length === 0) {
        advanceWhile(() => !fitsCurrentColumn(areaFragmentBox(childBox, nextRole(isLastAreaChild))));
      }

      runContent = runBlocks.length > 0 ? extendedRun : childBox;
      runBlocks.push(child);
    }

    flushRun(true);

    // minHeight is an area-wide reservation. The actual occupied fragment height,
    // including each frame's chrome, consumes it; only the remainder flows after
    // the final content fragment, across as many columns/pages as needed.
    let trailingReservationPx = contentHeightPx > 0.5
      ? Math.max(0, safeMinHeightPx - occupiedAreaHeightPx)
      : 0;
    const extendsLastFragment = () => lastPlacedContentIsAreaFragment && fragmentColumns.at(-1) === currentColumn();
    const reservationRoomPx = () => (extendsLastFragment()
      ? Math.max(0, currentColumnHeight() - currentColumn().estimatedContentHeightPx)
      : currentColumnRemainingHeight(areaFragmentBox(EMPTY_FLOW_BOX, nextRole(false)).marginTop));
    while (trailingReservationPx > 0.5) {
      const previousTrailingReservationPx = trailingReservationPx;
      if (reservationRoomPx() <= 0.5) {
        advanceAreaFlow();
        if (reservationRoomPx() <= 0.5) {
          break;
        }
      }
      const reservationChunk = Math.min(trailingReservationPx, reservationRoomPx());
      const lastFragment = fragments.at(-1);
      if (lastFragment && extendsLastFragment()) {
        lastFragment.estimatedHeightPx += reservationChunk;
        lastFragment.minHeightMm = lastFragment.estimatedHeightPx / MM_TO_PX;
        if (isFullSpanFlow) {
          for (const column of columns) {
            column.estimatedContentHeightPx += reservationChunk;
          }
        } else {
          currentColumn().estimatedContentHeightPx += reservationChunk;
        }
      } else {
        const isLastReservationFragment = trailingReservationPx <= reservationChunk + 0.5;
        const reservationHeight = Math.max(0, reservationChunk - insetPxForRole(nextRole(isLastReservationFragment)));
        placeFragment([], { ...EMPTY_FLOW_BOX, height: reservationHeight }, isLastReservationFragment);
        const reservationFragment = fragments.at(-1);
        if (reservationFragment) {
          reservationFragment.minHeightMm = reservationFragment.estimatedHeightPx / MM_TO_PX;
        }
      }
      trailingReservationPx -= reservationChunk;
      if (trailingReservationPx >= previousTrailingReservationPx - 0.5) {
        break;
      }
      if (trailingReservationPx > 0.5) {
        advanceAreaFlow();
      }
    }

    // 領域の外に切り出した中身 (`placeOverTallBlock`) が前後にあれば、その側の断片は領域を開いても閉じてもいない。
    fragments.forEach((fragment, index) => {
      const opens = index === 0 && !emittedSliceContentBeforeFirstFragment;
      const closes = index === fragments.length - 1 && lastPlacedContentIsAreaFragment;
      fragment.fragmentRole = opens ? (closes ? "single" : "first") : (closes ? "last" : "middle");
      if (fragment.blockSlice) {
        fragment.blockSlice.fragmentRole = fragment.fragmentRole;
      }
    });

    return true;
  };
  const placeBreakableLayoutSection = (
    unit: Extract<PrintContentUnit, { type: "block" }>,
    unitBox: PrintFlowBox,
  ): boolean => {
    const layoutSection = unit.block;
    if (layoutSection.type !== "layoutSection" || layoutSection.children.length === 0) {
      return false;
    }

    const fragments = createLayoutSectionFragments(
      layoutSection,
      fitsEmptyColumn(unitBox),
      unit.pagination,
      currentColumnRemainingHeight(),
    );
    if (!fragments) {
      return false;
    }
    fragments.forEach((fragment, index) => {
      const fragmentBox = layoutSectionFragmentFlowBox(fragment);
      advanceWhile(() => !fitsCurrentColumn(fragmentBox));

      placeFlowUnit(fragment, fragmentBox);
      if (index < fragments.length - 1) {
        advanceColumn();
      }
    });

    return true;
  };

  blocks.forEach((block, index) => {
    const blockHeight = heights[index] || 0;
    // 実測 (と推定) の高さにはブロック下余白 (padding) が入っている。**収まり判定からは除き、
    // カーソル前進には含める** — 本文フローの `PaginationItem.trailingSpacePx` と同じ規約。
    // ここを揃えないと、同じ文書でエディタ/PDF は 1 ページ目に残すブロックを、印刷プレビューと
    // 埋め込みビューアだけ次ページへ送る。
    const unitBox = measuredFlowBox(block.id, blockHeight, block.type === "block" ? blockSpaceAfterPx(block.block) : 0);
    if (pageHasContent() && block.pagination?.break === true) {
      advanceForExplicitBreak();
    }

    // A flowable problem area (ordinary, or framed/full-span with a manual break
    // inside — see isFlowableProblemArea) is handled entirely by its own fragment
    // placer, including full-span fragments (placeFlowableProblemArea reserves
    // height across all columns for those). Only an ATOMIC full-span area falls
    // through to the whole-unit full-span placement below.
    if (block.type === "problemArea" && placeFlowableProblemArea(block, blockHeight)) {
      return;
    }

    if (isFullSpanPrintUnit(block)) {
      if (
        pageHasColumnContent()
        && !(block.type === "problemArea" && pageContainsOnlyMatchingLead(block))
      ) {
        flushPage();
      }

      // ページ幅の領域は flex の子 (`.print-page-full-span-block`) に入るので、上下の余白が中に残る。
      const fullSpanBox = containFlowBox(unitBox);
      if (pageHasContent() && !columns.every((column) => fitsColumn(column, fullSpanBox))) {
        flushPage();
      }

      columns[0].blocks.push(block);
      for (const column of columns) {
        advanceColumnFlow(column, fullSpanBox);
        if (blockHeight > currentColumnHeight()) {
          column.oversizedBlockIds.push(block.id);
        }
      }

      return;
    }

    const isBreakableBox = block.type === "block"
      && block.block.type === "boxBlock"
      && block.block.blocks.length > 0;

    // Atomic content taller than a whole column cannot be split at a child boundary,
    // so it must be pixel-sliced: a standalone over-tall block, or a box whose own
    // child is taller than a column (which child-boundary splitting can't rescue).
    // Compare against the full column height (not the header-reduced first page) so a
    // block that fits a full column is moved, not sliced.
    const mustSlice = block.type === "block" && (
      block.block.type === "boxBlock"
        ? boxHasOverTallChild(block.block)
        : block.block.type !== "layoutSection" && !fitsEmptyColumn(unitBox)
          // PDF と同じく、段の残りに入らないリストは次の段へ送らず、行の切れ目で分ける。
          || (block.block.type === "list" && !fitsCurrentColumn(unitBox))
    );

    if (isBreakableBox || mustSlice) {
      // Flows like body text: it fills the rest of the current column/page and
      // continues, open-edged, on the next. The placer advances columns itself, so
      // we must NOT push the whole block to a fresh page/column here — that would
      // waste the rest of this page.
    } else if (flowBoxInkHeight(unitBox) > currentColumnHeight() + 0.5 && pageHasContent()) {
      flushPage();
    } else {
      advanceWhile(() => !fitsCurrentColumn(unitBox));
    }

    if (mustSlice && block.type === "block") {
      placeOverTallBlock(block, unitBox);
      return;
    }

    if (
      block.type === "block"
      && (placeBreakableBox(block, unitBox) || placeBreakableLayoutSection(block, unitBox))
    ) {
      return;
    }

    placeFlowUnit(block, unitBox);

  });

  flushPage();
  if (pageBudgetExhausted) {
    const lastPage = pages.at(-1);
    if (lastPage) {
      lastPage.blocks = lastPage.columns.flatMap((column) => column.blocks);
      lastPage.estimatedContentHeightPx = lastPage.columns.reduce(
        (height, column) => height + column.estimatedContentHeightPx,
        0,
      );
      lastPage.oversizedBlockIds = lastPage.columns.flatMap((column) => column.oversizedBlockIds);
    }
  }
  return pages.length > 0 ? pages : [createEmptyPrintPage(1, columnCount)];
}

/** 本文の層 (`.print-page-content-layer`) を、余白の内側からさらに左右へ引っ込める幅。 */
const PRINT_CONTENT_SIDE_INSET_PX = 1;
const NO_PRINT_BLOCK_SPACING: PrintBlockSpacing = {
  marginTop: 0, marginBottom: 0, innerMarginTop: 0, innerMarginBottom: 0,
};
const EMPTY_FLOW_BOX: PrintFlowBox = {
  marginTop: 0, height: 0, marginBottom: 0, innerMarginTop: 0, innerMarginBottom: 0, blankBelow: 0,
};

/** 箱を下に積む。間には、CSS の余白の相殺と同じく、向かい合う余白の大きいほうだけが残る。 */
function stackFlowBoxes(above: PrintFlowBox, below: PrintFlowBox): PrintFlowBox {
  return {
    marginTop: above.marginTop,
    height: above.height + Math.max(above.marginBottom, below.marginTop) + below.height,
    marginBottom: below.marginBottom,
    innerMarginTop: above.innerMarginTop,
    innerMarginBottom: below.innerMarginBottom,
    blankBelow: below.blankBelow,
  };
}

/** 余白を外へ相殺しない入れ物 (枠・段組の列・ページ幅の領域) に入れた箱。上下の余白は中に残る。 */
function containFlowBox(content: PrintFlowBox): PrintFlowBox {
  return {
    ...EMPTY_FLOW_BOX,
    height: content.marginTop + content.height + content.marginBottom,
    blankBelow: content.marginBottom + content.blankBelow,
  };
}

/** 先頭と末尾のブロックの余白を 0 にする入れ物 (囲み枠・内側の余白を決めた領域) に入れた箱。 */
function trimFlowBox(content: PrintFlowBox): PrintFlowBox {
  return containFlowBox({
    ...content,
    marginTop: content.innerMarginTop,
    marginBottom: content.innerMarginBottom,
  });
}

/** 段の中に収めなければ字や枠が切れる高さ。 */
function flowBoxInkHeight(box: PrintFlowBox): number {
  return box.height - box.blankBelow;
}

/** 段組の断片は grid で、列の頭と末尾の余白は列の中に残る (`estimatedHeightPx` に入っている)。 */
function layoutSectionFragmentFlowBox(
  fragment: Extract<PrintContentUnit, { type: "layoutSectionFragment" }>,
): PrintFlowBox {
  const inkHeight = Math.max(0, ...fragment.columns.map((column) => column.estimatedContentHeightPx));
  return {
    ...EMPTY_FLOW_BOX,
    height: fragment.estimatedHeightPx,
    blankBelow: Math.max(0, fragment.estimatedHeightPx - inkHeight),
  };
}

const opensFragment = (role: ProblemFrameFragmentRole) => role === "single" || role === "first";
const closesFragment = (role: ProblemFrameFragmentRole) => role === "single" || role === "last";

/** 囲み枠の断片の、枠の縁から中身まで。見出しは最初の断片にだけ付く。 */
function getPrintBoxInsets(
  block: Extract<SigmaBlock, { type: "boxBlock" }>,
  spacing: PrintBlockSpacing,
): { top: number; openTop: number; bottom: number } {
  const inset = boxFrameChromeInsetPx(resolveBoxFrame(block));
  return {
    top: spacing.insetTop ?? inset.top + (boxBlockHasHeader(block) ? 24 : 0),
    openTop: inset.top,
    bottom: spacing.insetBottom ?? inset.bottom,
  };
}

/**
 * Break offsets (px from the block top) at which a visual slice can end without
 * cutting through structured content. Measured visual-line boundaries already
 * include the margins between a box's children, so the child-block bottoms added
 * up from bare heights are only a fallback for an unmeasured box.
 * This uses the same line-safe contract as the page canvas.
 */
function getBlockSliceBreakOffsets(
  block: SigmaBlock,
  totalHeight: number,
  measuredDescendantHeights: Map<string, number>,
  measuredBreakOffsets?: number[],
): number[] {
  if (block.type !== "boxBlock" || measuredBreakOffsets?.length) {
    return measuredBreakOffsets ?? [];
  }
  let cursor = boxFrameChromeInsetPx(resolveBoxFrame(block)).top + (boxBlockHasHeader(block) ? 24 : 0);
  const offsets: number[] = [];
  for (const child of block.blocks) {
    cursor += getMeasuredOrEstimatedBlockHeight(child, measuredDescendantHeights);
    if (cursor > 0.5 && cursor < totalHeight - 0.5) {
      offsets.push(Math.round(cursor));
    }
  }
  return offsets;
}

function getMeasuredOrEstimatedBlockHeight(
  block: SigmaBlock | RichBlock,
  measuredDescendantHeights: Map<string, number>,
  charsPerLine?: number,
): number {
  return measuredDescendantHeights.get(block.id) ?? estimateBlockHeightPx(block, charsPerLine);
}

function measurePrintContentUnits(
  measureRoot: HTMLElement,
  units: PrintContentUnit[],
): PrintContentMeasurement[] {
  return units.map((unit, index) => {
    const element = measureRoot.querySelector<HTMLElement>(`[data-print-measure-index="${index}"]`);
    if (!element) {
      return { height: 0, descendantHeights: new Map(), spacing: new Map(), breakOffsets: new Map() };
    }

    return { height: element.getBoundingClientRect().height, ...measurePrintBlocks(element, unit.id) };
  });
}

/**
 * Every block may become an over-tall visual slice. Capture safe positions after
 * each rendered line, including wrapped lines, from the same measurement DOM used
 * for total height so print slices cannot cut through glyphs.
 */
function measureBlockBreakOffsets(element: HTMLElement, rect: DOMRect): number[] {
  return getMeasuredLineBreakOffsets(
    getPrintTextElements(element).flatMap((candidate) => measureElementLineBoxes(candidate, rect, 1, 1)),
  )
    .filter((offset) => offset > 0.5 && offset < rect.height - 0.5);
}

/** 行を測る要素。囲み枠と箇条書きは、丸ごと測ると中の入れ物の矩形が混ざって全体が 1 行に見えるので、見出しと中の本文に分ける。 */
function getPrintTextElements(element: HTMLElement): HTMLElement[] {
  const container = element.matches(".print-list")
    ? element
    : element.querySelector<HTMLElement>(":scope > .print-box-body");
  if (!container) {
    return [element];
  }
  const descendants = Array.from(container.querySelectorAll<HTMLElement>(
    "[data-sigma-doc-id], [data-sigma-doc-list-item-text]",
  ));
  // 見出しが本文の横に並ぶ枠では、見出しの行の切れ目が本文の行の途中に来るので数えない。
  const containerTop = container.getBoundingClientRect().top;
  const titles = Array.from(element.querySelectorAll<HTMLElement>(":scope > .print-box-title"))
    .filter((title) => title.getBoundingClientRect().bottom <= containerTop + 0.5);
  return [...titles, ...descendants.filter((candidate) =>
    !descendants.some((other) => other !== candidate && candidate.contains(other)),
  )];
}

function parseCssPixelValue(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isFullSpanPrintUnit(unit: PrintContentUnit): boolean {
  return (unit.type === "problemArea" || unit.type === "problemAreaFragment") && unit.columnSpan === "full";
}

function getPageFullSpanBlocks(page: PrintPaginatedPage): PrintContentUnit[] {
  return page.columns[0]?.blocks.filter(isFullSpanPrintUnit) ?? [];
}

function getColumnFlowBlocks(column: PrintPaginatedColumn): PrintContentUnit[] {
  return column.blocks.filter((unit) => !isFullSpanPrintUnit(unit));
}

function measurePrintBlocks(root: HTMLElement, unitId: string): Omit<PrintContentMeasurement, "height"> {
  const descendantHeights = new Map<string, number>();
  const spacing = new Map([[unitId, measurePrintBlockSpacing(root)]]);
  const breakOffsets = new Map<string, number[]>();

  root.querySelectorAll<HTMLElement>("[data-sigma-doc-id]").forEach((element) => {
    const id = element.getAttribute("data-sigma-doc-id");
    if (!id || descendantHeights.has(id)) {
      return;
    }
    const rect = element.getBoundingClientRect();
    descendantHeights.set(id, rect.height);
    breakOffsets.set(id, measureBlockBreakOffsets(element, rect));
    if (id !== unitId) {
      spacing.set(id, measurePrintBlockSpacing(element));
    }
  });

  return { descendantHeights, spacing, breakOffsets };
}

function measurePrintBlockSpacing(element: HTMLElement): PrintBlockSpacing {
  return {
    marginTop: getCollapsedMarginPx(element, "Top"),
    marginBottom: getCollapsedMarginPx(element, "Bottom"),
    innerMarginTop: getCollapsedMarginPx(element, "Top", false),
    innerMarginBottom: getCollapsedMarginPx(element, "Bottom", false),
    ...measurePrintBoxInsets(element),
  };
}

function measurePrintBoxInsets(element: HTMLElement): Pick<PrintBlockSpacing, "insetTop" | "insetBottom" | "overhangTop"> {
  const box = element.matches(".print-box-block")
    ? element
    : element.querySelector<HTMLElement>(":scope > .print-box-block");
  const content = box ? Array.from(box.querySelectorAll<HTMLElement>(":scope > .print-box-body > *")) : [];
  const first = content[0];
  const last = content.at(-1);
  if (!box || !first || !last) {
    return {};
  }
  const boxRect = box.getBoundingClientRect();
  const title = box.querySelector(":scope > .print-box-title");
  return {
    overhangTop: title ? Math.max(0, boxRect.top - title.getBoundingClientRect().top) : 0,
    insetTop: first.getBoundingClientRect().top - getCollapsedMarginPx(first, "Top") - boxRect.top,
    insetBottom: boxRect.bottom - last.getBoundingClientRect().bottom - getCollapsedMarginPx(last, "Bottom"),
  };
}

/** 外側の余白と、枠や内側の余白に隔てられず相殺する先頭 (末尾) の子孫の余白のうち、大きいもの。 */
function getCollapsedMarginPx(element: HTMLElement, side: "Top" | "Bottom", includesOwn = true): number {
  let margin = 0;
  let current: Element | null = element;
  while (current) {
    const style = getComputedStyle(current);
    if (style.display.startsWith("inline")) {
      break;
    }
    if (includesOwn || current !== element) {
      margin = Math.max(margin, parseCssPixelValue(style[`margin${side}`]));
    }
    if (
      (style.display !== "block" && style.display !== "list-item")
      || style.overflowY !== "visible"
      || parseCssPixelValue(style[`padding${side}`]) > 0
      || parseCssPixelValue(style[`border${side}Width`]) > 0
    ) {
      break;
    }
    current = side === "Top" ? current.firstElementChild : current.lastElementChild;
  }
  return margin;
}

/** 描いたページの本文の位置 (図形の座標系)。ページをまたぐブロックは最初の断片の位置。 */
function measureRenderedPageBlocks(
  stackRoot: HTMLElement,
  pageWidthPx: number,
  pageHeightPx: number,
  pageStridePx: number,
): Map<string, MeasuredBlock> {
  const blocks = new Map<string, MeasuredBlock>();
  stackRoot.querySelectorAll<HTMLElement>(".print-a4-page").forEach((page, index) => {
    const content = page.querySelector(".print-page-content-layer");
    if (!content) {
      return;
    }
    const pageTopPx = index * pageStridePx;
    for (const [id, block] of measureBlockTops(page, content, pageHeightPx, pageWidthPx).rects) {
      if (!blocks.has(id)) {
        blocks.set(id, {
          ...block,
          top: block.top + pageTopPx,
          lines: block.lines?.map((line) => ({ ...line, top: line.top + pageTopPx })),
        });
      }
    }
  });
  return blocks;
}

function resolvePrintOverlay(
  overlay: PageOverlay | undefined,
  blockRects: Map<string, MeasuredBlock>,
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

function extendPagesForOverlay(
  pages: PrintPaginatedPage[],
  overlay: PageOverlay | undefined,
  columnCount: number,
  pageHeightPx: number,
  pageStridePx: number,
): PrintPaginatedPage[] {
  const snapshot = overlay?.overlaySnapshot ? normalizeOverlaySnapshot(overlay.overlaySnapshot) : null;
  if (!snapshot) {
    return pages;
  }

  const maxShapeBottom = snapshot.shapes.reduce((bottom, shape) => {
    if (shape.hidden) {
      return bottom;
    }

    const bounds = getShapeBounds(shape);
    return Math.max(bottom, bounds.y + bounds.h);
  }, 0);
  const overlayPageCount = maxShapeBottom > pageHeightPx + OVERLAY_PAGE_EXTENT_EPSILON_PX
    ? Math.ceil((maxShapeBottom - pageHeightPx - OVERLAY_PAGE_EXTENT_EPSILON_PX) / pageStridePx) + 1
    : 1;

  if (overlayPageCount <= pages.length) {
    return pages;
  }

  return [
    ...pages,
    ...Array.from({ length: overlayPageCount - pages.length }, (_, index) => {
      const number = pages.length + index + 1;
      return createEmptyPrintPage(number, columnCount);
    }),
  ];
}

function createEmptyPrintPage(number: number, columnCount: number): PrintPaginatedPage {
  return {
    id: `page_${number}`,
    number,
    blocks: [],
    columns: Array.from({ length: Math.max(1, columnCount) }, (_, index) => ({
      id: `column_${index + 1}`,
      number: index + 1,
      blocks: [],
      estimatedContentHeightPx: 0,
      marginBelowPx: 0,
      oversizedBlockIds: [],
    })),
    estimatedContentHeightPx: 0,
    oversizedBlockIds: [],
  };
}

function samePrintPagination(current: PrintPaginatedPage[] | null, next: PrintPaginatedPage[]): boolean {
  if (!current || current.length !== next.length) {
    return false;
  }

  return current.every((page, pageIndex) => {
    const nextPage = next[pageIndex];
    return (
      page.columns.length === nextPage.columns.length &&
      page.columns.every((column, columnIndex) => {
        const nextColumn = nextPage.columns[columnIndex];
        return (
          column.blocks.length === nextColumn.blocks.length &&
          column.blocks.every((block, blockIndex) => samePrintUnitPagination(block, nextColumn.blocks[blockIndex]))
        );
      })
    );
  });
}

function samePrintUnitPagination(current: PrintContentUnit, next: PrintContentUnit): boolean {
  if (current.id !== next.id || current.type !== next.type) {
    return false;
  }

  if (current.type === "boxFragment" && next.type === "boxFragment") {
    return (
      current.fragmentRole === next.fragmentRole &&
      Math.abs(current.estimatedHeightPx - next.estimatedHeightPx) < 0.5 &&
      Math.abs(current.totalHeight - next.totalHeight) < 0.5 &&
      current.blocks.length === next.blocks.length &&
      current.blocks.every((block, index) => block.id === next.blocks[index].id)
    );
  }

  if (current.type === "layoutSectionFragment" && next.type === "layoutSectionFragment") {
    return (
      current.fragmentRole === next.fragmentRole &&
      current.columns.length === next.columns.length &&
      current.columns.every((column, columnIndex) => {
        const nextColumn = next.columns[columnIndex];
        return (
          column.blocks.length === nextColumn.blocks.length &&
          column.blocks.every((block, blockIndex) => samePrintUnitPagination(block, nextColumn.blocks[blockIndex]))
        );
      })
    );
  }

  if (current.type === "blockSlice" && next.type === "blockSlice") {
    return (
      current.fragmentRole === next.fragmentRole &&
      Math.abs(current.sliceTop - next.sliceTop) < 0.5 &&
      Math.abs(current.sliceHeight - next.sliceHeight) < 0.5
    );
  }

  if (current.type === "problemAreaFragment" && next.type === "problemAreaFragment") {
    return (
      current.fragmentRole === next.fragmentRole &&
      Math.abs(current.estimatedHeightPx - next.estimatedHeightPx) < 0.5 &&
      current.blocks.length === next.blocks.length &&
      current.blocks.every((block, index) => block.id === next.blocks[index].id) &&
      (current.layoutSectionFragment === undefined) === (next.layoutSectionFragment === undefined) &&
      (!current.layoutSectionFragment || !next.layoutSectionFragment
        || samePrintUnitPagination(current.layoutSectionFragment, next.layoutSectionFragment)) &&
      (current.blockSlice === undefined) === (next.blockSlice === undefined) &&
      (!current.blockSlice || !next.blockSlice
        || samePrintUnitPagination(current.blockSlice, next.blockSlice))
    );
  }

  return true;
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
