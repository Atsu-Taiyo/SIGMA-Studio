import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { RotateCw } from "lucide-react";
import type { OverlayPoint, OverlayShape } from "@/features/document";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import { findOverlayShapeElement } from "../page-canvas/comment-geometry";
import type { OverlayAsset } from "../overlay-canvas/types";
import { DragLines } from "./DragLines";
import { figureArea, type Area } from "./figures";
import { afterReshaping, FRAME_ROOM, frameOf, laidGrips, nearestGrip, turnedPoint, type LaidGrip, type Reshaping } from "./grips";
import { canvasSpace } from "./ink-geometry";
import type { Snapping } from "./snap";
import type { ScreenPoint } from "./views";

/** The angle stands this far above what is turned, or this far below the edge of the page on the screen. */
const ANGLE_PX = 28, EDGE_PX = 24;
const NONE: never[] = [];

/**
 * What is chosen, with the grips to make it larger or smaller. While a grip is dragged the page shows the result;
 * the note changes once, when the grip is let go.
 */
export function SelectionFrame({ canvas, chosen, assets, area, polygon, scale, reshape, snap, tap, free, locked, edges, all, shown: show }: {
  canvas: HTMLElement; chosen: readonly OverlayShape[]; assets: Record<string, OverlayAsset>; area: Area; polygon?: readonly OverlayPoint[];
  scale: number;
  reshape(change: Reshaping): void;
  /** Asked when a grip is taken hold of: the other figures, which it comes to lie on. */
  snap?(): Snapping | undefined;
  /** A finger went down on a grip and up again without pulling it. What it tapped may lie beside the figure. */
  tap?(at: ScreenPoint): void;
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
  /** The lines which are joined to what is chosen, as they run now. */
  const [lines, setLines] = useState<readonly OverlayShape[]>(NONE);
  const drag = useRef<{ id: number; grip: LaidGrip; from: OverlayPoint; snap?: Snapping; change?: Reshaping }>(undefined);
  /** The grips there were when the drag began. */
  const [kept, setKept] = useState<readonly string[]>();
  const drawn = change && "shape" in change ? (show ? show(change.shape) : change.shape) : undefined;
  const turning = change && "turn" in change ? change : undefined;
  const shown: Area = !change || "turn" in change ? area : "shape" in change ? figureArea(change.shape) : {
    left: change.origin.x + (area.left - change.origin.x) * change.factor, top: change.origin.y + (area.top - change.origin.y) * change.factor,
    width: area.width * change.factor, height: area.height * change.factor };
  const now = change && "shape" in change ? [change.shape] : chosen;
  const { lies, frame, grips } = useMemo(() => {
    const laid = laidGrips(now, shown, scale, { free, all, kept });
    return locked ? { ...laid, grips: [] } : laid;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `now` and `shown` follow from these.
  }, [chosen, change, area, scale, free, kept, locked, all]);
  /** Where a point of the page lies in the frame, which is turned as a whole. */
  const inside = (p: OverlayPoint) => lies ? turnedPoint(p, lies.middle, -lies.angle) : p;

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

  const callOff = () => { drag.current = undefined; setChange(undefined); setLines(NONE); setKept(undefined); };
  // Two fingers zoom the page, also when the first of them landed on a grip. The tools keep the second one to themselves,
  // but not its `touchstart`.
  useEffect(() => {
    if (!kept) return;
    const joined = (e: TouchEvent) => { if (e.touches.length > 1) callOff(); };
    window.addEventListener("touchstart", joined, { capture: true, passive: true });
    return () => window.removeEventListener("touchstart", joined, true);
  }, [kept]);

  const at = (e: ReactPointerEvent) => canvasSpace(canvas).point(e.clientX, e.clientY);
  const start = (e: ReactPointerEvent<HTMLSpanElement>) => {
    if (e.button !== 0 || drag.current) return;
    e.preventDefault(); e.stopPropagation();
    if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
    const from = at(e);
    drag.current = { id: e.pointerId, grip: nearestGrip(grips, inside(from), scale), from, snap: snap?.() };
    setKept(grips.map(({ id }) => id));
  };
  const move = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    // The grip stays where it was taken hold of, and does not jump under the tip.
    const p = at(e), next = d.grip.drag({ x: d.grip.at.x + p.x - d.from.x, y: d.grip.at.y + p.y - d.from.y }, d.snap);
    d.change = next;
    setChange(next);
    setLines(d.snap?.follow(afterReshaping(chosen, next)).filter(line => !("shape" in next && next.shape.id === line.id)) ?? NONE);
  };
  const end = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    callOff();
    if (e.type !== "pointerup") return;
    if (d.change) reshape(d.change); else if (e.pointerType === "touch") tap?.({ x: e.clientX, y: e.clientY });
  };

  // The frame lies as the figure does. A lasso is drawn as it went, wherever the frame around it lies.
  const middle = lies?.middle ?? turning?.middle, angle = (lies?.angle ?? 0) + (turning?.turn ?? 0);
  /** Where the angle stands: above what is turned in every position, and on the page as far as it is seen. */
  const angleAt = () => {
    const { middle } = turning!, high = Math.hypot(shown.width, shown.height) / 2, view = canvas.closest(".editor-canvas")?.getBoundingClientRect().top ?? 0;
    return { left: middle.x, top: Math.max(middle.y - high - ANGLE_PX / scale, canvasSpace(canvas).point(0, view).y + EDGE_PX / scale), transform: `translate(-50%,-50%) scale(${1 / scale})` };
  };
  const box = frameOf(frame, scale, edges ? 0 : FRAME_ROOM);
  return <>
    {drawn && <div className="notebook-reshaped" data-under-ink={show ? "" : undefined}><OverlayShapeReadOnlyView shape={{ ...drawn, id: "reshaped" }} assets={assets}/></div>}
    <DragLines canvas={canvas} guides={change && !("turn" in change) && change.guides || NONE} lines={lines}/>
    {turning && <output className="notebook-angle" style={angleAt()}>{turning.degrees}°</output>}
    <div className="notebook-selection" style={middle ? { ...box, rotate: angle + "rad", transformOrigin: `${middle.x - box.left}px ${middle.y - box.top}px` } : box} data-changing={change ? "" : undefined} data-locked={locked ? "" : undefined} data-edges={edges ? "" : undefined}>
      <svg className="notebook-outline">{polygon && !change
        ? <polygon points={polygon.map(inside).map(p => `${p.x - box.left},${p.y - box.top}`).join(" ")} fillRule="evenodd"/>
        : <rect width="100%" height="100%"/>}</svg>
      {grips.map(grip => <span key={grip.id} className="notebook-grip-point" data-notebook-control="" data-grip={grip.id} data-kind={grip.kind}
        style={{ left: grip.dot.x - box.left, top: grip.dot.y - box.top, cursor: grip.cursor, transform: `translate(-50%,-50%) scale(${1 / scale})`,
          "--room-x": grip.room.x + "px", "--room-y": grip.room.y + "px" } as CSSProperties}
        onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>{grip.kind === "turn" && <RotateCw size={16} aria-hidden="true"/>}</span>)}
    </div>
  </>;
}
