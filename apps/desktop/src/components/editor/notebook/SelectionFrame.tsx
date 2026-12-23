import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { RotateCw } from "lucide-react";
import type { OverlayPoint, OverlayShape } from "@/features/document";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import { findOverlayShapeElement } from "../page-canvas/comment-geometry";
import type { OverlayAsset } from "../overlay-canvas/types";
import { figureArea, type Area } from "./figures";
import { gripsOf, turnGrip, type Grip, type Reshaping, type TurnGrip } from "./grips";
import { canvasSpace } from "./ink-geometry";

const ROOM_PX = 4;
/** A flat line has to be wide enough to be taken hold of. */
const HOLD_PX = 28;
/** The angle stands this far above what is turned, or this far below the edge of the page on the screen. */
const ANGLE_PX = 28, EDGE_PX = 24;

/**
 * What is chosen, with the grips to make it larger or smaller. While a grip is dragged the page shows the result;
 * the note changes once, when the grip is let go.
 */
export function SelectionFrame({ canvas, chosen, assets, area, polygon, scale, reshape, free, locked, edges, all, shown: show }: {
  canvas: HTMLElement; chosen: readonly OverlayShape[]; assets: Record<string, OverlayAsset>; area: Area; polygon?: readonly OverlayPoint[];
  scale: number;
  reshape(change: Reshaping): void;
  /** Each edge moves by itself, also of a picture: the frame of a photo being cropped. */
  free?: boolean;
  /** It is only shown what is chosen. Nothing takes hold of it. */
  locked?: boolean;
  /** The frame lies on the edges of a photo, which is not covered: the photo is seen as it is. */
  edges?: boolean;
  /** All that is moved by hand in the editor of the material: more points of some figures, and a grip which turns. */
  all?: boolean;
  /** What the dragged frame becomes on the page, when that is not the frame itself (the part of a photo it crops). */
  shown?(frame: OverlayShape): OverlayShape;
}) {
  const [change, setChange] = useState<Reshaping>();
  const drag = useRef<{ id: number; grip: Grip | TurnGrip; from: OverlayPoint; change?: Reshaping }>(undefined);
  const drawn = change && "shape" in change ? (show ? show(change.shape) : change.shape) : undefined;
  const turning = change && "turn" in change ? change : undefined;
  const shown: Area = !change || "turn" in change ? area : "shape" in change ? figureArea(change.shape) : {
    left: change.origin.x + (area.left - change.origin.x) * change.factor, top: change.origin.y + (area.top - change.origin.y) * change.factor,
    width: area.width * change.factor, height: area.height * change.factor };
  const grips = useMemo(() => locked ? [] : gripsOf(change && "shape" in change ? [change.shape] : chosen, shown, scale, { free, all }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shown` follows from these.
    [chosen, change, area, scale, free, locked, all]);
  const turner = all && !locked && !free ? turnGrip(chosen, shown, scale) : undefined;

  // The page keeps drawing what the note holds. Until the grip is let go that is hidden, or drawn in the new size.
  useLayoutEffect(() => {
    if (!change) return;
    const elements = chosen.flatMap(s => findOverlayShapeElement(canvas, s.id) ?? []);
    for (const el of elements) {
      if ("shape" in change) { el.style.visibility = "hidden"; continue; }
      if ("turn" in change) {
        const { turn, middle } = change, [ox, oy] = getComputedStyle(el).transformOrigin.split(" ").map(parseFloat);
        const dx = el.offsetLeft + ox - middle.x, dy = el.offsetTop + oy - middle.y, cos = Math.cos(turn), sin = Math.sin(turn);
        el.style.translate = `${dx * cos - dy * sin - dx}px ${dx * sin + dy * cos - dy}px`;
        el.style.rotate = turn + "rad";
        continue;
      }
      const k = change.factor - 1, x = el.offsetLeft + el.offsetWidth / 2, y = el.offsetTop + el.offsetHeight / 2;
      el.style.translate = `${(x - change.origin.x) * k}px ${(y - change.origin.y) * k}px`;
      el.style.scale = String(change.factor);
    }
    return () => { for (const el of elements) for (const name of ["visibility", "translate", "scale", "rotate"]) el.style.removeProperty(name); };
  }, [canvas, change, chosen]);

  const at = (e: ReactPointerEvent) => canvasSpace(canvas).point(e.clientX, e.clientY);
  const start = (grip: Grip | TurnGrip) => (e: ReactPointerEvent<HTMLSpanElement>) => {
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
  const room = edges ? 0 : ROOM_PX;
  /** Where the angle stands: above what is turned in every position, and on the page as far as it is seen. */
  const angleAt = () => {
    const { middle } = turning!, high = Math.hypot(shown.width, shown.height) / 2, view = canvas.closest(".editor-canvas")?.getBoundingClientRect().top ?? 0;
    return { left: middle.x, top: Math.max(middle.y - high - ANGLE_PX / scale, canvasSpace(canvas).point(0, view).y + EDGE_PX / scale), transform: `translate(-50%,-50%) scale(${1 / scale})` };
  };
  const box = { left: shown.left - (wide - shown.width) / 2 - room, top: shown.top - (high - shown.height) / 2 - room, width: wide + 2 * room, height: high + 2 * room };
  return <>
    {drawn && <div className="notebook-reshaped" data-under-ink={show ? "" : undefined}><OverlayShapeReadOnlyView shape={{ ...drawn, id: "reshaped" }} assets={assets}/></div>}
    {turning && <output className="notebook-angle" style={angleAt()}>{turning.degrees}°</output>}
    <div className="notebook-selection" style={turning ? { ...box, rotate: turning.turn + "rad", transformOrigin: `${turning.middle.x - box.left}px ${turning.middle.y - box.top}px` } : box} data-changing={change ? "" : undefined} data-locked={locked ? "" : undefined} data-edges={edges ? "" : undefined}>
      <svg className="notebook-outline">{polygon && !change
        ? <polygon points={polygon.map(p => `${p.x - box.left},${p.y - box.top}`).join(" ")} fillRule="evenodd"/>
        : <rect width="100%" height="100%"/>}</svg>
      {[...grips, ...(turner ? [turner] : [])].map(grip => <span key={grip.id} className="notebook-grip-point" data-notebook-control="" data-grip={grip.id} data-kind={grip.kind}
        style={{ left: grip.at.x - box.left, top: grip.at.y - box.top, cursor: grip.cursor, transform: `translate(-50%,-50%) scale(${1 / scale})` }}
        onPointerDown={start(grip)} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>{grip.kind === "turn" && <RotateCw size={16} aria-hidden="true"/>}</span>)}
    </div>
  </>;
}
