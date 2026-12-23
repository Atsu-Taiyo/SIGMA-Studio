import { Check, Copy, FileText, Grid2X2, Grid3X3, ImageIcon, Plus, Redo2, Trash2, Undo2, X } from "lucide-react";
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ModalFrame } from "@/components/ui/Modal";
import { sanitizePagedClone } from "@/components/print/paged-render/page-windows";
import { getPageMetrics, type PageBackground, type SigmaDocument } from "@/features/document";
import { useT } from "@/lib/i18n/react";
import { convertToSections, notebookSections } from "@/lib/notebook";
import { getVisibleOverlayShapes, type ResolvedOverlayView } from "../overlay-canvas/view-cache";
import { OverlayPreview } from "../page-canvas/overlay-preview";
import { getWhiteboardBackgroundStyle } from "../page-canvas/whiteboard-background";
import { RunningRegionPageView } from "../page-canvas/running-region-view";
import { canvasSpace, locateSheets } from "./ink-geometry";
import { notebookHost } from "./host";
import { PageOutput, type PaperOutput } from "./PageOutput";
import { usePageDrag } from "./use-page-drag";
import { usePageView } from "./page-view";

type Block = { source: HTMLElement; x: number; y: number; w: number };
type Drawing = { shapes: ResolvedOverlayView["shapes"]; assets: ResolvedOverlayView["assets"]; node: HTMLElement };
type PageText = { signature: string; nodes: Element[] };
export type PictureCache = { drawings: Map<number, Drawing>; text: Map<number, PageText> };
const CACHE_LIMIT = 24;

function remember<T>(cache: Map<number, T>, page: number, item: T) {
  cache.set(page, item);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
}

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

function TextLayer({ blocks, page, cache }: { blocks: Block[]; page: number; cache: PictureCache["text"] }) {
  const holder = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const target = holder.current!;
    // Changed ink need not invalidate the text. Include placement because a preceding
    // paragraph can move identical markup to another position on the paper.
    const signature = JSON.stringify(blocks.map(({ source, x, y, w }) => [source.outerHTML, x, y, w]));
    const old = cache.get(page);
    cache.delete(page);
    const nodes = old?.signature === signature ? old.nodes : blocks.map(({ source, x, y, w }) => {
      const copy = source.cloneNode(true) as HTMLElement;
      sanitizePagedClone(copy);
      copy.removeAttribute("contenteditable");
      Object.assign(copy.style, { position: "absolute", left: x + "px", top: y + "px", width: w + "px", margin: "0", transform: "none" });
      return copy;
    });
    target.append(...nodes);
    return () => {
      target.replaceChildren();
      remember(cache, page, { signature, nodes });
    };
  }, [blocks, cache, page]);
  return <div ref={holder} className="notebook-page-text"/>;
}

// Only retain inert copies, never editor components or live strokes. Resolved shape
// identities survive edits on other pages (overlay-canvas/view-cache).
function DrawingLayers({ view, page, cache, top }: {
  view: ResolvedOverlayView; page: number; cache: PictureCache["drawings"]; top: number;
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
      remember(cache, page, { shapes, assets: view.assets, node });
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
      <TextLayer blocks={blocks[page]} page={page} cache={cache.text}/>
      {view && <DrawingLayers page={page} top={page * stride} cache={cache.drawings} view={view}/>}
    </span>
  </span>;
});

export type OverviewEdit =
  | { kind: "move"; id: string; to: string; after: boolean }
  | { kind: "insert"; id: string }
  | { kind: "duplicate" | "remove"; ids: ReadonlySet<string> };

export function PageOverview({ canvas, doc, count, current, go, close, cache, edit, undo, redo, omitTape }: {
  canvas: HTMLElement; doc: SigmaDocument; count: number; current: number;
  go(page: number): void; close(): void; cache: PictureCache; edit(action: OverviewEdit): void; undo(): void; redo(): void; omitTape: boolean;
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
  // A material without sections gets them with the first change of its pages.
  const paged = useMemo(() => convertToSections(doc), [doc]);
  const sections = locateSheets(canvas, notebookSections(paged));
  const editable = sections.length === count && sections.every((s, i) => s.page === i);
  const [choice, choose] = useState<Set<string>>();
  const [output, exportPage] = useState<PaperOutput>();
  const [failed, fail] = useState(false);
  const selecting = editable && choice !== undefined;
  // Section IDs survive reordering. Derive export order and count from the current paper.
  const pages = selecting ? sections.flatMap((s, i) => choice.has(s.id) ? [i] : []) : [];
  const ids = new Set(pages.map(i => sections[i].id));
  function pick(i: number) {
    if (!selecting) return go(i + 1);
    const id = sections[i].id;
    const next = new Set(ids);
    if (!next.delete(id)) next.add(id);
    choose(next);
  }
  /** The page a change is seen at, or the one after it. */
  const seek = useRef<{ id: string; next: boolean }>(undefined);
  function change(action: OverviewEdit, id = sections[pages[pages.length - 1]].id, next = true) {
    seek.current = { id, next };
    choose(undefined);
    edit(action);
  }
  usePageDrag(list, editable && !output, (id, to, after) => change({ kind: "move", id, to, after }, id, false));
  const size = large ? 228 : 144;
  // The page on the screen when the list opens. Afterwards the list stays where the hand left it.
  useLayoutEffect(() => {
    list.current!.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "center" });
  }, [size]);
  useLayoutEffect(() => {
    const wanted = seek.current;
    // Until the paper has been laid out again, the pages and the sections do not agree.
    if (!wanted || !editable) return;
    seek.current = undefined;
    const at = sections.findIndex(section => section.id === wanted.id);
    if (at >= 0) list.current!.children[Math.min(at + Number(wanted.next), count - 1)].scrollIntoView({ block: "nearest" });
  });
  // The pictures which are drawn stay while pages are added and taken away.
  const drawing = useRef(new Set([current - 1]));
  useLayoutEffect(() => {
    const root = list.current!;
    const wanted = new Set<number>();
    const drawn = drawing.current;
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
  }, [count, size]);
  return <ModalFrame open size="fullscreen" ariaLabel={t("notebook.panel")} onDismiss={close} surfaceClassName="notebook-overview">
    <header>
      <Button tone="ghost" iconOnly aria-label={t("aria.closePageList")} onClick={close}><X size={18}/></Button>
      <strong aria-live="polite">{selecting ? t("notebook.selectedPages", { value: pages.length }) : t("notebook.panel")}</strong>
      <span className="notebook-spacer"/>
      {editable && <>
        <Button tone="ghost" iconOnly aria-label={t("notebook.undo")} onClick={undo}><Undo2 size={18}/></Button>
        <Button tone="ghost" iconOnly aria-label={t("notebook.redo")} onClick={redo}><Redo2 size={18}/></Button>
      </>}
      {editable && <Button tone="ghost" onClick={() => { choose(selecting ? undefined : new Set()); fail(false); }}>
        {t(selecting ? "notebook.finish" : "notebook.selectPage")}
      </Button>}
      <Button tone="ghost" iconOnly aria-label={t("notebook.smaller")} aria-pressed={!large} onClick={() => enlarge(false)}><Grid3X3 size={18}/></Button>
      <Button tone="ghost" iconOnly aria-label={t("notebook.larger")} aria-pressed={large} onClick={() => enlarge(true)}><Grid2X2 size={18}/></Button>
    </header>
    <div className="notebook-thumbs" ref={list} inert={!!output} onContextMenu={event => event.preventDefault()} style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${size + 8}px), 1fr))` }}>
      {metrics.blocks.map((_, i) => <Button tone="ghost" key={i} data-index={i} aria-current={i + 1 === current ? "page" : undefined}
        data-sheet={editable ? sections[i].id : undefined}
        aria-pressed={selecting ? ids.has(sections[i].id) : undefined}
        aria-label={t("notebook.page", { value: i + 1 })} onClick={() => pick(i)}>
        {visible.has(i) ? <Picture doc={doc} metrics={metrics} size={size} page={i} view={view} cache={cache}
          background={sections.findLast(s => s.page !== undefined && s.page <= i)?.background ?? doc.pageLayout?.background}/>
          : <span style={{ height: size * metrics.height / metrics.width }}/>}
        <span>{i + 1}</span>
        {selecting && <span className="notebook-page-tick">{ids.has(sections[i].id) && <Check size={16}/>}</span>}
      </Button>)}
    </div>
    {pages.length > 0 && <footer inert={!!output}>
      <Button tone="ghost" onClick={() => change({ ids, kind:"duplicate" })}><Copy size={18}/>{t("notebook.duplicate")}</Button>
      <Button tone="ghost" disabled={pages.length !== 1} onClick={() => change({ id:sections[pages[0]].id, kind:"insert" })}><Plus size={18}/>{t("notebook.insertAfter")}</Button>
      {notebookHost() && (["png", "pdf"] as const).map(format =>
        <Button key={format} tone="ghost" onClick={() => { fail(false); exportPage({ doc, count, pages, format }); }}>
          {format === "png" ? <ImageIcon size={18}/> : <FileText size={18}/>}
          {format === "png" ? t("notebook.pageImage") : "PDF"}
        </Button>)}
      <Button tone="danger" onClick={() => { choose(undefined); edit({ ids, kind:"remove" }); }}><Trash2 size={18}/>{t("notebook.removePage")}</Button>
    </footer>}
    {failed && <div role="alert">{t("notebook.pageOutputFailed")}</div>}
    {output && <>
      <progress/>
      <PageOutput output={output} omitTape={omitTape} done={error => { exportPage(undefined); fail(error); }}/>
    </>}
  </ModalFrame>;
}
