import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { OverlayPoint, OverlayShape } from "@/features/document";
import { canBoxResize, isInk } from "@/features/drawing";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import { SelectionBox } from "../overlay-canvas/selection-chrome";
import { OverlayShapeDimensionLabels } from "../overlay-canvas/shape-renderer";
import { findOverlayShapeElement } from "../page-canvas/comment-geometry";
import type { OverlayAsset } from "../overlay-canvas/types";
import { DragLines } from "./DragLines";
import { actOnFigures, chosenUnits } from "./figure-actions";
import { joinAreas, type Area } from "./figures";
import { afterReshaping, applyReshaping, canTurn, frameOf, inFrame, laidGrips, nearestGrip, turnedBox, type LaidGrip, type Reshaping } from "./grips";
import { canvasSpace } from "./ink-geometry";
import type { Snapping } from "./snap";
import { landsOn } from "./use-ink-gestures";
import { shapesArea } from "./use-selection";
import type { ScreenPoint } from "./views";

/** The angle stands this far above what is turned, past the handle it is turned by, or this far below the edge of the page on the screen. */
const ANGLE_PX = 64, EDGE_PX = 24;

const NONE: never[] = [];
const nothing = () => {};
/** The handles are only drawn here. What takes hold of them lies over them (`.notebook-grips`). */
const DRAWN_ONLY = { onResizePointerDown: nothing, onImageCropResizePointerDown: nothing, onRotatePointerDown: nothing, onPointPointerDown: nothing, onLineInsertPointerDown: nothing };

/**
 * The frame of what is chosen with its handles and its size, as the editor of the material draws them (`SelectionBox`):
 * nothing of how they look is decided here. On the screen they are as large at every zoom as there at 100 %.
 */
export function SelectionChrome({ chosen, area, scale, crop, locked, edge }: {
  chosen: readonly OverlayShape[]; area: Area; scale: number; crop?: boolean; locked?: boolean;
  /** The edge of the one solid whose line is changed by itself. */
  edge?: number;
}) {
  const units = chosenUnits(chosen, new Set(chosen.map(s => s.id))), handwriting = chosen.some(isInk), only = units.length === 1 && !handwriting ? units[0] : undefined;
  const { left: x, top: y, width: w, height: h } = turnedBox(chosen)?.area ?? area;
  return <div className="notebook-chrome" aria-hidden="true" style={{ transform: `scale(${1 / scale})` }}>
    {!crop && <OverlayShapeDimensionLabels shapes={units} scale={scale} dragTranslate={null} movingShapeIds={null}/>}
    <SelectionBox shapes={units} allShapes={chosen.slice()} bounds={{ x, y, w, h }} scale={scale} mirrored handwriting={handwriting}
      resizable={!locked && (!only || canBoxResize(only))} rotatable={!locked && canTurn(chosen)} cropShape={crop && only?.type === "image" ? only : null}
      dragTranslate={null} movingShapeIds={null} solidEdge={edge ?? null} solidHoverEdge={null} {...DRAWN_ONLY}/>
  </div>;
}

/**
 * What is chosen, with the grips to make it larger or smaller. While a grip is dragged the page shows the result;
 * the note changes once, when the grip is let go.
 */
export function SelectionFrame({ canvas, chosen, assets, area, polygon, scale, reshape, snap, tap, free, locked, edge, shown: show }: {
  canvas: HTMLElement; chosen: readonly OverlayShape[]; assets: Record<string, OverlayAsset>; area: Area;
  /** What the lasso went around, where it took nothing. */
  polygon?: readonly OverlayPoint[];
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
  /** As in `SelectionChrome`. */
  edge?: number;
  /** What the dragged frame becomes on the page, when that is not the frame itself (the part of a photo it crops). */
  shown?(frame: OverlayShape): OverlayShape;
}) {
  const [change, setChange] = useState<Reshaping>(), [held, setHeld] = useState(false);
  /** The lines which are joined to what is chosen, as they run now. */
  const [lines, setLines] = useState<readonly OverlayShape[]>(NONE);
  const drag = useRef<{ id: number; grip: LaidGrip; from: OverlayPoint; snap?: Snapping; change?: Reshaping }>(undefined);
  /** The grips lie where what is chosen was when one of them was taken hold of, also while it is pulled. */
  const { lies, frame, grips } = useMemo(() => {
    const laid = laidGrips(chosen, area, scale, { free });
    return locked ? { ...laid, grips: [] } : laid;
  }, [chosen, area, scale, free, locked]);
  /** The room handwriting takes. It becomes larger as a whole, without going through all of its points on each move. */
  const written = useMemo(() => shapesArea(chosen.filter(isInk)), [chosen]);
  const now = useMemo((): { chosen: readonly OverlayShape[]; area: Area } => {
    if (!change) return { chosen, area };
    const ids = new Set(chosen.map(s => s.id)), joined = new Map(lines.map(line => [line.id, line]));
    if ("factor" in change) {
      const { factor, origin } = change, sized = chosen.map(s => joined.get(s.id) ?? (isInk(s) ? s : applyReshaping(s, change, ids))), figures = shapesArea(sized.filter(s => !isInk(s)));
      const ink = written && { left: origin.x + (written.left - origin.x) * factor, top: origin.y + (written.top - origin.y) * factor, width: written.width * factor, height: written.height * factor };
      return { chosen: sized, area: joinAreas([figures, ink].filter(part => !!part)) ?? area };
    }
    const shapes = ("shapes" in change ? change.shapes : actOnFigures(chosen.slice(), ids, { type: "turn", by: change.turn }).shapes).map(s => joined.get(s.id) ?? s);
    return { chosen: shapes, area: shapesArea(shapes) ?? area };
  }, [chosen, area, change, written, lines]);
  const turning = change && "turn" in change ? change : undefined;
  const drawn = !change || !("shapes" in change) ? [] : show ? change.shapes.map(show) : change.shapes.filter(s => s.type !== "group" && !lines.some(line => line.id === s.id));

  // The page keeps drawing what the note holds. Until the grip is let go that is hidden, or drawn in the new size.
  useLayoutEffect(() => {
    if (!change) return;
    const elements = chosen.flatMap(s => findOverlayShapeElement(canvas, s.id) ?? []);
    for (const el of elements) {
      if ("shapes" in change) { el.style.visibility = "hidden"; continue; }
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

  const callOff = () => { drag.current = undefined; setChange(undefined); setLines(NONE); setHeld(false); };
  // Two fingers zoom the page, also when the first of them landed on a grip. The tools keep the second one to themselves,
  // but not its `touchstart`.
  useEffect(() => {
    if (!held) return;
    const joined = (e: TouchEvent) => { if (e.touches.length > 1) callOff(); };
    window.addEventListener("touchstart", joined, { capture: true, passive: true });
    return () => window.removeEventListener("touchstart", joined, true);
  }, [held]);

  const at = (e: ReactPointerEvent) => canvasSpace(canvas).point(e.clientX, e.clientY);
  const start = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || drag.current || landsOn(canvas, e.nativeEvent) !== "grip") return;
    e.preventDefault(); e.stopPropagation();
    if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
    const from = at(e);
    drag.current = { id: e.pointerId, grip: nearestGrip(grips, inFrame(from, frame, scale, lies), e.pointerType === "touch"), from, snap: snap?.() };
    setHeld(true);
  };
  const move = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    // The grip stays where it was taken hold of, and does not jump under the tip.
    const p = at(e), next = d.grip.drag({ x: d.grip.at.x + p.x - d.from.x, y: d.grip.at.y + p.y - d.from.y }, d.snap);
    d.change = next;
    setChange(next);
    setLines(d.snap?.follow(afterReshaping(chosen, next)) ?? NONE);
  };
  const end = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    callOff();
    if (e.type !== "pointerup") return;
    if (d.change) reshape(d.change); else if (e.pointerType === "touch") tap?.({ x: e.clientX, y: e.clientY });
  };

  /** Where the angle stands: above what is turned in every position, and on the page as far as it is seen. */
  const angleAt = ({ middle }: { middle: OverlayPoint }) => {
    const high = Math.hypot(frame.width, frame.height) / 2, view = canvas.closest(".editor-canvas")?.getBoundingClientRect().top ?? 0;
    return { left: middle.x, top: Math.max(middle.y - high - ANGLE_PX / scale, canvasSpace(canvas).point(0, view).y + EDGE_PX / scale), transform: `translate(-50%,-50%) scale(${1 / scale})` };
  };
  const box = frameOf(frame, scale);
  return <>
    {drawn.length > 0 && <div className="notebook-reshaped" data-under-ink={show ? "" : undefined}>
      {drawn.map(s => <OverlayShapeReadOnlyView key={s.id} shape={{ ...s, id: "reshaped-" + s.id }} assets={assets}/>)}</div>}
    <DragLines canvas={canvas} guides={change && !("turn" in change) && change.guides || NONE} lines={lines}/>
    {turning && <output className="notebook-angle" style={angleAt(turning)}>{turning.degrees}°</output>}
    {chosen.length > 0 && <SelectionChrome {...now} scale={scale} crop={free} locked={locked} edge={edge}/>}
    <div className="notebook-selection" style={lies ? { ...box, rotate: lies.angle + "rad", transformOrigin: `${lies.middle.x - box.left}px ${lies.middle.y - box.top}px` } : box}
      data-changing={change ? "" : undefined} data-locked={locked ? "" : undefined}>
      {!chosen.length && <svg className="notebook-outline">{polygon
        ? <polygon points={polygon.map(p => `${p.x - box.left},${p.y - box.top}`).join(" ")} fillRule="evenodd"/>
        : <rect width="100%" height="100%"/>}</svg>}
      {grips.length > 0 && <div className="notebook-grips" data-notebook-control="" style={{ transform: `scale(${1 / scale})` }}
        onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
        {grips.map(({ id, room }) => room && <i key={id} data-room={id} style={room}/>)}
        {grips.map(({ id, kind, cursor, handle, room }) => <span key={id} data-grip={id} data-kind={kind} data-fine={room ? undefined : ""} style={{ ...handle, cursor }}/>)}
      </div>}
    </div>
  </>;
}
