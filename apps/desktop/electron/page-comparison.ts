import { analyzePageGeometry, countLineCrossings, findExpectedFrame, type PageGeometry } from "@/lib/pdf-import/page-geometry";
import type { RenderedPageProbe } from "@/lib/pdf-import/page-geometry-diff";
import { inkOf } from "./page-ink";

const GAP_PX = 24;
/** 1 枚に並べた絵の長辺。AI へ渡す画像の上限に合わせる。 */
const MAX_SIDE_PX = 2000;

export interface PageComparison { png: Buffer; arrangement: "stacked" | "sideBySide" }

/**
 * 元のページと、いまの紙面を 1 枚に並べる。横長のページは上下 (上が元)、縦長は左右 (左が元)。
 * 別々に見せると、違いを記憶で比べることになり、枠や段の違いを見落とす。
 */
export async function composePageComparison(source: Uint8Array, current: Uint8Array): Promise<PageComparison> {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const [a, b] = await Promise.all([loadImage(Buffer.from(source)), loadImage(Buffer.from(current))]);
  const stacked = a.width > a.height;
  // 並べる向きと交わる辺をそろえる。用紙の大きさが違っても、紙面の割合で見比べられる。
  const shared = stacked ? Math.max(a.width, b.width) : Math.max(a.height, b.height);
  const fit = (image: { width: number; height: number }) => {
    const scale = shared / (stacked ? image.width : image.height);
    return { w: image.width * scale, h: image.height * scale };
  };
  const [first, second] = [fit(a), fit(b)];
  const width = stacked ? shared : first.w + GAP_PX + second.w;
  const height = stacked ? first.h + GAP_PX + second.h : shared;
  const scale = Math.min(1, MAX_SIDE_PX / Math.max(width, height));
  const canvas = createCanvas(Math.round(width * scale), Math.round(height * scale));
  try {
    const context = canvas.getContext("2d");
    context.fillStyle = "#808080";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.scale(scale, scale);
    context.imageSmoothingQuality = "high";
    context.drawImage(a, 0, 0, first.w, first.h);
    context.drawImage(b, stacked ? 0 : first.w + GAP_PX, stacked ? first.h + GAP_PX : 0, second.w, second.h);
    return { png: canvas.toBuffer("image/png"), arrangement: stacked ? "stacked" : "sideBySide" };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** 描いた紙面の寸法を、元の PDF と同じ手順で測る。 */
export async function measureRenderedPage(png: Uint8Array, paper: { widthMm: number; heightMm: number }): Promise<{ geometry: PageGeometry; probe: RenderedPageProbe } | null> {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const image = await loadImage(Buffer.from(png));
  const canvas = createCanvas(image.width, image.height);
  try {
    const context = canvas.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0);
    // 紙の端の線 (画面の撮影で写り込む) を、紙面の線と数えない。
    const ink = inkOf(canvas, 2);
    const page = { ink, width: canvas.width, height: canvas.height, widthPt: paper.widthMm / 25.4 * 72, heightPt: paper.heightMm / 25.4 * 72 };
    const geometry = analyzePageGeometry(page);
    return geometry ? { geometry, probe: { findFrame: (frame) => findExpectedFrame(page, frame), isCrossed: (frame) => countLineCrossings(page, frame) > 0 } } : null;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
