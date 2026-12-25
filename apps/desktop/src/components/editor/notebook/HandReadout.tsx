import type { OverlayPoint } from "@/features/document";
import { OverlayDragReadout } from "../overlay-canvas/insertion-preview";
import { freeRoom } from "./bottom-room";
import { canvasSpace } from "./ink-geometry";

/** It stands this far above the hand, past the handle which turns a figure, and keeps this far from the edges of what is seen of the page, on the screen. */
const ABOVE_PX = 64, EDGE_PX = { x: 48, y: 24 };

/**
 * The number of what is pulled, as the editor of the material writes it beside the pointer. Here it stands above the
 * place: a hand hides what lies under it and beside it.
 */
export function HandReadout({ canvas, scale, text, at }: { canvas: HTMLElement; scale: number; text: string; at: OverlayPoint }) {
  const room = canvas.closest(".editor-canvas")?.getBoundingClientRect() ?? canvas.getBoundingClientRect(), free = freeRoom(), space = canvasSpace(canvas);
  const from = space.point(Math.max(room.left, free.left) + EDGE_PX.x, Math.max(room.top, free.top) + EDGE_PX.y), to = space.point(Math.min(room.right, free.right) - EDGE_PX.x, 0);
  return <OverlayDragReadout text={text} scale={scale} position={{ x: Math.min(Math.max(at.x, from.x), to.x), y: Math.max(at.y - ABOVE_PX / scale, from.y) }}/>;
}
