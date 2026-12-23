import { memo, useLayoutEffect, useRef, type ReactNode } from "react";
import { sanitizePagedClone } from "@/components/print/paged-render/page-windows";
import { getPageMetrics, type PageBackground } from "@/features/document";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import { RunningRegionPageView } from "../page-canvas/running-region-view";
import { getWhiteboardBackgroundStyle } from "../page-canvas/whiteboard-background";
import type { PageLook, PageMark, PagePaper, PlacedBlock } from "./page-pictures";

/** The paper is searched by these, also for what lies on a page it has not mounted. A picture must not be found in its place. */
const NAMES = ["id", "data-sigma-doc-id", "data-id", "data-flow-unit-id", "data-page-section-id", "data-inline-math-field-id", "data-overlay-shape-id"];
const NAMED = NAMES.map(name => `[${name}]`).join();
function unname(root: Element) {
  for (const el of [root, ...root.querySelectorAll(NAMED)]) {
    // What a drawing refers to by its id (an arrowhead, a frame that crops) is the same in both.
    if (!(el instanceof SVGElement)) for (const name of NAMES) el.removeAttribute(name);
  }
}

/** The text of the page as the paper shows it: copies, in which nothing can be edited. */
function PageText({ blocks }: { blocks: readonly PlacedBlock[] }) {
  const holder = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    holder.current!.replaceChildren(...blocks.map(({ source, x, y, w }) => {
      const copy = source.cloneNode(true) as HTMLElement;
      sanitizePagedClone(copy);
      unname(copy);
      copy.removeAttribute("contenteditable");
      Object.assign(copy.style, { position: "absolute", left: x + "px", top: y + "px", width: w + "px", margin: "0", transform: "none" });
      return copy;
    }));
  }, [blocks]);
  return <div ref={holder} className="notebook-page-text"/>;
}

const Mark = memo(OverlayShapeReadOnlyView);
/** Figures and strokes, drawn as on the paper and moved up to the start of their page. */
function PageMarks({ marks, assets, top, front }: { marks: readonly PageMark[]; assets: PageLook["assets"]; top: number; front?: boolean }) {
  const holder = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => unname(holder.current!));
  return <div ref={holder} className="notebook-page-marks" data-front={front || undefined} style={{ top }}>
    <div className="page-overlay-preview">{marks.map(({ shape, table }) => <Mark key={shape.id} shape={shape} assets={assets} chartSourceTable={table}/>)}</div>
  </div>;
}

/** One page, small. Before its look is known, its paper alone. `children` lie over the picture. */
export const PageThumb = memo(function PageThumb({ look, page, count, width: shownWidth, background, paper, children }: {
  look?: PageLook; page: number; count: number; width: number; background?: PageBackground; paper: PagePaper; children?: ReactNode;
}) {
  const { width, height, stride, layout } = paper, scale = shownWidth / width;
  const pattern = getWhiteboardBackgroundStyle({ background, zoom: 100, panX: 0, panY: 0, sheet: { width, height, stroke: .7 / scale } });
  // Keep the editor's exact spacing. A transformed gradient can lose every subpixel rule in WebKit.
  const spacing = pattern?.backgroundSize.replace(/([\d.]+)px/g, (_, px) => Number(px) * scale + "px");
  return <span className="notebook-thumb" style={{ width: shownWidth, height: height * scale }}>
    {pattern && <span className="notebook-page-pattern" style={{ ...pattern, backgroundSize: spacing }}/>}
    {look && <span className="notebook-thumb-page" inert style={{ width, height, transform: `scale(${scale})` }}>
      {layout && (["header", "footer"] as const).map(kind => layout[kind]?.enabled && <RunningRegionPageView key={kind}
        region={layout[kind]} kind={kind} layout={layout} metrics={getPageMetrics(layout)} title={paper.title} pageNumber={page + 1} totalPages={count}/>)}
      <PageMarks marks={look.under} assets={look.assets} top={-look.page * stride}/>
      <PageText blocks={look.blocks}/>
      <PageMarks marks={look.over} assets={look.assets} top={-look.page * stride} front/>
    </span>}
    {children}
  </span>;
});
