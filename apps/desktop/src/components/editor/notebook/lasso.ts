import type { OverlayPoint } from "@/features/document";
import { containsPoint, hitsInk, inkPoint, type InkStroke } from "@/features/drawing";
import { intersectSegments } from "@/lib/graph-fill";
import type { CapturedImage } from "../region-capture/region-capture-client";

/** Sparse lines can cross the lasso even when neither endpoint lies in it. */
export function lassoHits(polygon: OverlayPoint[], stroke: InkStroke) {
  if (polygon.some(p => hitsInk(stroke,p,2))) return true;
  let prev: OverlayPoint | undefined;
  for (const sample of stroke.props.points) {
    const p = inkPoint(stroke,sample);
    if (containsPoint(polygon,p)) return true;
    if (prev) {
      for (let i=0, j=polygon.length-1; i<polygon.length; j=i++) {
        if (intersectSegments({ a:prev, b:p, kind:"curve" }, { a:polygon[j], b:polygon[i], kind:"frame" })) return true;
      }
    }
    prev=p;
  }
  return false;
}

/** Exclude the corners of a freehand selection before creating any AI attachment. */
export async function clipSelection(capture: CapturedImage,
  rect: {x:number; y:number; width:number; height:number}, polygon: OverlayPoint[]) {
  if (polygon.length < 3 || rect.x<0 || rect.y<0 ||
      rect.x+rect.width>window.innerWidth || rect.y+rect.height>window.innerHeight) return null;
  const bitmap=await createImageBitmap(capture.blob);
  try {
    const canvas=document.createElement("canvas");
    canvas.width=bitmap.width;
    canvas.height=bitmap.height;
    const ctx=canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle="white";
    ctx.fillRect(0,0,bitmap.width,bitmap.height);
    ctx.beginPath();
    for (const p of polygon) ctx.lineTo((p.x-rect.x)*bitmap.width/rect.width,(p.y-rect.y)*bitmap.height/rect.height);
    ctx.closePath();
    ctx.clip("evenodd");
    ctx.drawImage(bitmap,0,0);
    const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,"image/png"));
    return blob ? { ...capture,blob } : null;
  } finally { bitmap.close(); }
}

/**
 * The part the lasso went around, made a picture to keep or send. Paper is laid out at 96 px to the inch; the picture
 * has 300 dots to the inch whatever the zoom, so that print in it reads as on paper. A whole A4 page is 2480 × 3508;
 * the long side is kept under PICTURE_MAX_PX, so a region over two pages is made smaller rather than huge.
 */
export const PICTURE_DPI = 300, PICTURE_MAX_PX = 3600;
export function pictureWidth({ width, height }: { width: number; height: number }) {
  const factor = Math.min(PICTURE_DPI / 96, PICTURE_MAX_PX / Math.max(width, height, 1));
  return Math.max(1, Math.round(width * factor));
}

/** The pages under a part of the note, counted from 1: "3", or "3-4" over two. */
export function pagesUnder({ top, height }: { top: number; height: number }, stride: number) {
  if (!(stride > 0)) return "1";
  const first = Math.max(0, Math.floor(top / stride)), last = Math.max(first, Math.ceil((top + height) / stride) - 1);
  return first === last ? `${first + 1}` : `${first + 1}-${last + 1}`;
}
