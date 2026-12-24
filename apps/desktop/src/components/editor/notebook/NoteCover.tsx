import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { OverlayAsset } from "../overlay-canvas/types";
import type { OverlayShape, PageBackground, SigmaDocument } from "@/features/document";
import { getShapeBounds } from "@/features/drawing";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import { getWhiteboardBackgroundStyle } from "../page-canvas/whiteboard-background";
import { waitForNextPaint } from "../region-capture/region-capture-client";
import { firstPage } from "./page-pictures";
import { PageInside } from "./PageThumb";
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

/** The first page as the list of pages shows it. The lines of its paper are fewer and thicker, to tell the notes apart. */
function PagePicture({ canvas, doc, background, hidden }: { canvas: HTMLElement; doc: SigmaDocument; background?: PageBackground; hidden?: ReadonlySet<string> }) {
  const [{ look, paper }] = useState(() => firstPage(canvas, doc, hidden)), { width, height } = paper, scale = COVER_WIDTH / width;
  return <span className="notebook-thumb" style={{ width: COVER_WIDTH, height: height * scale, ...paperPictureStyle(background, COVER_WIDTH, { width, height }) }}>
    <PageInside look={look} page={0} count={Number(canvas.dataset.pageCount) || 1} paper={paper} scale={scale}/>
  </span>;
}

export type CoverSize = { width: number; height: number; docId: string; page: string };

/**
 * The first page, small, in the corner of the screen. The app keeps a still picture of the screen over it,
 * takes its photograph for the library, and then it is gone again.
 */
export function NoteCover({ canvas, doc, shapes, hidden, background, board, ready }: {
  canvas: HTMLElement; doc: SigmaDocument; shapes: OverlayShape[]; hidden?: ReadonlySet<string>; background?: PageBackground; board: boolean; ready(size: CoverSize): void;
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
      : <PagePicture canvas={canvas} doc={doc} background={background} hidden={hidden}/>}
  </div>, document.body);
}
