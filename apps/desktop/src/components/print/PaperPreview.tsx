"use client";

import { useLayoutEffect, useRef, type ComponentProps } from "react";

import { PagedRenderSurface } from "./paged-render/PagedRenderSurface";
import styles from "./PaperPreview.module.css";

const CSS_PX_PER_MM = 96 / 25.4;

/**
 * 出力する紙面を、置いた場所の幅に収めて見せる。
 *
 * 縮めるのは切り出したページの見た目 (`transform`) だけで、紙面を組む隠れた面にも、PDF・TeX・印刷が読む
 * ページの寸法 (`offsetWidth`) にも触れない。紙より広い所では、等倍のまま見せる。
 */
export function PaperPreview({ paperWidthMm, ...surface }: ComponentProps<typeof PagedRenderSurface> & { paperWidthMm: number }) {
  const paneRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const pane = paneRef.current;
    const pages = pane?.querySelector<HTMLElement>(".paged-surface-pages");
    if (!pane || !pages || typeof ResizeObserver === "undefined") return;
    const fit = () => {
      const { paddingLeft, paddingRight } = getComputedStyle(pane);
      const room = pane.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
      const scale = paperWidthMm > 0 ? Math.min(1, room / (paperWidthMm * CSS_PX_PER_MM)) : 1;
      pane.toggleAttribute("data-fitted", scale < 1);
      pane.style.setProperty("--paper-scale", String(scale));
      // 縮めても並びの高さは元のままなので、余った分を詰める。
      pane.style.setProperty("--paper-slack", `${pages.offsetHeight * (1 - scale)}px`);
    };
    const observer = new ResizeObserver(fit);
    observer.observe(pane);
    observer.observe(pages);
    return () => observer.disconnect();
  }, [paperWidthMm]);

  return (
    <div className={`preview-scroll ${styles.pane}`} ref={paneRef}>
      <PagedRenderSurface {...surface} />
    </div>
  );
}
