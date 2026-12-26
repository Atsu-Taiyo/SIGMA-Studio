import {
  Component,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ErrorInfo,
  type ReactNode,
} from "react";

import { SigmaDocPrintSurface } from "@sigma-studio/viewer-internal/print-surface";

import type { SigmaDocument } from "./types.js";
import {
  normalizeVisibleParts,
  prepareViewerDocument,
  type SigmaDocViewerError,
  type SigmaDocViewerPart,
} from "./viewer-document.js";

export {
  SigmaDocParseError,
  parseSigmaDocument,
  type SigmaDocViewerError,
  type SigmaDocViewerPart,
} from "./viewer-document.js";

const CSS_PX_PER_MM = 96 / 25.4;

export interface SigmaDocViewerProps {
  document: SigmaDocument;
  visibleParts?: readonly SigmaDocViewerPart[];
  hideProblemNumbers?: boolean;
  maxHeightPx?: number;
  className?: string;
  style?: CSSProperties;
  onError?: (error: SigmaDocViewerError) => void;
}

export function SigmaDocViewer({
  document,
  visibleParts,
  hideProblemNumbers = false,
  maxHeightPx,
  className,
  style,
  onError,
}: SigmaDocViewerProps) {
  const [hydrated, setHydrated] = useState(false);
  const [fontRevision, setFontRevision] = useState(0);
  const normalizedVisibleParts = useMemo(() => normalizeVisibleParts(visibleParts), [visibleParts]);
  // 見せない部分は、空の行も残さない。紙面の `hints` は、公開の名前では `comments`。
  const problemDisplay = useMemo(() => normalizedVisibleParts && {
    problem: normalizedVisibleParts.includes("problem"),
    solution: normalizedVisibleParts.includes("solution"),
    hints: normalizedVisibleParts.includes("comments"),
  }, [normalizedVisibleParts]);
  const prepared = useMemo(
    () => prepareViewerDocument(document, normalizedVisibleParts, hideProblemNumbers),
    [document, normalizedVisibleParts, hideProblemNumbers],
  );

  useEffect(() => {
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated || prepared.kind !== "ready" || !onError) {
      return;
    }

    for (const error of prepared.errors) {
      safelyReportError(onError, error);
    }
  }, [hydrated, onError, prepared]);

  useEffect(() => {
    if (!hydrated || typeof globalThis.document === "undefined") {
      return;
    }

    const fonts = globalThis.document.fonts;
    if (!fonts) {
      return;
    }

    let cancelled = false;
    void fonts.ready.then(() => {
      if (!cancelled) {
        setFontRevision((revision) => revision + 1);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [hydrated, prepared.key]);

  const rootClassName = ["sigma-viewer", className].filter(Boolean).join(" ");

  if (!hydrated) {
    return (
      <section
        className={rootClassName}
        data-sigma-viewer="true"
        data-sigma-viewer-state="loading"
        aria-busy="true"
        style={style}
      >
        <span className="sigma-viewer__status">文書を準備しています。</span>
      </section>
    );
  }

  if (prepared.kind === "error") {
    if (onError) {
      // Invalid input is known before any render work. Reporting in an effect
      // would require conditionally calling a hook, so use a child reporter.
      return (
        <section
          className={rootClassName}
          data-sigma-viewer="true"
          data-sigma-viewer-state="error"
          style={style}
        >
          <ErrorReporter callback={onError} error={prepared.error} />
          <ViewerErrorMessage message={prepared.error.message} />
        </section>
      );
    }

    return (
      <section
        className={rootClassName}
        data-sigma-viewer="true"
        data-sigma-viewer-state="error"
        style={style}
      >
        <ViewerErrorMessage message={prepared.error.message} />
      </section>
    );
  }

  const pageWidthPx = prepared.document.pageLayout!.pageSize.widthMm * CSS_PX_PER_MM;
  const pageHeightPx = prepared.document.pageLayout!.pageSize.heightMm * CSS_PX_PER_MM;
  const renderKey = `${prepared.key}:${fontRevision}`;

  return (
    <section
      className={rootClassName}
      data-sigma-viewer="true"
      data-sigma-viewer-state="ready"
      style={style}
    >
      <ViewerHeightLimit maxHeightPx={maxHeightPx} resetKey={renderKey}>
        <ViewerRenderBoundary key={renderKey} onError={onError}>
          <SigmaDocPrintSurface
            document={prepared.document}
            referenceDocument={prepared.referenceDocument}
            problemDisplay={problemDisplay}
            displayMode="vertical"
            includePrintPageStyle={false}
            stackClassName="sigma-viewer__pages"
            renderPageFrame={({ page, pageNode }) => (
              <ResponsivePageFrame
                key={page.id}
                pageNumber={page.number}
                pageWidthPx={pageWidthPx}
                pageHeightPx={pageHeightPx}
              >
                {pageNode}
              </ResponsivePageFrame>
            )}
          />
          {prepared.placeholderAssetIds.map((assetId) => (
            <span
              key={assetId}
              className="sigma-viewer__asset-placeholder-marker"
              data-sigma-viewer-asset-placeholder={assetId}
              aria-hidden="true"
            />
          ))}
        </ViewerRenderBoundary>
      </ViewerHeightLimit>
    </section>
  );
}

function ViewerHeightLimit({
  maxHeightPx,
  resetKey,
  children,
}: {
  maxHeightPx?: number;
  resetKey: string;
  children: ReactNode;
}) {
  const contentId = useId();
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const resolvedMaxHeight = positiveFiniteNumber(maxHeightPx);

  useLayoutEffect(() => {
    setExpanded(false);
  }, [resetKey, resolvedMaxHeight]);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content || resolvedMaxHeight === undefined) {
      setOverflows(false);
      return;
    }

    const measureOverflow = () => {
      setOverflows(content.scrollHeight > resolvedMaxHeight + 0.5);
    };

    measureOverflow();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(measureOverflow);
      observer.observe(content);
      return () => observer.disconnect();
    }

    globalThis.addEventListener?.("resize", measureOverflow);
    return () => globalThis.removeEventListener?.("resize", measureOverflow);
  }, [resetKey, resolvedMaxHeight]);

  const constrained = resolvedMaxHeight !== undefined && !expanded;
  return (
    <div
      className={`sigma-viewer__viewport ${constrained ? "is-constrained" : ""}`}
      data-sigma-viewer-height-limited={constrained ? "true" : "false"}
      data-sigma-viewer-overflow={overflows ? "true" : "false"}
      style={constrained ? { maxHeight: `${resolvedMaxHeight}px` } : undefined}
    >
      <div className="sigma-viewer__viewport-content" id={contentId} ref={contentRef}>
        {children}
      </div>
      {constrained && overflows ? (
        <div className="sigma-viewer__overflow-control">
          <button
            type="button"
            className="sigma-viewer__expand-button"
            aria-controls={contentId}
            aria-expanded="false"
            onClick={() => setExpanded(true)}
          >
            すべて表示
          </button>
        </div>
      ) : null}
    </div>
  );
}

function ErrorReporter({ callback, error }: { callback: (error: SigmaDocViewerError) => void; error: SigmaDocViewerError }) {
  useEffect(() => {
    safelyReportError(callback, error);
  }, [callback, error]);
  return null;
}

function ViewerErrorMessage({ message }: { message: string }) {
  return (
    <div className="sigma-viewer__error" role="alert">
      {message}
    </div>
  );
}

interface ViewerRenderBoundaryProps {
  children: ReactNode;
  onError?: (error: SigmaDocViewerError) => void;
}

interface ViewerRenderBoundaryState {
  error: SigmaDocViewerError | null;
}

class ViewerRenderBoundary extends Component<ViewerRenderBoundaryProps, ViewerRenderBoundaryState> {
  state: ViewerRenderBoundaryState = { error: null };

  static getDerivedStateFromError(cause: unknown): ViewerRenderBoundaryState {
    return {
      error: {
        code: "render-failed",
        message: cause instanceof Error && cause.message
          ? `SigmaDocの描画に失敗しました: ${cause.message}`
          : "SigmaDocの描画に失敗しました。",
      },
    };
  }

  componentDidCatch(_cause: unknown, _info: ErrorInfo) {
    if (this.state.error && this.props.onError) {
      safelyReportError(this.props.onError, this.state.error);
    }
  }

  render() {
    if (this.state.error) {
      return <ViewerErrorMessage message={this.state.error.message} />;
    }
    return this.props.children;
  }
}

function ResponsivePageFrame({
  pageNumber,
  pageWidthPx,
  pageHeightPx,
  children,
}: {
  pageNumber: number;
  pageWidthPx: number;
  pageHeightPx: number;
  children: ReactNode;
}) {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(1);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame || !(pageWidthPx > 0)) {
      return;
    }

    const updateScale = () => {
      const availableWidth = frame.getBoundingClientRect().width;
      if (!(availableWidth > 0)) {
        return;
      }
      const widthRatio = availableWidth / pageWidthPx;
      const nextScale = widthRatio >= 0.999 ? 1 : Math.min(1, widthRatio);
      setScale((current) => Math.abs(current - nextScale) < 0.001 ? current : nextScale);
    };

    updateScale();
    if (typeof ResizeObserver === "undefined") {
      globalThis.addEventListener?.("resize", updateScale);
      return () => globalThis.removeEventListener?.("resize", updateScale);
    }

    const observer = new ResizeObserver(updateScale);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [pageWidthPx]);

  return (
    <div
      ref={frameRef}
      className="sigma-viewer__page"
      data-sigma-viewer-page={pageNumber}
      style={{
        width: "100%",
        maxWidth: `${pageWidthPx}px`,
        height: `${pageHeightPx * scale}px`,
      }}
    >
      <div
        className="sigma-viewer__page-scaler"
        style={{
          width: `${pageWidthPx}px`,
          height: `${pageHeightPx}px`,
          transform: `scale(${scale})`,
        }}
      >
        {children}
      </div>
    </div>
  );
}

function safelyReportError(callback: (error: SigmaDocViewerError) => void, error: SigmaDocViewerError) {
  try {
    callback(error);
  } catch {
    // A host callback must not make a read-only document disappear.
  }
}

function positiveFiniteNumber(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}
