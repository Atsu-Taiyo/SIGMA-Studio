"use client";
import { ChevronLeft, ChevronRight, ExternalLink, FileWarning } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { useT } from "@/lib/i18n/react";
import type { DesktopPdfPreviewFailure } from "@/types/desktop";
import {
  PdfPreviewError,
  PdfPreviewSession,
  type PdfAttachmentRef,
  type PdfPageImage,
} from "../application/pdf-attachment-preview";
import styles from "./AiPdfPreview.module.css";

/** 1 は、ページの幅を画面に合わせた大きさ。 */
const ZOOM_STEPS = [0.5, 0.75, 1, 1.5, 2, 3] as const;

type PageState =
  | { status: "loading"; previous: PdfPageImage | null }
  | { status: "ready"; image: PdfPageImage }
  | { status: "failed"; reason: DesktopPdfPreviewFailure };

/** 添付した PDF をアプリの中で見る画面。ページを送り、拡大し、要れば外のアプリで開く。 */
export function AiPdfPreviewDialog({ pdf, onClose }: { pdf: PdfAttachmentRef; onClose: () => void }) {
  const t = useT("ai");
  const [session, setSession] = useState<PdfPreviewSession | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [pageCount, setPageCount] = useState<number | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const [state, setState] = useState<PageState>({ status: "loading", previous: null });
  const [externalFailed, setExternalFailed] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  // 開いた時の PDF だけを見せる。親の描き直しで参照が変わっても、開き直さない。
  const [source] = useState(pdf);

  useEffect(() => {
    const next = new PdfPreviewSession(source);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 開く・閉じるを effect の寿命に合わせる (StrictMode の二度目でも新しく開く)
    setSession(next);
    return () => next.close();
  }, [source]);

  useEffect(() => {
    if (!session) return;
    let current = true;
    session.page(pageNumber).then((image) => {
      if (!current) return;
      setPageCount(image.pageCount);
      setState({ status: "ready", image });
      stageRef.current?.scrollTo({ top: 0, left: 0 });
      // 次のページは、送る前に描いておく。
      if (pageNumber < image.pageCount) session.page(pageNumber + 1).catch(() => undefined);
    }, (error: unknown) => {
      if (current) setState({ status: "failed", reason: error instanceof PdfPreviewError ? error.reason : "failed" });
    });
    return () => { current = false; };
  }, [session, pageNumber]);

  const goTo = (next: number) => {
    if (next < 1 || (pageCount !== null && next > pageCount) || next === pageNumber || pageCount === null) return;
    // 描いている間は、前のページを見せたままにする (白くちらつかせない)。
    setState((current) => ({ status: "loading", previous: current.status === "ready" ? current.image : null }));
    setPageNumber(next);
  };
  const zoomIndex = ZOOM_STEPS.indexOf(zoom as (typeof ZOOM_STEPS)[number]);
  const changeZoom = (step: number) => setZoom(ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, zoomIndex + step))]!);

  const handleKeyDown = (event: ReactKeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    // 拡大して横へ送れるときの左右キーは、紙面を送る。
    const scrollsSideways = Boolean(stageRef.current && stageRef.current.scrollWidth > stageRef.current.clientWidth + 1);
    if (event.key === "PageDown" || (event.key === "ArrowRight" && !scrollsSideways)) goTo(pageNumber + 1);
    else if (event.key === "PageUp" || (event.key === "ArrowLeft" && !scrollsSideways)) goTo(pageNumber - 1);
    else return;
    event.preventDefault();
  };

  const openExternally = () => {
    setExternalFailed(false);
    session?.openExternally().then((ok) => setExternalFailed(!ok), () => setExternalFailed(true));
  };

  const image = state.status === "ready" ? state.image : state.status === "loading" ? state.previous : null;
  const failed = state.status === "failed";

  return (
    <ModalFrame open size="xl" onDismiss={onClose} onKeyDown={handleKeyDown} data-ai-pdf-preview="">
      <ModalHeader
        title={pdf.name}
        onClose={onClose}
        actions={(
          <Button tone="secondary" size="sm" disabled={failed} onClick={openExternally}>
            <ExternalLink size={14} aria-hidden="true" />
            {t("pdfPreview.openExternally")}
          </Button>
        )}
      />
      <ModalBody className={styles.body} padding="none" scroll="hidden">
        {failed ? (
          <EmptyState
            role="alert"
            className={styles.failure}
            icon={FileWarning}
            message={t(`pdfPreview.failure.${state.reason}`)}
          />
        ) : (
          <>
            <div
              ref={stageRef}
              className={styles.stage}
              tabIndex={0}
              role="region"
              aria-label={t("pdfPreview.pageArea")}
              aria-busy={state.status === "loading"}
            >
              {image ? (
                /* eslint-disable-next-line @next/next/no-img-element -- 端末の中で描いたページの絵 (blob:)。最適化の対象ではない */
                <img
                  className={styles.page}
                  src={image.url}
                  alt={t("pdfPreview.pageImage", { replace: { name: pdf.name, page: pageNumber } })}
                  style={{ width: `${zoom * 100}%` }}
                  data-loading={state.status === "loading" ? "true" : undefined}
                  draggable={false}
                />
              ) : (
                <p className={styles.loading} role="status">{t("pdfPreview.loading")}</p>
              )}
            </div>
            <div className={styles.toolbar} role="toolbar" aria-label={t("pdfPreview.toolbar")}>
              <div className={styles.group}>
                <IconButton label={t("pdfPreview.previous")} tone="ghost" size="sm" disabled={pageNumber <= 1} onClick={() => goTo(pageNumber - 1)}>
                  <ChevronLeft size={16} aria-hidden="true" />
                </IconButton>
                <span className={styles.count} aria-live="polite">
                  {pageCount === null ? "–" : t("pdfPreview.pageOf", { replace: { page: pageNumber, count: pageCount } })}
                </span>
                <IconButton label={t("pdfPreview.next")} tone="ghost" size="sm" disabled={pageCount === null || pageNumber >= pageCount} onClick={() => goTo(pageNumber + 1)}>
                  <ChevronRight size={16} aria-hidden="true" />
                </IconButton>
              </div>
              {externalFailed ? <p className={styles.notice} role="alert">{t("pdfPreview.externalFailed")}</p> : null}
              <div className={styles.group}>
                <IconButton label={t("pdfPreview.zoomOut")} tone="ghost" size="sm" disabled={zoomIndex <= 0} onClick={() => changeZoom(-1)}>
                  <Icon name="zoomOut" />
                </IconButton>
                <Button tone="ghost" size="sm" title={t("pdfPreview.fitWidth")} onClick={() => setZoom(1)}>
                  {Math.round(zoom * 100)}%
                </Button>
                <IconButton label={t("pdfPreview.zoomIn")} tone="ghost" size="sm" disabled={zoomIndex >= ZOOM_STEPS.length - 1} onClick={() => changeZoom(1)}>
                  <Icon name="zoomIn" />
                </IconButton>
              </div>
            </div>
          </>
        )}
      </ModalBody>
    </ModalFrame>
  );
}
