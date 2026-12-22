import { Grid2X2, Grid3X3, X } from "lucide-react";
import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { ModalFrame } from "@/components/ui/Modal";
import { sanitizePagedClone } from "@/components/print/paged-render/page-windows";
import { getPageMetrics, type PageBackground, type SigmaDocument } from "@/features/document";
import { useT } from "@/lib/i18n/react";
import { getVisibleOverlayShapes, type ResolvedOverlayView } from "../overlay-canvas/view-cache";
import { OverlayPreview } from "../page-canvas/overlay-preview";
import { getWhiteboardBackgroundStyle } from "../page-canvas/whiteboard-background";
import { RunningRegionPageView } from "../page-canvas/running-region-view";
import { canvasSpace, locateSheets } from "./ink-geometry";
import { usePageView } from "./page-view";

type Block = { source: HTMLElement; x: number; y: number; w: number };
type Drawing = { shapes: ResolvedOverlayView["shapes"]; assets: ResolvedOverlayView["assets"]; node: HTMLElement };
export type PictureCache = Map<number, Drawing>;

function measure(canvas: HTMLElement, count: number) {
  const space = canvasSpace(canvas);
  const width = space.rect.width / space.scale, height = Number(canvas.dataset.pageHeight);
  const blocks = Array.from({ length: count }, () => [] as Block[]);
  for (const source of canvas.querySelectorAll<HTMLElement>(".page-flow [data-sigma-doc-id]")) {
    if (source.parentElement?.closest("[data-sigma-doc-id]")) continue;
    const { x, y, w, h } = space.box(source.getBoundingClientRect());
    for (let i = Math.max(0, Math.floor(y / space.stride)); i < count && i * space.stride < y + h; i++) {
      blocks[i].push({ source, x, y: y - i * space.stride, w });
    }
  }
  return { blocks, width, height, stride: space.stride };
}

function TextLayer({ blocks }: { blocks: Block[] }) {
  const holder = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const target = holder.current!;
    for (const { source, x, y, w } of blocks) {
      const copy = source.cloneNode(true) as HTMLElement;
      sanitizePagedClone(copy);
      copy.removeAttribute("contenteditable");
      Object.assign(copy.style, { position: "absolute", left: x + "px", top: y + "px", width: w + "px", margin: "0", transform: "none" });
      target.append(copy);
    }
    return () => target.replaceChildren();
  }, [blocks]);
  return <div ref={holder} className="notebook-page-text"/>;
}

// Only retain inert copies, never editor components or live strokes. Resolved shape
// identities survive edits on other pages (overlay-canvas/view-cache).
function DrawingLayers({ view, page, cache, top }: {
  view: ResolvedOverlayView; page: number; cache: PictureCache; top: number;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const range = useMemo(() => ({ start: page, end: page, overscan: 0 }), [page]);
  const { shapes, cached } = useMemo(() => {
    const shapes = getVisibleOverlayShapes(view, "all", range);
    const old = cache.get(page);
    const reusable = old && old.shapes.length === shapes.length && shapes.every((s, i) => s === old.shapes[i])
      && !shapes.some(s => s.type === "chartShape" || (s.type === "image" && old.assets !== view.assets));
    return { shapes, cached: reusable ? old.node : null };
  }, [cache, page, range, view]);
  useLayoutEffect(() => {
    const host = holder.current!;
    cache.delete(page);
    if (cached) host.append(cached);
    return () => {
      const node = cached ?? host.firstElementChild?.cloneNode(true) as HTMLElement | undefined;
      cached?.remove();
      if (!node) return;
      cache.set(page, { shapes, assets: view.assets, node });
      if (cache.size > 24) cache.delete(cache.keys().next().value!);
    };
  }, [cache, page, shapes, cached, view]);
  return <div ref={holder} style={{ position: "absolute", inset: 0, top: -top }}>
    {!cached && <div>
      <OverlayPreview resolvedView={view} visiblePageRange={range} stackLayer="background"/>
      <div className="notebook-page-front"><OverlayPreview resolvedView={view} visiblePageRange={range}/></div>
    </div>}
  </div>;
}

const Picture = memo(function Picture({ doc, page, metrics, background, view, cache, size }: {
  doc: SigmaDocument; page: number; metrics: ReturnType<typeof measure>; background?: PageBackground;
  view?: ResolvedOverlayView; cache: PictureCache; size: number;
}) {
  const { width, height, blocks, stride } = metrics;
  const scale = size / width, layout = doc.pageLayout;
  const pattern = getWhiteboardBackgroundStyle({ background, zoom: 100, panX: 0, panY: 0, sheet: { width, height, stroke: .7 / scale } });
  // Keep the editor's exact spacing. A transformed gradient can lose every subpixel rule in WebKit.
  const spacing = pattern?.backgroundSize.replace(/([\d.]+)px/g, (_, px) => Number(px) * scale + "px");
  return <span className="notebook-thumb" style={{ width: size, height: size * height / width }}>
    {pattern && <span className="notebook-page-pattern" style={{ ...pattern, backgroundSize: spacing }}/>}
    <span className="notebook-thumb-page" inert style={{ width, height, transform: `scale(${scale})` }}>
      {layout && (["header", "footer"] as const).map(kind => layout[kind]?.enabled && <RunningRegionPageView key={kind}
        region={layout[kind]} kind={kind} layout={layout} metrics={getPageMetrics(layout)}
        title={doc.metadata.title} pageNumber={page+1} totalPages={blocks.length}/> )}
      <TextLayer blocks={blocks[page]}/>
      {view && <DrawingLayers page={page} top={page * stride} cache={cache} view={view}/>}
    </span>
  </span>;
});

export function PageOverview({ canvas, doc, count, current, go, close, cache, actions }: {
  canvas: HTMLElement; doc: SigmaDocument; count: number; current: number;
  go(page: number): void; close(): void; cache: PictureCache; actions: ReactNode;
}) {
  const t = useT("editor");
  const list = useRef<HTMLDivElement>(null);
  const view = usePageView(canvas);
  const [large, enlarge] = useState(false);
  const [visible, setVisible] = useState(() => new Set([current - 1]));
  // An ink layout update can follow a text reflow without changing the page count.
  const metrics = useMemo(() => measure(canvas, count),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- measure the DOM after the editor commits the updated text or layout
    [canvas, count, view?.revision, doc.content]);
  const sections = locateSheets(canvas, doc.pageLayout?.sections ?? []);
  const editable = sections.length === count && sections.every((s, i) => s.page === i);
  const size = large ? 228 : 144;
  useLayoutEffect(() => {
    const root = list.current!;
    root.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "center" });
    const wanted = new Set<number>();
    const drawn = new Set<number>([current - 1]);
    let frame = 0;
    const paint = () => {
      frame = 0;
      for (const index of drawn) if (!wanted.has(index)) drawn.delete(index);
      const missing = [...wanted].filter(i => !drawn.has(i));
      for (const index of missing.slice(0, 3)) drawn.add(index);
      setVisible(new Set(drawn));
      if (missing.length > 3) frame = requestAnimationFrame(paint);
    };
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const index = Number((entry.target as HTMLElement).dataset.index);
        if (entry.isIntersecting) wanted.add(index);
        else wanted.delete(index);
      }
      if (!frame) frame = requestAnimationFrame(paint);
    }, { root, rootMargin: "80px" });
    for (const cell of root.children) observer.observe(cell);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [count, size, current]);
  return <ModalFrame open size="fullscreen" ariaLabel={t("notebook.panel")} onDismiss={close} surfaceClassName="notebook-overview">
    <header>
      <Button tone="ghost" iconOnly aria-label={t("aria.closePageList")} onClick={close}><X size={18}/></Button>
      <strong>{t("notebook.panel")}</strong>
      <span className="notebook-spacer"/>
      <Button tone="ghost" iconOnly aria-label={t("notebook.smaller")} aria-pressed={!large} onClick={() => enlarge(false)}><Grid3X3 size={18}/></Button>
      <Button tone="ghost" iconOnly aria-label={t("notebook.larger")} aria-pressed={large} onClick={() => enlarge(true)}><Grid2X2 size={18}/></Button>
    </header>
    <div className="notebook-thumbs" ref={list} style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${size + 8}px), 1fr))` }}>
      {metrics.blocks.map((_, i) => <Button tone="ghost" key={i} data-index={i} aria-current={i + 1 === current ? "page" : undefined}
        aria-label={t("notebook.page", { value: i + 1 })} onClick={() => go(i + 1)}>
        {visible.has(i) ? <Picture doc={doc} metrics={metrics} size={size} page={i} view={view} cache={cache}
          background={sections.findLast(s => s.page !== undefined && s.page <= i)?.background ?? doc.pageLayout?.background}/>
          : <span style={{ height: size * metrics.height / metrics.width }}/>}
        <span>{i + 1}</span>
      </Button>)}
    </div>
    {editable && actions}
  </ModalFrame>;
}
