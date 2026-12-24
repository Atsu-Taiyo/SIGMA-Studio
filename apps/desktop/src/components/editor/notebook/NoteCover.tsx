import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { OverlayAsset } from "../overlay-canvas/types";
import type { OverlayShape, PageBackground, SigmaDocument } from "@/features/document";
import { getShapeBounds } from "@/features/drawing";
import { sanitizePagedClone } from "@/components/print/paged-render/page-windows";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import { getWhiteboardBackgroundStyle } from "../page-canvas/whiteboard-background";
import { waitForNextPaint } from "../region-capture/region-capture-client";
import { canvasSpace } from "./ink-geometry";
import { paperPictureStyle } from "./PaperPicture";

const COVER_WIDTH = 280;
const COVER_HEIGHT = 372;
const BOARD_MARGIN_PX = 24;

function BoardPicture({ shapes, assets, background }: { shapes: OverlayShape[]; assets: Record<string, OverlayAsset>; background?: PageBackground }) {
  const boxes = shapes.map(getShapeBounds);
  const left = Math.min(...boxes.map(box => box.x)), top = Math.min(...boxes.map(box => box.y));
  const width = Math.max(...boxes.map(box => box.x + box.w)) - left, height = Math.max(...boxes.map(box => box.y + box.h)) - top;
  const scale = boxes.length ? Math.min((COVER_WIDTH - BOARD_MARGIN_PX * 2) / width, (COVER_HEIGHT - BOARD_MARGIN_PX * 2) / height, 1) : 1;
  const x = (COVER_WIDTH - width * scale) / 2 - left * scale, y = (COVER_HEIGHT - height * scale) / 2 - top * scale;
  return <span className="notebook-thumb" style={{ width: COVER_WIDTH, height: COVER_HEIGHT,
    ...getWhiteboardBackgroundStyle({ background: background ?? "dots", zoom: 80, panX: 0, panY: 0 }) }}>
    {boxes.length > 0 && <span className="notebook-thumb-page" inert style={{ transform: `translate(${x}px, ${y}px) scale(${scale})` }}>
      {shapes.map(shape => <OverlayShapeReadOnlyView key={shape.id} shape={shape} assets={assets}/>)}
    </span>}
  </span>;
}

/** A small picture of the first page, made from what the editor shows. */
function PagePicture({ canvas, background, shapes, assets }: { canvas: HTMLElement; background?: PageBackground; shapes: OverlayShape[]; assets: Record<string, OverlayAsset> }) {
  const body = useRef<HTMLDivElement>(null);
  const width = parseFloat(getComputedStyle(canvas).width) || canvas.offsetWidth, height = pageHeight(canvas, width), scale = COVER_WIDTH / width;
  useLayoutEffect(() => {
    const target = body.current!, space = canvasSpace(canvas);
    for (const block of canvas.querySelectorAll<HTMLElement>(".page-flow [data-sigma-doc-id]")) {
      if (block.parentElement?.closest("[data-sigma-doc-id]")) continue;
      const box = space.box(block.getBoundingClientRect());
      if (box.y + box.h < 0 || box.y > height) continue;
      const copy = block.cloneNode(true) as HTMLElement;
      sanitizePagedClone(copy);
      Object.assign(copy.style, { position: "absolute", left: box.x + "px", top: box.y + "px", width: box.w + "px", margin: "0" });
      target.append(copy);
    }
    return () => target.replaceChildren();
  }, [canvas, height]);
  return <span className="notebook-thumb" style={{ width: COVER_WIDTH, height: height * scale, ...paperPictureStyle(background, COVER_WIDTH, { width, height }) }}>
    <span className="notebook-thumb-page" inert style={{ width, height, transform: `scale(${scale})` }}>
      <div ref={body}/>
      <span style={{ position: "absolute", left: 0, top: 0 }}>
        {shapes.map(shape => <OverlayShapeReadOnlyView key={shape.id} shape={shape} assets={assets}/>)}
      </span>
    </span>
  </span>;
}

export type CoverSize = { width: number; height: number; docId: string; page: string };

const pageHeight = (canvas: HTMLElement, width: number) => Number(canvas.dataset.pageHeight) || width * 1.414;

/** Only the first sheet participates. */
function firstSheet(canvas: HTMLElement, shapes: OverlayShape[]) {
  const height = pageHeight(canvas, canvas.offsetWidth);
  return shapes.filter(shape => {
    const box = getShapeBounds(shape);
    return box.y < height && box.y + box.h >= 0;
  });
}

/**
 * The first page, small, in the corner of the screen. The app keeps a still picture of the screen over it,
 * takes its photograph for the library, and then it is gone again.
 */
export function NoteCover({ canvas, doc, shapes, background, board, ready }: {
  canvas: HTMLElement; doc: SigmaDocument; shapes: OverlayShape[]; background?: PageBackground; board: boolean; ready(size: CoverSize): void;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const assets = (doc.pageLayout?.overlay?.overlaySnapshot?.assets ?? {}) as Record<string, OverlayAsset>;
  useLayoutEffect(() => {
    let gone = false;
    void (async () => {
      const page = holder.current?.firstElementChild as HTMLElement | null;
      if (!page) return;
      await Promise.allSettled(Array.from(page.querySelectorAll("img"), image => image.decode()));
      await waitForNextPaint();
      if (gone) return;
      // Use the settled sheet, including paper, ink and images. Ignore ephemeral editor selection and focus.
      const copy = page.cloneNode(true) as HTMLElement;
      for (const element of copy.querySelectorAll("[contenteditable], [data-selected], [aria-selected]")) {
        for (const name of ["contenteditable", "data-selected", "aria-selected"]) element.removeAttribute(name);
      }
      const source = copy.outerHTML;
      // The custom URL scheme may not expose SubtleCrypto. The host hashes the source in that case.
      const digest = globalThis.crypto?.subtle && await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
      if (!gone) ready({ width: page.offsetWidth, height: page.offsetHeight, docId: doc.docId,
        page: digest ? Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("") : source });
    })();
    return () => { gone = true; };
  }, [ready, doc.docId]);
  return createPortal(<div ref={holder} className="notebook-cover" aria-hidden="true">
    {board ? <BoardPicture shapes={shapes} assets={assets} background={background}/>
      : <PagePicture canvas={canvas} background={background} shapes={firstSheet(canvas, shapes)} assets={assets}/>}
  </div>, document.body);
}
