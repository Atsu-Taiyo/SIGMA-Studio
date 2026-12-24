import { memo, useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode } from "react";
import { getPageMetrics, type OverlayShape, type PageBackground } from "@/features/document";
import { getShapeRotation, isPlainInk, type InkLine } from "@/features/drawing";
import { inkMarkup, PageColumnRules } from "@/features/rendering/adapters/react";
import { overlayStrokeWidth } from "@/features/rendering/core";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import { RunningRegionPageView } from "../page-canvas/running-region-view";
import { getWhiteboardBackgroundStyle } from "../page-canvas/whiteboard-background";
import { PageText, unname } from "./page-parts";
import type { PageLook, PageMark, PagePaper } from "./page-pictures";

/**
 * What a drawing looks up by its name (an arrowhead, a hatching, the grain of a pencil) is found once on a screen, and in the list
 * before the paper. With a name of its own, the paper does not lose its arrowheads when the list is closed.
 */
const ownName = (id: string) => "small-" + id;
const Mark = memo(function Mark({ shape, table, assets }: PageMark & { assets: PageLook["assets"] }) {
  const own = useMemo(() => ({ ...shape, id: ownName(shape.id) }), [shape]);
  return <OverlayShapeReadOnlyView shape={own} assets={assets} chartSourceTable={table}/>;
});
/** A stroke as it was written, and nothing but its line. The highlighter mixes with what lies under it, and tape lies over all. */
function isLine(shape: OverlayShape): shape is InkLine {
  if (!isPlainInk(shape) || ["highlighter", "tape"].includes(shape.props.ink.brush)) return false;
  const { dash, dashPattern, label } = shape.props;
  return dash === "solid" && !dashPattern?.length && !label && !getShapeRotation(shape) && !shape.flipX && !shape.flipY && (shape.opacity ?? 1) === 1;
}
const Line = memo(function Line({ shape: { id, x, y, props: { ink, size, strokeScale, points, color, strokeOpacity } } }: { shape: InkLine }) {
  const markup = inkMarkup({ ...ink, width: overlayStrokeWidth(size, strokeScale) }, points, { id: ownName(id), color, opacity: strokeOpacity, x, y });
  return <g data-ink-brush={ink.brush} dangerouslySetInnerHTML={{ __html: markup }}/>;
});
/** Strokes with no figure between them are one drawing. A page of handwriting has hundreds, and a box for each keeps an old iPad busy. */
function joined(marks: readonly PageMark[]) {
  const rows: (PageMark | InkLine[])[] = [];
  for (const mark of marks) {
    const last = rows.at(-1);
    if (!isLine(mark.shape)) rows.push(mark);
    else if (Array.isArray(last)) last.push(mark.shape);
    else rows.push([mark.shape]);
  }
  return rows;
}
/** Figures and strokes, drawn as on the paper and moved up to the start of their page. */
function PageMarks({ marks, assets, top, front }: { marks: readonly PageMark[]; assets: PageLook["assets"]; top: number; front?: boolean }) {
  const holder = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => unname(holder.current!));
  return <div ref={holder} className="notebook-page-marks" data-front={front || undefined} style={{ top }}>
    <div className="page-overlay-preview">{joined(marks).map(row => Array.isArray(row)
      ? <svg key={row[0].id} className="notebook-page-lines" aria-hidden="true">{row.map(shape => <Line key={shape.id} shape={shape}/>)}</svg>
      : <Mark key={row.shape.id} {...row} assets={assets}/>)}</div>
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
