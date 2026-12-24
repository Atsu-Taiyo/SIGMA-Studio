import { memo, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { getPageMetrics, type PageBackground } from "@/features/document";
import { PageColumnRules } from "@/features/rendering/adapters/react";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import { RunningRegionPageView } from "../page-canvas/running-region-view";
import { getWhiteboardBackgroundStyle } from "../page-canvas/whiteboard-background";
import { PageText, unname } from "./page-parts";
import type { PageLook, PageMark, PagePaper } from "./page-pictures";

const Mark = memo(OverlayShapeReadOnlyView);
/** Figures and strokes, drawn as on the paper and moved up to the start of their page. */
function PageMarks({ marks, assets, top, front }: { marks: readonly PageMark[]; assets: PageLook["assets"]; top: number; front?: boolean }) {
  const holder = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => unname(holder.current!));
  return <div ref={holder} className="notebook-page-marks" data-front={front || undefined} style={{ top }}>
    <div className="page-overlay-preview">{marks.map(({ shape, table }) => <Mark key={shape.id} shape={shape} assets={assets} chartSourceTable={table}/>)}</div>
  </div>;
}

/** All that is on a page, in the order of the paper: the line between its columns, its header and footer, figures behind the text, the text, and what lies over it. */
export function PageInside({ look, page, count, paper: { width, height, stride, layout, title }, scale }: { look: PageLook; page: number; count: number; paper: PagePaper; scale: number }) {
  const metrics = layout && getPageMetrics(layout);
  return <span className="notebook-thumb-page" inert style={{ width, height, transform: `scale(${scale})`, "--page-width": width + "px" } as CSSProperties}>
    {metrics && <PageColumnRules metrics={metrics} pageNumber={page + 1}/>}
    {metrics && (["header", "footer"] as const).map(kind => layout[kind]?.enabled && <RunningRegionPageView key={kind}
      region={layout[kind]} kind={kind} layout={layout} metrics={metrics} title={title} pageNumber={page + 1} totalPages={count}/>)}
    <PageMarks marks={look.under} assets={look.assets} top={-look.page * stride}/>
    <PageText parts={look.text}/>
    <PageMarks marks={look.over} assets={look.assets} top={-look.page * stride} front/>
  </span>;
}

/** One page, small. Before its look is known, its paper alone. `children` lie over the picture. */
export const PageThumb = memo(function PageThumb({ look, page, count, width: shownWidth, background, paper, children }: {
  look?: PageLook; page: number; count: number; width: number; background?: PageBackground; paper: PagePaper; children?: ReactNode;
}) {
  const { width, height } = paper, scale = shownWidth / width;
  const pattern = getWhiteboardBackgroundStyle({ background, zoom: 100, panX: 0, panY: 0, sheet: { width, height, stroke: .7 / scale } });
  // Keep the editor's exact spacing. A transformed gradient can lose every subpixel rule in WebKit.
  const spacing = pattern?.backgroundSize.replace(/([\d.]+)px/g, (_, px) => Number(px) * scale + "px");
  return <span className="notebook-thumb" style={{ width: shownWidth, height: height * scale }}>
    {pattern && <span className="notebook-page-pattern" style={{ ...pattern, backgroundSize: spacing }}/>}
    {look && <PageInside look={look} page={page} count={count} paper={paper} scale={scale}/>}
    {children}
  </span>;
});
