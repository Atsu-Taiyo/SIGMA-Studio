"use client";

import { AlertTriangle, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { EMPTY_OVERLAY_SELECTION, BASE_EDITOR_FONT_SIZE } from "@/components/editor/editor-shell/constants";
import { PrintedSurfaceContext } from "@/components/editor/overlay-canvas/printed-surface-context";
import { PageCanvasEditor } from "@/components/editor/PageCanvasEditor";
import type { PageCanvasEditorProps } from "@/components/editor/page-canvas/editor-contracts";
import { OverlayReferenceScopeContext } from "@/components/editor/page-canvas/overlay-reference-scope-context";
import { PrintPaperShimmer } from "@/components/print/PrintPaperShimmer";
import { useT } from "@/lib/i18n/react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import {
  buildPageWindows,
  readCanvasLayoutSignature,
  readPagedCanvasMetrics,
} from "@/components/print/paged-render/page-windows";
import {
  ensurePageLayout,
  getDocumentOverlayReferenceScope,
  getPageMetrics,
  type SigmaDocument,
  type OutputProfileName,
} from "@/features/document";
import { isProblemDisplayFiltered, type ProblemDisplayFilter } from "@/features/rendering/core";
import { readFigureProblems, type FigureProblem, type ReportedFigureProblem } from "@/lib/figure-problems";
import { keepWindowDrawing } from "@/lib/keep-window-drawing";
import { getPrintableDocument, hidesContent } from "@/lib/print-renderer";
import { PRINT_PREPARATION_TIMEOUT_MS } from "@/lib/print-preparation";
import { getProblemNumberMap } from "@/lib/problem-numbering";
import { useCustomFonts } from "@/lib/use-custom-fonts";
import { measurePerformance } from "@/lib/performance";

/** How often the canvas layout is sampled while waiting for it to settle. */
const SETTLE_SAMPLE_MS = 100;
/** Consecutive unchanged samples required before cutting — about half a second. */
const STABLE_SAMPLE_COUNT = 5;
/** Guards against a canvas that never converges (a relayout loop would hang the export). */
const MAX_SETTLE_SAMPLES = 150;

export type PagedRenderDisplayMode = "vertical" | "spread" | "grid";
export type PagedRenderState = "pending" | "ready" | "stalled";

export interface PagedRenderStateSnapshot {
  surfaceId: string;
  revision: number;
  pageCount: number;
  pageWidthMm: number;
  pageHeightMm: number;
  state: PagedRenderState;
  /** Figures that do not print as authored. The paper does not say so, so whoever exports it must. */
  problems: readonly string[];
  /** The material holds something these pages do not show (`hidesContent`). */
  hidesContent: boolean;
}

const NO_PROBLEMS: readonly FigureProblem[] = [];

export interface PagedRenderSurfaceProps {
  document: SigmaDocument;
  profile: OutputProfileName;
  problemDisplay?: ProblemDisplayFilter;
  displayMode?: PagedRenderDisplayMode;
  onRenderStateChange?: (snapshot: PagedRenderStateSnapshot) => void;
  /** Hidden layout probes need the settled canvas, without one full DOM clone per page. */
  measurementOnly?: boolean;
  /** The body geometry of the canvas, each time it is measured. It is final once the state is `ready`. */
  onMeasuredBlockRectsChange?: PageCanvasEditorProps["onMeasuredBlockRectsChange"];
}

/**
 * Renders a document as paper-sized pages by cutting the editor's own page canvas
 * into page bands.
 *
 * There is deliberately no layout code here: the canvas measures and paginates
 * exactly as it does on screen, and every page window shows a clone of that settled
 * DOM at a different offset. See docs/pdf-parity-architecture.md.
 */
export function PagedRenderSurface({
  document: sourceDocument,
  profile,
  problemDisplay,
  displayMode = "vertical",
  onRenderStateChange,
  measurementOnly = false,
  onMeasuredBlockRectsChange,
}: PagedRenderSurfaceProps) {
  const t = useT("print");
  useCustomFonts();
  const reactSurfaceId = useId();
  const surfaceId = `pdf_surface_${reactSurfaceId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const printable = useMemo(
    () => getPrintableDocument(sourceDocument, profile, t, problemDisplay),
    [sourceDocument, profile, t, problemDisplay],
  );
  const contentHidden = useMemo(() => hidesContent(sourceDocument, printable, problemDisplay), [sourceDocument, printable, problemDisplay]);
  const problemNumbers = useMemo(
    () => problemDisplay && isProblemDisplayFiltered(problemDisplay) ? getProblemNumberMap(sourceDocument.content) : undefined,
    [sourceDocument.content, problemDisplay],
  );
  // 図形の参照 (グラフの参照元の表) は、出力の設定で絞る前の文書から引く。生徒用で隠す解答の表も参照できる。
  const referenceScope = useMemo(() => getDocumentOverlayReferenceScope(sourceDocument), [sourceDocument]);
  // The paper size the PDF is cut to comes from the document, never from a default.
  const paper = useMemo(() => {
    const metrics = getPageMetrics(ensurePageLayout(printable).pageLayout!);
    return { widthMm: metrics.page.widthMm, heightMm: metrics.page.heightMm };
  }, [printable]);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const layoutSettledRef = useRef<() => boolean>(null);
  const pagesRef = useRef<HTMLDivElement | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [figureProblems, setFigureProblems] = useState(NO_PROBLEMS);
  const [preparationStage, setPreparationStage] = useState<"assets" | "layout" | "pages">("assets");
  const [state, setState] = useState<PagedRenderState>("pending");
  const [renderedDocument, setRenderedDocument] = useState<SigmaDocument | null>(null);
  const [retryRevision, setRetryRevision] = useState(0);
  // Bumped on every cut. A late decorating pass rebuilds the windows, so consumers that
  // must not capture a superseded surface (the PDF exporter, layout tests) wait for this
  // to stop changing rather than for `state` alone.
  const [revision, setRevision] = useState(0);

  const noop = useCallback(() => {}, []);

  useEffect(() => {
    let cancelled = false;
    const assetWaitController = new AbortController();
    let timerId = 0;
    let frameId = 0;
    let frameDrawn = false;
    let stableSamples = 0;
    let takenSamples = 0;
    let lastSignature = "";
    let cutSignature: string | null = null;
    let assetsReady = false;
    let terminal = false;
    let phase: "assets" | "layout" | "pages" = "assets";
    let deadline = 0;
    let deadlineTimer = 0;

    const startDeadline = () => {
      window.clearTimeout(deadlineTimer);
      deadline = Date.now() + PRINT_PREPARATION_TIMEOUT_MS;
      deadlineTimer = window.setTimeout(expire, PRINT_PREPARATION_TIMEOUT_MS);
    };
    // A hidden window draws nothing, so its canvas cannot finish: it gets its time again when it is shown.
    function expire() {
      if (document.visibilityState !== "hidden") stall();
    }
    const onVisibilityChange = () => {
      if (cutSignature === null && document.visibilityState !== "hidden") startDeadline();
    };

    function stall() {
      if (cancelled || terminal) return;
      terminal = true;
      assetWaitController.abort();
      stopSampling();
      window.clearTimeout(deadlineTimer);
      observer?.disconnect();
      fonts?.removeEventListener?.("loading", onFontsLoading);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      setPreparationStage(phase);
      setRenderedDocument(printable);
      setState("stalled");
    }

    const markPending = () => {
      // A late decorating pass invalidates the previous OutputSession immediately.
      if (cutSignature !== null) {
        cutSignature = null;
        startDeadline();
      }
      setRenderedDocument(printable);
      setState("pending");
    };

    const cut = (signature: string) => {
      const stage = stageRef.current;
      const pages = pagesRef.current;
      const canvas = stage?.querySelector<HTMLElement>(".page-canvas") ?? null;
      const stageRoot = stage?.querySelector<HTMLElement>(".page-mode") ?? null;
      const metrics = readPagedCanvasMetrics(canvas);
      if (!pages || !stageRoot || !canvas || !metrics) {
        return false;
      }
      phase = "pages";
      setPreparationStage(phase);
      const written = measurementOnly
        ? metrics.pageCount
        : measurePerformance("pdf.page-windows", () =>
          buildPageWindows({ stageRoot, canvas, container: pages, metrics }),
        );
      if (Date.now() >= deadline) {
        stall();
        return false;
      }
      window.clearTimeout(deadlineTimer);
      cutSignature = signature;
      setPageCount(written);
      const problems = measurementOnly ? NO_PROBLEMS : readFigureProblems(canvas, metrics);
      setFigureProblems(problems.length > 0 ? problems : NO_PROBLEMS);
      setRevision((current) => current + 1);
      setRenderedDocument(printable);
      setState("ready");
      return true;
    };

    const schedule = () => {
      window.cancelAnimationFrame(frameId);
      frameDrawn = false;
      frameId = window.requestAnimationFrame(() => { frameDrawn = true; });
      timerId = window.setTimeout(tick, SETTLE_SAMPLE_MS);
    };
    function stopSampling() {
      window.clearTimeout(timerId);
      window.cancelAnimationFrame(frameId);
      timerId = 0;
    }

    function tick() {
      timerId = 0;
      if (Date.now() >= deadline) {
        expire();
      }
      if (cancelled || terminal) {
        return;
      }
      // The canvas measures and decorates on animation frames. While none comes (a hidden window, a busy
      // machine) an unchanged canvas proves nothing, so this sample waits for one.
      if (!frameDrawn) {
        timerId = window.setTimeout(tick, SETTLE_SAMPLE_MS);
        return;
      }
      // Reading layout can trigger another font load; never cut its fallback geometry.
      if (stageRef.current?.ownerDocument.fonts?.status === "loading"
        || Array.from(stageRef.current?.querySelectorAll("img") ?? []).some(image => !image.complete)) {
        awaitAssets();
        return;
      }
      takenSamples += 1;
      const canvas = stageRef.current?.querySelector<HTMLElement>(".page-canvas") ?? null;
      const signature = readCanvasLayoutSignature(canvas);
      if (signature && signature === lastSignature) {
        stableSamples += 1;
      } else {
        stableSamples = 0;
        lastSignature = signature;
      }

      if (stableSamples >= STABLE_SAMPLE_COUNT && layoutSettledRef.current?.() !== false) {
        // Already cut from this exact state — stop sampling and wait for the observer.
        if (signature === cutSignature || cut(signature)) {
          return;
        }
      }
      if (takenSamples >= MAX_SETTLE_SAMPLES) {
        // A PDF advertised as identical to its preview must never be cut from a
        // non-converged layout. Fail closed and let the user retry instead.
        stall();
        return;
      }
      if (!terminal) schedule();
    }

    const startSettling = () => {
      if (cancelled || terminal || !assetsReady || timerId) {
        return;
      }
      // React also updates non-layout editor attributes after a cut. Invalidating
      // those identical canvases would cause ready/pending renders to feed each
      // other, repeatedly cloning a large document and interrupting PDF saving.
      if (cutSignature !== null
        && readCanvasLayoutSignature(stageRef.current?.querySelector(".page-canvas") ?? null) === cutSignature) {
        return;
      }
      markPending();
      phase = "layout";
      setPreparationStage(phase);
      stableSamples = 0;
      takenSamples = 0;
      lastSignature = "";
      schedule();
    };

    function awaitAssets() {
      assetsReady = false;
      markPending();
      phase = "assets";
      setPreparationStage(phase);
      // Keep this subscription alive beyond the former 15s attempt. Only the shared
      // deadline or cancellation ends it, so late fonts/images resume pagination.
      void waitForAssets(stageRef.current, assetWaitController.signal).then((result) => {
        if (cancelled || terminal || result === "cancelled") return;
        assetsReady = true;
        startSettling();
      });
    }
    startDeadline();
    awaitAssets();
    const fonts = stageRef.current?.ownerDocument.fonts;
    const onFontsLoading = () => {
      if (cancelled || terminal || !assetsReady) return;
      stopSampling();
      awaitAssets();
    };
    fonts?.addEventListener?.("loading", onFontsLoading);
    document.addEventListener("visibilitychange", onVisibilityChange);

    // Some passes decorate the canvas well after its geometry has stopped moving — the
    // boxed-run frame ends are computed in a late measuring pass, and a surface cut
    // before it landed printed frames that were open at both ends. Waiting longer cannot
    // fix that (the wrong value is stable until the pass runs), so the windows are
    // rebuilt whenever the staged canvas changes.
    const stage = stageRef.current;
    const observer = stage && typeof MutationObserver !== "undefined"
      ? new MutationObserver(() => startSettling())
      : null;
    observer?.observe(stage!, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });

    return () => {
      cancelled = true;
      assetWaitController.abort();
      window.clearTimeout(deadlineTimer);
      fonts?.removeEventListener?.("loading", onFontsLoading);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      observer?.disconnect();
      stopSampling();
    };
  }, [printable, retryRevision, measurementOnly]);

  const displayState = renderedDocument === printable ? state : "pending";
  useEffect(() => displayState === "pending" ? keepWindowDrawing() : undefined, [displayState]);
  const reported = useMemo(
    () => (displayState === "ready" ? figureProblems : NO_PROBLEMS).map(({ page, lastPage, place, message }): ReportedFigureProblem => {
      const figure = place
        ? t("figureProblems.numbered", { number: place.number, area: t(`figureProblems.area.${place.area}`) })
        : t("figureProblems.only");
      return { page, lastPage, text: t("figureProblems.onPage", { page, figure, message }) };
    }),
    [displayState, figureProblems, t],
  );
  const problems = useMemo(() => reported.map(({ text }) => text), [reported]);

  const retryPagination = () => {
    setPageCount(0);
    setState("pending");
    setRetryRevision((current) => current + 1);
  };

  useEffect(() => {
    onRenderStateChange?.({
      surfaceId,
      revision,
      state: displayState,
      pageCount: displayState === "ready" ? pageCount : 0,
      pageWidthMm: paper.widthMm,
      pageHeightMm: paper.heightMm,
      problems,
      hidesContent: contentHidden,
    });
  }, [contentHidden, displayState, onRenderStateChange, pageCount, paper.heightMm, paper.widthMm, problems, revision, surfaceId]);

  return (
    <div
      className={`paged-surface paged-surface--${displayMode}`}
      data-paged-surface-id={surfaceId}
      data-paged-surface-state={displayState}
      data-paged-surface-stage={renderedDocument === printable ? preparationStage : "assets"}
      data-paged-surface-page-count={displayState === "ready" ? pageCount : undefined}
      data-paged-surface-revision={revision}
      data-paged-surface-page-width-mm={paper.widthMm}
      data-paged-surface-page-height-mm={paper.heightMm}
      data-paged-surface-problems={reported.length > 0 ? JSON.stringify(reported) : undefined}
    >
      <style>{`@media print { @page { size: ${paper.widthMm}mm ${paper.heightMm}mm; margin: 0; } }`}</style>
      {displayState === "pending" && (
        <PrintPaperShimmer
          displayMode={displayMode}
          widthMm={paper.widthMm}
          heightMm={paper.heightMm}
        />
      )}
      {displayState === "stalled" && (
        <EmptyState
          className="paged-surface-stalled"
          role="alert"
          icon={AlertTriangle}
          message={t("pagination.stalledTitle")}
          detail={t("pagination.stalledBody")}
          action={
            <Button tone="secondary" onClick={retryPagination}>
              <RotateCcw size={14} aria-hidden="true" />
              {t("pagination.retry")}
            </Button>
          }
        />
      )}
      <div className="paged-surface-pages" ref={pagesRef} />
      {/* Rendered last so that clones resolve their own `url(#…)` references
        * before the staged copy's identical definitions. */}
      <div className="paged-surface-stage" ref={stageRef} aria-hidden="true">
        <PrintedSurfaceContext.Provider value>
        <OverlayReferenceScopeContext.Provider value={referenceScope}>
        <PageCanvasEditor
          presentation="paged"
          layoutSettledRef={layoutSettledRef}
          document={printable}
          problemDisplay={problemDisplay}
          problemNumbers={problemNumbers}
          selectedId={null}
          selectedInlineMath={null}
          commentThreads={[]}
          showComments={false}
          overlaySelection={EMPTY_OVERLAY_SELECTION}
          fontSize={BASE_EDITOR_FONT_SIZE}
          zoom={100}
          historyRevision={0}
          suppressSelectionActions
          pendingDeletion={null}
          overlayCommandRequest={null}
          overlayImageRequest={null}
          overlayActionRequest={null}
          onSelect={noop}
          onChange={noop}
          onMeasuredBlockRectsChange={onMeasuredBlockRectsChange}
          onDelete={noop}
          onCopyBlock={noop}
          onDuplicate={noop}
          onMove={noop}
          onAddProblemBlock={noop}
          onReplaceTextFlow={noop}
          onPageLayoutChange={noop}
          onOverlayChange={noop}
          onOverlayImagesRequest={noop}
          onReanchorOverlay={noop}
          onOverlayCommandHandled={noop}
          onOverlayImageHandled={noop}
          onOverlayActionHandled={noop}
        />
        </OverlayReferenceScopeContext.Provider>
        </PrintedSurfaceContext.Provider>
      </div>
    </div>
  );
}

/** Fonts and images change measured heights, so pagination is only meaningful after both land. */
async function waitForAssets(
  stage: HTMLElement | null,
  signal: AbortSignal,
): Promise<"ready" | "cancelled"> {
  const ownerDocument = stage?.ownerDocument ?? (typeof document === "undefined" ? null : document);
  if (!ownerDocument) {
    return "ready";
  }

  return new Promise((resolve) => {
    if (signal.aborted) { resolve("cancelled"); return; }
    let finished = false;
    const imageCleanups: Array<() => void> = [];
    const finish = (result: "ready" | "cancelled") => {
      if (finished) {
        return;
      }
      finished = true;
      signal.removeEventListener("abort", cancel);
      imageCleanups.forEach((cleanup) => cleanup());
      resolve(result);
    };
    const cancel = () => finish("cancelled");
    signal.addEventListener("abort", cancel, { once: true });

    const fontsReady = ownerDocument.fonts?.ready
      ? Promise.resolve(ownerDocument.fonts.ready).catch(() => undefined)
      : Promise.resolve();
    const imagesReady = Promise.all(
      Array.from(stage?.querySelectorAll("img") ?? [])
        .filter((image) => !image.complete)
        .map((image) => new Promise<void>((resolveImage) => {
          const settle = () => resolveImage();
          const cleanup = () => {
            image.removeEventListener("load", settle);
            image.removeEventListener("error", settle);
          };
          imageCleanups.push(cleanup);
          image.addEventListener("load", settle, { once: true });
          image.addEventListener("error", settle, { once: true });
        })),
    );

    void Promise.all([fontsReady, imagesReady]).then(() => finish("ready"));
  });
}
