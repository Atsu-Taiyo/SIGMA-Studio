import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { OverlayPoint } from "@/features/document";
import { canvasSpace } from "./ink-geometry";
import { GONE_MS } from "./use-hover-mark";
import { landsOn } from "./use-ink-gestures";

/**
 * The edge of the chosen solid which a tap would take where the pencil or a mouse hovers over it, as in the editor of
 * the material. A finger does not hover. `edgeUnder` is left out while no tap takes an edge.
 */
export function useHoverEdge(canvas: HTMLElement, edgeUnder?: (point: OverlayPoint, pointerType: string) => number | undefined): number | undefined {
  const [edge, setEdge] = useState<number>(), latest = useRef(edgeUnder), looks = !!edgeUnder;
  useLayoutEffect(() => { latest.current = edgeUnder; });
  useEffect(() => {
    if (!looks) return;
    let frame = 0, timer = 0;
    const off = () => { cancelAnimationFrame(frame); window.clearTimeout(timer); setEdge(undefined); };
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      if (e.buttons || landsOn(canvas, e) !== "frame") { off(); return; }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setEdge(latest.current?.(canvasSpace(canvas).point(e.clientX, e.clientY), e.pointerType)));
      window.clearTimeout(timer);
      if (e.pointerType === "pen") timer = window.setTimeout(off, GONE_MS);
    };
    window.addEventListener("pointermove", move, { capture: true, passive: true });
    window.addEventListener("pointerdown", off, true);
    return () => {
      off();
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerdown", off, true);
    };
  }, [canvas, looks]);
  return edge;
}
