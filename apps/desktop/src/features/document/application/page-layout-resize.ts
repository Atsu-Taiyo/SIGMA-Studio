import type { PageLayout } from "../model";
import { DEFAULT_PAGE_FOOTER, DEFAULT_PAGE_HEADER, MIN_PAGE_BODY_HEIGHT_MM, mmToPx } from "./page-layout";
import type { PageRunningRegionKind } from "./page-running-region-layout";

export type PageRunningRegionResizeEdge = "start" | "end";
export type PageHorizontalMarginResizeEdge = "left" | "right";

export interface PageRunningRegionResizeInput {
  kind: PageRunningRegionKind;
  edge: PageRunningRegionResizeEdge;
  startTopMm: number;
  startBottomMm: number;
  baseLayout: PageLayout;
}

export interface PageHorizontalMarginResizeInput {
  edge: PageHorizontalMarginResizeEdge;
  startLeftMm: number;
  startRightMm: number;
  baseLayout: PageLayout;
}

export function enablePageRunningRegion(
  layout: PageLayout,
  kind: PageRunningRegionKind,
): PageLayout {
  const current = layout[kind];
  if (!current || current.enabled) {
    // 表示中の帯は、高さが 0mm でもそのまま。打つたびに既定の高さへ戻さない。
    return layout;
  }

  // 0mm に畳んで隠した帯を出し直すときは、見つけて掴める既定の高さから始める。
  const defaultHeightMm = (kind === "header" ? DEFAULT_PAGE_HEADER : DEFAULT_PAGE_FOOTER).heightMm;
  return {
    ...layout,
    [kind]: {
      ...current,
      enabled: true,
      offsetMm: Math.max(0, current.offsetMm),
      heightMm: current.heightMm > 0 ? current.heightMm : defaultHeightMm,
    },
  };
}

export function getRunningRegionBoundsMm(
  layout: PageLayout,
  kind: PageRunningRegionKind,
): { topMm: number; bottomMm: number } {
  const region = layout[kind];
  if (!region) {
    return { topMm: 0, bottomMm: 0 };
  }

  if (kind === "header") {
    return {
      topMm: region.offsetMm,
      bottomMm: region.offsetMm + region.heightMm,
    };
  }

  const bottomMm = layout.pageSize.heightMm - region.offsetMm;
  return {
    topMm: bottomMm - region.heightMm,
    bottomMm,
  };
}

export function resizeRunningRegionLayout(
  drag: PageRunningRegionResizeInput,
  deltaMm: number,
): PageLayout {
  const { baseLayout, kind } = drag;
  // 高さは 0mm まで縮められる (帯が場所を取らない)。
  const minHeightMm = 0;
  const pageHeightMm = baseLayout.pageSize.heightMm;
  let topMm = drag.startTopMm;
  let bottomMm = drag.startBottomMm;

  if (kind === "header") {
    const maxBottomMm = Math.max(
      minHeightMm,
      pageHeightMm - baseLayout.marginsMm.bottom - MIN_PAGE_BODY_HEIGHT_MM,
    );
    if (drag.edge === "start") {
      topMm = clampNumber(
        drag.startTopMm + deltaMm,
        0,
        Math.min(bottomMm - minHeightMm, maxBottomMm - minHeightMm),
      );
    } else {
      bottomMm = clampNumber(
        drag.startBottomMm + deltaMm,
        topMm + minHeightMm,
        maxBottomMm,
      );
    }
  } else {
    const minTopMm = Math.min(
      pageHeightMm - minHeightMm,
      baseLayout.marginsMm.top + MIN_PAGE_BODY_HEIGHT_MM,
    );
    if (drag.edge === "start") {
      topMm = clampNumber(
        drag.startTopMm + deltaMm,
        minTopMm,
        bottomMm - minHeightMm,
      );
    } else {
      bottomMm = clampNumber(
        drag.startBottomMm + deltaMm,
        topMm + minHeightMm,
        pageHeightMm,
      );
    }
  }

  const current = baseLayout[kind];
  if (!current) {
    return baseLayout;
  }

  const nextRegion = kind === "header"
    ? {
        ...current,
        offsetMm: roundMm(topMm),
        heightMm: roundMm(bottomMm - topMm),
      }
    : {
        ...current,
        offsetMm: roundMm(pageHeightMm - bottomMm),
        heightMm: roundMm(bottomMm - topMm),
      };

  return alignMarginToRunningRegionBoundary(keepRunningFiguresOnPage(
    baseLayout, { ...baseLayout, [kind]: nextRegion }, kind,
  ), kind);
}

/** Settings can stay open while a peer adds a drawing. Use the current overlay, never a draft copy. */
export function keepRunningFiguresOnPage(baseLayout: PageLayout, next: PageLayout, kind: PageRunningRegionKind): PageLayout {
  const current = baseLayout[kind];
  const region = next[kind];
  if (!current || !region) return next;
  const nextRegion = { ...region, overlay: current.overlay };
  // The band controls text flow; its edges must not carry the drawings with them.
  // Keep the stored region-relative coordinates aligned with the same page position,
  // using the rounded bounds that will actually be rendered and saved.
  const nextTopMm = kind === "header"
    ? nextRegion.offsetMm
    : baseLayout.pageSize.heightMm - nextRegion.offsetMm - nextRegion.heightMm;
  const overlayDeltaY = mmToPx(getRunningRegionBoundsMm(baseLayout, kind).topMm - nextTopMm);
  const snapshot = current.overlay?.overlaySnapshot;
  if (snapshot && overlayDeltaY !== 0) {
    nextRegion.overlay = {
      ...current.overlay,
      overlaySnapshot: {
        ...snapshot,
        shapes: snapshot.shapes.map((shape) => ({
          ...shape,
          y: shape.y + overlayDeltaY,
          ...(shape.anchor?.type === "block" ? {
            anchor: {
              ...shape.anchor,
              dy: shape.anchor.dy + overlayDeltaY,
              ...(shape.anchor.line ? { line: { ...shape.anchor.line, dy: shape.anchor.line.dy + overlayDeltaY } } : {}),
            },
          } : {}),
        })),
      },
    };
  }

  return nextRegion.overlay === region.overlay ? next : { ...next, [kind]: nextRegion };
}

export function alignMarginToRunningRegionBoundary(
  layout: PageLayout,
  kind: PageRunningRegionKind,
): PageLayout {
  const bounds = getRunningRegionBoundsMm(layout, kind);
  return {
    ...layout,
    marginsMm: {
      ...layout.marginsMm,
      ...(kind === "header"
        ? { top: roundMm(bounds.bottomMm) }
        : { bottom: roundMm(layout.pageSize.heightMm - bounds.topMm) }),
    },
  };
}

export function resizeHorizontalMarginsLayout(
  drag: PageHorizontalMarginResizeInput,
  deltaMm: number,
): PageLayout {
  const { baseLayout } = drag;
  const minContentWidthMm = Math.min(60, baseLayout.pageSize.widthMm / 2);
  let leftMm = drag.startLeftMm;
  let rightMm = drag.startRightMm;

  if (drag.edge === "left") {
    leftMm = clampNumber(
      drag.startLeftMm + deltaMm,
      0,
      Math.max(0, baseLayout.pageSize.widthMm - drag.startRightMm - minContentWidthMm),
    );
  } else {
    rightMm = clampNumber(
      drag.startRightMm - deltaMm,
      0,
      Math.max(0, baseLayout.pageSize.widthMm - drag.startLeftMm - minContentWidthMm),
    );
  }

  return {
    ...baseLayout,
    marginsMm: {
      ...baseLayout.marginsMm,
      left: roundMm(leftMm),
      right: roundMm(rightMm),
    },
  };
}

export function clampNumber(value: number, min: number, max: number): number {
  const safeMax = Math.max(min, max);
  return Math.min(safeMax, Math.max(min, value));
}

export function roundMm(value: number): number {
  return Math.round(value * 2) / 2;
}

export function roundHalfMm(value: number): number {
  return roundMm(value);
}

/**
 * The overlay coordinate space of a running region, in px.
 *
 * The editing band and the displayed region used to compute this separately and disagreed by the
 * page sheet's 2px border. Nobody noticed because the overlay was an SVG string whose `viewBox`
 * scaled the difference away — but a React overlay places shapes at absolute px, so the same shape
 * would sit in two places depending on whether the band was open. Both surfaces read this.
 */
export function getRunningRegionOverlaySize(
  contentWidthPx: number,
  region: { heightMm: number } | undefined,
): { heightPx: number; widthPx: number } {
  return {
    heightPx: mmToPx(region?.heightMm ?? 0),
    widthPx: Math.max(0, contentWidthPx),
  };
}
