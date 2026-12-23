import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import type { OverlayPoint, OverlayShape } from "@/features/document";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import { findOverlayShapeElement } from "../page-canvas/comment-geometry";
import type { OverlayAsset } from "../overlay-canvas/types";
import { figureArea, type Area } from "./figures";
import { FINGER_PX, gripsOf, layGrips, type Grip, type LaidGrip, type Reshaping } from "./grips";
import { canvasSpace } from "./ink-geometry";
import type { ScreenPoint } from "./views";

const ROOM_PX = 4;

/**
 * What is chosen, with the grips to make it larger or smaller. While a grip is dragged the page shows the result;
 * the note changes once, when the grip is let go.
 */
export function SelectionFrame({ canvas, chosen, assets, area, polygon, scale, reshape, tap, free, locked, edges, shown: show }: {
  canvas: HTMLElement; chosen: readonly OverlayShape[]; assets: Record<string, OverlayAsset>; area: Area; polygon?: readonly OverlayPoint[];
  scale: number;
  reshape(change: Reshaping): void;
  /** A finger went down on a grip and up again without pulling it. What it tapped may lie beside the figure. */
  tap?(at: ScreenPoint): void;
  /** Each edge moves by itself, also of a picture: the frame of a photo being cropped. */
  free?: boolean;
  /** It is only shown what is chosen. Nothing takes hold of it. */
  locked?: boolean;
  /** The frame lies on the edges of a photo, which is not covered: the photo is seen as it is. */
  edges?: boolean;
  /** What the dragged frame becomes on the page, when that is not the frame itself (the part of a photo it crops). */
  shown?(frame: OverlayShape): OverlayShape;
}) {
  const [change, setChange] = useState<Reshaping>();
  const drag = useRef<{ id: number; grip: Grip; from: OverlayPoint; change?: Reshaping }>(undefined);
  /** The grips there were when the drag began. */
  const [kept, setKept] = useState<readonly string[]>();
  const drawn = change && "shape" in change ? (show ? show(change.shape) : change.shape) : undefined;
  const shown: Area = !change ? area : "shape" in change ? figureArea(change.shape) : {
    left: change.origin.x + (area.left - change.origin.x) * change.factor, top: change.origin.y + (area.top - change.origin.y) * change.factor,
    width: area.width * change.factor, height: area.height * change.factor };
  const grips = useMemo((): LaidGrip[] => locked ? []
    : layGrips(gripsOf(change && "shape" in change ? [change.shape] : chosen, shown, scale, { free, kept }), shown, scale, { fixed: free, all: !!kept }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shown` follows from these.
    [chosen, change, area, scale, free, kept, locked]);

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

  const callOff = () => { drag.current = undefined; setChange(undefined); setKept(undefined); };
  // Two fingers zoom the page, also when the first of them landed on a grip. The tools keep the second one to themselves,
  // but not its `touchstart`.
  useEffect(() => {
    if (!kept) return;
    const joined = (e: TouchEvent) => { if (e.touches.length > 1) callOff(); };
    window.addEventListener("touchstart", joined, { capture: true, passive: true });
    return () => window.removeEventListener("touchstart", joined, true);
  }, [kept]);

  const at = (e: ReactPointerEvent) => canvasSpace(canvas).point(e.clientX, e.clientY);
  const start = (grip: Grip) => (e: ReactPointerEvent<HTMLSpanElement>) => {
    if (e.button !== 0 || drag.current) return;
    e.preventDefault(); e.stopPropagation();
    if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, grip, from: at(e) };
    setKept(grips.map(({ id }) => id));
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
    callOff();
    if (e.type !== "pointerup") return;
    if (d.change) reshape(d.change); else if (e.pointerType === "touch") tap?.({ x: e.clientX, y: e.clientY });
  };

  // A flat line and a small figure have to be wide enough to be taken hold of.
  const wide = Math.max(shown.width, FINGER_PX / scale), high = Math.max(shown.height, FINGER_PX / scale);
  const room = edges ? 0 : ROOM_PX;
  const box = { left: shown.left - (wide - shown.width) / 2 - room, top: shown.top - (high - shown.height) / 2 - room, width: wide + 2 * room, height: high + 2 * room };
  return <>
    {drawn && <div className="notebook-reshaped" data-under-ink={show ? "" : undefined}><OverlayShapeReadOnlyView shape={{ ...drawn, id: "reshaped" }} assets={assets}/></div>}
    <div className="notebook-selection" style={box} data-changing={change ? "" : undefined} data-locked={locked ? "" : undefined} data-edges={edges ? "" : undefined}>
      <svg className="notebook-outline">{polygon && !change
        ? <polygon points={polygon.map(p => `${p.x - box.left},${p.y - box.top}`).join(" ")} fillRule="evenodd"/>
        : <rect width="100%" height="100%"/>}</svg>
      {grips.map(grip => <span key={grip.id} className="notebook-grip-point" data-notebook-control="" data-grip={grip.id} data-kind={grip.kind}
        style={{ left: grip.dot.x - box.left, top: grip.dot.y - box.top, cursor: grip.cursor, transform: `translate(-50%,-50%) scale(${1 / scale})`,
          "--room-x": grip.room.x + "px", "--room-y": grip.room.y + "px" } as CSSProperties}
        onPointerDown={start(grip)} onPointerMove={move} onPointerUp={end} onPointerCancel={end}/>)}
    </div>
  </>;
}
