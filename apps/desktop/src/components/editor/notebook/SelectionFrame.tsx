import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { OverlayPoint, OverlayShape } from "@/features/document";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import { findOverlayShapeElement } from "../page-canvas/comment-geometry";
import type { OverlayAsset } from "../overlay-canvas/types";
import { figureArea, type Area } from "./figures";
import { gripsOf, type Grip, type Reshaping } from "./grips";
import { canvasSpace } from "./ink-geometry";

const ROOM_PX = 4;
/** A flat line has to be wide enough to be taken hold of. */
const HOLD_PX = 28;

/**
 * What is chosen, with the grips to make it larger or smaller. While a grip is dragged the page shows the result;
 * the note changes once, when the grip is let go.
 */
export function SelectionFrame({ canvas, chosen, assets, area, polygon, scale, reshape }: {
  canvas: HTMLElement; chosen: readonly OverlayShape[]; assets: Record<string, OverlayAsset>; area: Area; polygon?: readonly OverlayPoint[];
  scale: number;
  reshape(change: Reshaping): void;
}) {
  const [change, setChange] = useState<Reshaping>();
  const drag = useRef<{ id: number; grip: Grip; from: OverlayPoint; change?: Reshaping }>(undefined);
  const drawn = change && "shape" in change ? change.shape : undefined;
  const shown: Area = !change ? area : "shape" in change ? figureArea(change.shape) : {
    left: change.origin.x + (area.left - change.origin.x) * change.factor, top: change.origin.y + (area.top - change.origin.y) * change.factor,
    width: area.width * change.factor, height: area.height * change.factor };
  const grips = useMemo(() => gripsOf(drawn ? [drawn] : chosen, shown, scale),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shown` follows from these.
    [chosen, change, area, scale]);

  // The page keeps drawing what the note holds. Until the grip is let go that is hidden, or drawn in the new size.
  useLayoutEffect(() => {
    if (!change) return;
    const elements = chosen.flatMap(s => findOverlayShapeElement(canvas, s.id) ?? []);
    for (const el of elements) {
      if ("shape" in change) { el.style.visibility = "hidden"; continue; }
      const k = change.factor - 1, x = el.offsetLeft + el.offsetWidth / 2, y = el.offsetTop + el.offsetHeight / 2;
      el.style.translate = `${(x - change.origin.x) * k}px ${(y - change.origin.y) * k}px`;
      el.style.scale = String(change.factor);
    }
    return () => { for (const el of elements) for (const name of ["visibility", "translate", "scale"]) el.style.removeProperty(name); };
  }, [canvas, change, chosen]);

  const at = (e: ReactPointerEvent) => canvasSpace(canvas).point(e.clientX, e.clientY);
  const start = (grip: Grip) => (e: ReactPointerEvent<HTMLSpanElement>) => {
    if (e.button !== 0 || drag.current) return;
    e.preventDefault(); e.stopPropagation();
    if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, grip, from: at(e) };
  };
  const move = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    // The grip stays where it was taken hold of, and does not jump under the tip.
    const p = at(e), next = d.grip.drag({ x: d.grip.at.x + p.x - d.from.x, y: d.grip.at.y + p.y - d.from.y });
    d.change = next;
    setChange(next);
  };
  const end = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    drag.current = undefined;
    setChange(undefined);
    if (e.type === "pointerup" && d.change) reshape(d.change);
  };

  const wide = Math.max(shown.width, HOLD_PX / scale), high = Math.max(shown.height, HOLD_PX / scale);
  const box = { left: shown.left - (wide - shown.width) / 2 - ROOM_PX, top: shown.top - (high - shown.height) / 2 - ROOM_PX, width: wide + 2 * ROOM_PX, height: high + 2 * ROOM_PX };
  return <>
    {drawn && <div className="notebook-reshaped"><OverlayShapeReadOnlyView shape={{ ...drawn, id: "reshaped" }} assets={assets}/></div>}
    <div className="notebook-selection" style={box} data-changing={change ? "" : undefined}>
      <svg className="notebook-outline">{polygon && !change
        ? <polygon points={polygon.map(p => `${p.x - box.left},${p.y - box.top}`).join(" ")} fillRule="evenodd"/>
        : <rect width="100%" height="100%"/>}</svg>
      {grips.map(grip => <span key={grip.id} className="notebook-grip-point" data-notebook-control="" data-grip={grip.id} data-kind={grip.kind}
        style={{ left: grip.at.x - box.left, top: grip.at.y - box.top, cursor: grip.cursor, transform: `translate(-50%,-50%) scale(${1 / scale})` }}
        onPointerDown={start(grip)} onPointerMove={move} onPointerUp={end} onPointerCancel={end}/>)}
    </div>
  </>;
}
