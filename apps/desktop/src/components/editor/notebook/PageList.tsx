import { ArrowLeft, ArrowRight, Copy, Merge, Split, Trash2, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Button } from "@/components/ui/Button";
import type { PageBackground } from "@/features/document";
import type { ResolvedOverlayView } from "../overlay-canvas/view-cache";
import { OverlayPreview } from "../page-canvas/overlay-preview";
import { getWhiteboardBackgroundStyle } from "../page-canvas/whiteboard-background";
import { canvasSpace } from "./ink-geometry";
import { PageText, partsOnPages, type PagePart } from "./page-parts";
import { pageViewOf } from "./page-view";
import { useT } from "@/lib/i18n/react";

const THUMB_WIDTH = 116;

/** A small picture of one page, made from what the editor shows. */
function PagePicture({ canvas, page, background, text, view }: {
  canvas: HTMLElement; page: number; background?: PageBackground; text: readonly PagePart[]; view?: ResolvedOverlayView;
}) {
  const holder = useRef<HTMLSpanElement>(null);
  const [shown, show] = useState(false);
  const width = parseFloat(getComputedStyle(canvas).width) || canvas.offsetWidth;
  const height = Number(canvas.dataset.pageHeight) || width * 1.414;
  const scale = THUMB_WIDTH / width;
  useEffect(() => {
    const observer = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) show(true); }, { rootMargin: "300px" });
    observer.observe(holder.current!);
    return () => observer.disconnect();
  }, []);
  /** The figures and strokes where the paper has them, moved up to the start of the page. */
  const figures = (layer: "background" | "foreground") => view && <div className="notebook-page-marks" data-front={layer === "foreground" || undefined}
    style={{ top: -page * canvasSpace(canvas).stride }}>
    <OverlayPreview resolvedView={view} stackLayer={layer} visiblePageRange={{ start: page, end: page, overscan: 0 }}/>
  </div>;
  // The real spacing would be too fine to see here. Three times wider still tells the papers apart.
  return <span ref={holder} className="notebook-thumb" style={{ width: THUMB_WIDTH, height: height * scale,
    ...getWhiteboardBackgroundStyle({ background, sheet: { width, height, stroke: .7 / scale }, zoom: 300 * scale, panX: 0, panY: 0 }) }}>
    {shown && <span className="notebook-thumb-page" inert style={{ width, height, transform: `scale(${scale})`, "--page-width": width + "px" } as CSSProperties}>
      {figures("background")}
      <PageText parts={text}/>
      {figures("foreground")}
    </span>}
  </span>;
}

export type PageAction = "duplicate" | "earlier" | "later" | "merge" | "split" | "remove";

export function PageList({ canvas, pageCount, currentPage, backgrounds, go, act, disabled }: {
  canvas: HTMLElement; pageCount: number; currentPage: number;
  backgrounds: (PageBackground | undefined)[]; go(page: number): void; act(action: PageAction): void; disabled: Partial<Record<PageAction, boolean>>;
}) {
  const t = useT("editor");
  const list = useRef<HTMLDivElement>(null);
  const [text] = useState(() => partsOnPages(canvas, pageCount));
  const [view] = useState(() => pageViewOf(canvas));
  useLayoutEffect(() => { list.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "center" }); }, []);
  const actions: [PageAction, string, LucideIcon][] = [["earlier", t("notebook.earlier"), ArrowLeft], ["later", t("notebook.later"), ArrowRight],
    ["duplicate", t("notebook.duplicate"), Copy], ["split", t("notebook.split"), Split], ["merge", t("notebook.merge"), Merge],
    ["remove", t("notebook.removePage"), Trash2]];
  return <>
    <div className="notebook-thumbs" ref={list}>
      {text.map((parts, i) => <Button tone="ghost" key={i} aria-current={i + 1 === currentPage ? "page" : undefined}
        aria-label={t("notebook.page", { value: i + 1 })} onClick={() => go(i + 1)}>
        <PagePicture canvas={canvas} page={i} background={backgrounds[i]} text={parts} view={view}/>
        <span>{i + 1}</span>
      </Button>)}
    </div>
    <div className="notebook-page-actions">
      {actions.map(([id, label, Icon]) => <Button key={id} tone="ghost" disabled={disabled[id]} onClick={() => act(id)}>
        <Icon size={18} strokeWidth={1.8}/><span>{label}</span></Button>)}
    </div>
  </>;
}
