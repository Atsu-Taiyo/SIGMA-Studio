"use client";

import { useCallback, useEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { PagedRenderSurface, type PagedRenderStateSnapshot } from "@/components/print/paged-render/PagedRenderSurface";
import { readPagedCanvasMetrics } from "@/components/print/paged-render/page-windows";
import { ensurePageLayout, getPageMetrics, type SigmaDocument } from "@/features/document";
import { measureBlockTops } from "./overlay-canvas/anchor";
import { connectLibraryFigures } from "./problem-library-figure-anchors";

/**
 * 飾りの描き込みが `ready` の後に紙面を組み直すことがある (PagedRenderSurface)。revision が
 * この間変わらなくなってから測る (`PagedThumbnailRenderer` と同じ待ち方)。
 */
const QUIET_AFTER_READY_MS = 350;

/**
 * ライブラリの教材を、元の紙面のまま画面の外で組み、図形を本文へ繋いで返す。
 *
 * 繋ぎ先は実測で決める (`docs/pdf-parity-architecture.md` の不変条件 3)。組むのは印刷プレビューと同じ
 * 紙面 (`PagedRenderSurface`) で、ここに独自のレイアウトは無い。解答に置かれた図形も繋ぐので、
 * 解答を出す `teacher` で組む。
 */
export function ProblemLibraryFigureProbe({ document, onDone, onFailed }: {
  document: SigmaDocument;
  onDone(document: SigmaDocument): void;
  onFailed(): void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef(0);
  const doneRef = useRef(false);
  const callbacksRef = useRef({ onDone, onFailed });
  useEffect(() => {
    callbacksRef.current = { onDone, onFailed };
  }, [onDone, onFailed]);
  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const handleRenderState = useCallback((snapshot: PagedRenderStateSnapshot) => {
    window.clearTimeout(timerRef.current);
    if (doneRef.current) return;
    const finish = (result: SigmaDocument | null) => {
      doneRef.current = true;
      if (result) callbacksRef.current.onDone(result);
      else callbacksRef.current.onFailed();
    };
    if (snapshot.state === "stalled") {
      finish(null);
      return;
    }
    if (snapshot.state !== "ready") return;
    timerRef.current = window.setTimeout(() => {
      const canvas = hostRef.current?.querySelector<HTMLElement>(".paged-surface-stage .page-canvas") ?? null;
      const flow = canvas?.querySelector<HTMLElement>(".page-flow") ?? null;
      const canvasMetrics = readPagedCanvasMetrics(canvas);
      if (!canvas || !flow || !canvasMetrics) {
        finish(null);
        return;
      }
      // 紙面が組まれたのと同じページ設定で読む (PagedRenderSurface も `ensurePageLayout` を通す)。
      const page = getPageMetrics(ensurePageLayout(document).pageLayout!);
      const totalHeight = (canvasMetrics.pageCount - 1) * canvasMetrics.pageStridePx + canvasMetrics.pageHeightPx;
      const { ordered } = measureBlockTops(
        canvas.querySelector(".page-overlay-layer") ?? canvas,
        flow,
        totalHeight,
        page.page.widthPx,
      );
      if (ordered.length === 0) {
        finish(null);
        return;
      }
      finish(connectLibraryFigures(document, ordered, {
        pageStridePx: canvasMetrics.pageStridePx,
        contentTopPx: page.margins.topPx,
        contentHeightPx: page.content.heightPx,
      }));
    }, QUIET_AFTER_READY_MS);
  }, [document]);

  if (typeof window === "undefined") return null;
  // 本体の教材の紙面と混ざらないよう <body> へ出す。測るために普通に組む必要があるので、隠さず画面の外へ置く。
  return createPortal(
    <div ref={hostRef} className="paged-thumbnail-host" aria-hidden="true" inert>
      <PagedRenderSurface document={document} profile="teacher" measurementOnly onRenderStateChange={handleRenderState} />
    </div>,
    window.document.body,
  );
}
