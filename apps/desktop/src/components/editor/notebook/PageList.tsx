import { ArrowLeft, ArrowRight, Copy, Merge, Plus, Split, Trash2, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import type { OverlayAsset } from "../overlay-canvas/types";
import type { OverlayShape, PageBackground, SigmaDocument } from "@/features/document";
import { getShapeBounds } from "@/features/drawing";
import { sanitizePagedClone } from "@/components/print/paged-render/page-windows";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import { canvasSpace } from "./ink-geometry";
import { paperPictureStyle } from "./PaperPicture";
import { useT } from "@/lib/i18n/react";

const THUMB_WIDTH = 116;

/** A small picture of one page, made from what the editor shows. */
export function PagePicture({ canvas, page, width: shownWidth = THUMB_WIDTH, background, shapes, assets, eager = false }: {
  canvas: HTMLElement; page: number; width?: number; background?: PageBackground; shapes: OverlayShape[]; assets: Record<string, OverlayAsset>;
  /** Draw at once instead of when it scrolls into view. */ eager?: boolean;
}) {
  const holder = useRef<HTMLSpanElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [shown, show] = useState(eager);
  const width = parseFloat(getComputedStyle(canvas).width) || canvas.offsetWidth;
  const height = Number(canvas.dataset.pageHeight) || width * 1.414;
  const scale = shownWidth / width;
  useEffect(() => {
    if (eager) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) show(true); }, { rootMargin: "300px" });
    observer.observe(holder.current!);
    return () => observer.disconnect();
  }, [eager]);
  useLayoutEffect(() => {
    const target = body.current;
    if (!shown || !target) return;
    const space = canvasSpace(canvas);
    const top = page * space.stride;
    for (const block of canvas.querySelectorAll<HTMLElement>(".page-flow [data-sigma-doc-id]")) {
      if (block.parentElement?.closest("[data-sigma-doc-id]")) continue;
      const box = space.box(block.getBoundingClientRect());
      if (box.y + box.h < top || box.y > top + height) continue;
      const copy = block.cloneNode(true) as HTMLElement;
      sanitizePagedClone(copy);
      Object.assign(copy.style, { position: "absolute", left: box.x + "px", top: box.y - top + "px", width: box.w + "px", margin: "0" });
      target.append(copy);
    }
    return () => target.replaceChildren();
  }, [canvas, page, height, shown]);
  return <span ref={holder} className="notebook-thumb" style={{ width: shownWidth, height: height * scale,
    ...paperPictureStyle(background, shownWidth, { width, height }) }}>
    {shown && <span className="notebook-thumb-page" inert style={{ width, height, transform: `scale(${scale})` }}>
      <div ref={body}/>
      <span style={{ position: "absolute", left: 0, top: -page * canvasSpace(canvas).stride }}>
        {shapes.map(shape => <OverlayShapeReadOnlyView key={shape.id} shape={shape} assets={assets}/>)}
      </span>
    </span>}
  </span>;
}

export type PageAction = "add" | "duplicate" | "earlier" | "later" | "merge" | "split" | "remove";

export function PageList({ canvas, doc, shapes, pageCount, currentPage, backgrounds, go, act, disabled }: {
  canvas: HTMLElement; doc: SigmaDocument; shapes: OverlayShape[]; pageCount: number; currentPage: number;
  backgrounds: (PageBackground | undefined)[]; go(page: number): void; act(action: PageAction): void; disabled: Partial<Record<PageAction, boolean>>;
}) {
  const t = useT("editor");
  const list = useRef<HTMLDivElement>(null);
  const [byPage] = useState(() => {
    const { stride } = canvasSpace(canvas);
    const pages = Array.from({ length: pageCount }, () => [] as OverlayShape[]);
    for (const shape of shapes) {
      const box = getShapeBounds(shape);
      for (let i = Math.max(0, Math.floor(box.y / stride)); i <= Math.floor((box.y + box.h) / stride); i++) pages[i]?.push(shape);
    }
    return pages;
  });
  useLayoutEffect(() => { list.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "center" }); }, []);
  const assets = (doc.pageLayout?.overlay?.overlaySnapshot?.assets ?? {}) as Record<string, OverlayAsset>;
  return <>
    <div className="notebook-thumbs" ref={list}>
      {byPage.map((items, i) => <Button tone="ghost" key={i} aria-current={i + 1 === currentPage ? "page" : undefined}
        aria-label={t("notebook.page", { value: i + 1 })} onClick={() => go(i + 1)}>
        <PagePicture canvas={canvas} page={i} background={backgrounds[i]} shapes={items} assets={assets}/>
        <span>{i + 1}</span>
      </Button>)}
    </div>
    <PageActions act={act} disabled={disabled}/>
  </>;
}

function PageActions({ act, disabled }: { act(action: PageAction): void; disabled: Partial<Record<PageAction, boolean>> }) {
  const t = useT("editor");
  const actions: [PageAction, string, LucideIcon][] = [["add", t("notebook.add"), Plus], ["earlier", t("notebook.earlier"), ArrowLeft], ["later", t("notebook.later"), ArrowRight],
    ["duplicate", t("notebook.duplicate"), Copy], ["split", t("notebook.split"), Split], ["merge", t("notebook.merge"), Merge],
    ["remove", t("notebook.removePage"), Trash2]];
  return <div className="notebook-page-actions">
      {actions.map(([id, label, Icon]) => <Button key={id} tone="ghost" disabled={disabled[id]} onClick={() => act(id)}>
        <Icon size={18} strokeWidth={1.8}/><span>{label}</span></Button>)}
    </div>;
}
