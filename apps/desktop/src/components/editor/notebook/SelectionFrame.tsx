import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { OverlayPoint, OverlayShape } from "@/features/document";
import { canBoxResize, FingerPull, isInk, strokeBounds, turnedStrokeBounds } from "@/features/drawing";
import { useT } from "@/lib/i18n/react";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import { adjustmentReadoutText } from "../overlay-canvas/insertion-preview";
import { SelectionBox } from "../overlay-canvas/selection-chrome";
import { OverlayShapeDimensionLabels } from "../overlay-canvas/shape-renderer";
import { findOverlayShapeElement } from "../page-canvas/comment-geometry";
import type { OverlayAsset } from "../overlay-canvas/types";
import { DragLines } from "./DragLines";
import { normalizeOverlayGroups } from "../overlay-canvas/grouping";
import { actOnFigures, chosenUnits } from "./figure-actions";
import { joinAreas, shapesArea, type Area } from "./figures";
import { afterReshaping, applyReshaping, canTurn, frameOf, inFrame, laidGrips, nearestGrip, turnedBox, type LaidGrip, type Pull, type Reshaping } from "./grips";
import { HandReadout } from "./HandReadout";
import { canvasSpace } from "./ink-geometry";
import { holdsHandle, isShiftFinger, SecondFinger } from "./second-finger";
import type { Snapping } from "./snap";
import { useHoverEdge } from "./use-hover-edge";
import { landsOn } from "./use-ink-gestures";
import type { ScreenPoint } from "./views";

const NONE: never[] = [];
const nothing = () => {};
/** The handles are only drawn here. What takes hold of them lies over them (`.notebook-grips`). */
const DRAWN_ONLY = { onResizePointerDown: nothing, onImageCropResizePointerDown: nothing, onRotatePointerDown: nothing, onPointPointerDown: nothing, onLineInsertPointerDown: nothing };

/**
 * The frame of what is chosen with its handles and its size, as the editor of the material draws them (`SelectionBox`):
 * nothing of how they look is decided here. On the screen they are as large at every zoom as there at 100 %.
 */
export function SelectionChrome({ chosen, area, scale, crop, locked, edge, hoverEdge }: {
  chosen: readonly OverlayShape[]; area: Area; scale: number; crop?: boolean; locked?: boolean;
  /** The edge of the one solid whose line is changed by itself, and the one which a tap would take. */
  edge?: number; hoverEdge?: number;
}) {
  const units = chosenUnits(chosen, new Set(chosen.map(s => s.id))), handwriting = chosen.some(isInk), only = units.length === 1 && !handwriting ? units[0] : undefined;
  const { left: x, top: y, width: w, height: h } = turnedBox(chosen)?.area ?? area;
  return <div className="notebook-chrome" aria-hidden="true" style={{ transform: `scale(${1 / scale})` }}>
    {!crop && <OverlayShapeDimensionLabels shapes={units} scale={scale} dragTranslate={null} movingShapeIds={null}/>}
    <SelectionBox shapes={units} allShapes={chosen.slice()} bounds={{ x, y, w, h }} scale={scale} handwriting={handwriting}
      resizable={!locked && (!only || canBoxResize(only))} rotatable={!locked && canTurn(chosen)} cropShape={crop && only?.type === "image" ? only : null}
      dragTranslate={null} movingShapeIds={null} solidEdge={edge ?? null} solidHoverEdge={hoverEdge ?? null} {...DRAWN_ONLY}/>
  </div>;
}

/**
 * What is chosen, with the grips to make it larger or smaller. While a grip is dragged the page shows the result;
 * the note changes once, when the grip is let go.
 */
export function SelectionFrame({ canvas, chosen, assets, area, polygon, scale, reshape, snap, tap, free, locked, edge, edgeUnder, shown: show }: {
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
  /** As in `SelectionChrome`, and the edge which a tap at a place would take. */
  edge?: number; edgeUnder?(point: OverlayPoint, pointerType: string): number | undefined;
  /** What the dragged frame becomes on the page, when that is not the frame itself (the part of a photo it crops). */
  shown?(frame: OverlayShape): OverlayShape;
}) {
  const t = useT("shape"), [pulled, setPulled] = useState<{ change: Reshaping; grip: LaidGrip; to: OverlayPoint }>(), change = pulled?.change, [held, setHeld] = useState(false);
  const hoverEdge = useHoverEdge(canvas, held ? undefined : edgeUnder);
  /** The lines which are joined to what is chosen, as they run now. */
  const [lines, setLines] = useState<readonly OverlayShape[]>(NONE);
  /** `finger`: how far a finger pulls, and what another one beside it is. */
  const drag = useRef<{ id: number; grip: LaidGrip; pull: Pull; change?: Reshaping; finger?: FingerPull; second?: SecondFinger }>(undefined);
  /** The grips lie where what is chosen was when one of them was taken hold of, also while it is pulled. */
  const { lies, frame, grips } = useMemo(() => {
    const laid = laidGrips(chosen, area, scale, { free });
    return locked ? { ...laid, grips: [] } : laid;
  }, [chosen, area, scale, free, locked]);
  const turning = change && "turn" in change ? change : undefined, turns = !!turning;
  /** The room handwriting takes. It is turned and becomes larger as a whole, without going through all of its strokes on each move. */
  const written = useMemo(() => {
    const strokes = chosen.filter(isInk);
    if (!strokes.length) return;
    const { left, top, width, height } = strokeBounds(strokes), turned = turns ? turnedStrokeBounds(strokes) : undefined;
    return { strokes, after: (change: Exclude<Reshaping, { shapes: unknown }>): Area => "turn" in change ? turned!(change.middle, change.turn)
      : { left: change.origin.x + (left - change.origin.x) * change.factor, top: change.origin.y + (top - change.origin.y) * change.factor, width: width * change.factor, height: height * change.factor } };
  }, [chosen, turns]);
  const now = useMemo((): { chosen: readonly OverlayShape[]; area: Area } => {
    if (!change) return { chosen, area };
    const joined = new Map(lines.map(line => [line.id, line]));
    if ("shapes" in change) {
      const after = new Map([...change.shapes, ...lines].map(s => [s.id, s])), shapes = normalizeOverlayGroups(chosen.map(s => after.get(s.id) ?? s));
      return { chosen: shapes, area: shapesArea(shapes) ?? area };
    }
    const ids = new Set(chosen.map(s => s.id)), figures = chosen.filter(s => !isInk(s));
    const after = "turn" in change ? actOnFigures(figures, ids, { type: "turn", by: change.turn, middle: change.middle }).shapes : normalizeOverlayGroups(figures.map(s => applyReshaping(s, change, ids)));
    const seen = after.map(s => joined.get(s.id) ?? s);
    return { chosen: [...seen, ...written?.strokes ?? NONE], area: joinAreas([shapesArea(seen), written?.after(change)].filter(part => !!part)) ?? area };
  }, [chosen, area, change, written, lines]);
  const drawn = !change || !("shapes" in change) ? [] : show ? change.shapes.map(show) : change.shapes.filter(s => s.type !== "group" && !lines.some(line => line.id === s.id));

  // The page keeps drawing what the note holds. Until the grip is let go that is hidden, or drawn in the new size.
  useLayoutEffect(() => {
    if (!change) return;
    // What is locked in a group stays as it is.
    const elements = chosen.flatMap(s => !s.locked && findOverlayShapeElement(canvas, s.id) || []);
    if ("shapes" in change) for (const el of elements) el.style.visibility = "hidden";
    // All of them are measured before the first is moved, or the page would be laid out again for each stroke.
    else if ("turn" in change) {
      const { turn, middle } = change, cos = Math.cos(turn), sin = Math.sin(turn);
      const ways = elements.map(el => {
        const [ox, oy] = getComputedStyle(el).transformOrigin.split(" ").map(parseFloat), dx = el.offsetLeft + ox - middle.x, dy = el.offsetTop + oy - middle.y;
        return `${dx * cos - dy * sin - dx}px ${dx * sin + dy * cos - dy}px`;
      });
      elements.forEach(({ style }, i) => { style.translate = ways[i]; style.rotate = turn + "rad"; });
    } else {
      const { factor, origin } = change;
      const ways = elements.map(el => `${(el.offsetLeft + el.offsetWidth / 2 - origin.x) * (factor - 1)}px ${(el.offsetTop + el.offsetHeight / 2 - origin.y) * (factor - 1)}px`);
      elements.forEach(({ style }, i) => { style.translate = ways[i]; style.scale = String(factor); });
    }
    return () => { for (const el of elements) for (const name of ["visibility", "translate", "scale", "rotate"]) el.style.removeProperty(name); };
  }, [canvas, change, chosen]);

  const callOff = () => { drag.current = undefined; setPulled(undefined); setLines(NONE); setHeld(false); };
  /** The grip is pulled to where the hand is now, with the keys which are down. */
  const pull = (to: Partial<Pull>) => {
    const d = drag.current;
    if (!d) return;
    Object.assign(d.pull, to);
    d.change = d.grip.drag({ ...d.pull, shift: d.pull.shift || d.second?.shift });
    setPulled({ change: d.change, grip: d.grip, to: d.pull.to });
    setLines(d.pull.snap?.follow(afterReshaping(chosen, d.change)) ?? NONE);
  };
  const latest = useRef({ callOff, pull });
  useLayoutEffect(() => { latest.current = { callOff, pull }; });
  useEffect(() => {
    if (!held) return;
    const second = drag.current?.second;
    // The tools keep another finger to themselves, but not its `touchstart`. Beside a pencil it is the palm, and nothing.
    const joined = (e: TouchEvent) => {
      if (!second || e.touches.length < 2) return;
      if (!isShiftFinger()) { latest.current.callOff(); return; }
      e.preventDefault();
      second.comes();
      latest.current.pull({});
    };
    const left = (e: TouchEvent) => { if (e.touches.length < 2) second?.goes(); };
    const key = (e: KeyboardEvent) => { if (["Shift", "Control"].includes(e.key) && drag.current?.change) latest.current.pull({ shift: e.shiftKey, ctrl: e.ctrlKey }); };
    // No key changes how a picture is cut. There two fingers always zoom.
    holdsHandle(free ? undefined : second);
    window.addEventListener("touchstart", joined, { capture: true, passive: false });
    for (const type of ["touchend", "touchcancel"] as const) window.addEventListener(type, left, true);
    for (const type of ["keydown", "keyup"] as const) window.addEventListener(type, key);
    return () => {
      holdsHandle(undefined);
      window.removeEventListener("touchstart", joined, true);
      for (const type of ["touchend", "touchcancel"] as const) window.removeEventListener(type, left, true);
      for (const type of ["keydown", "keyup"] as const) window.removeEventListener(type, key);
    };
  }, [held, free]);

  const place = (e: ReactPointerEvent): ScreenPoint => ({ x: e.clientX, y: e.clientY }), at = ({ x, y }: ScreenPoint) => canvasSpace(canvas).point(x, y);
  const start = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || drag.current || landsOn(canvas, e.nativeEvent) !== "grip") return;
    e.preventDefault(); e.stopPropagation();
    if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
    const hand = place(e), from = at(hand), finger = e.pointerType === "touch";
    drag.current = { id: e.pointerId, grip: nearestGrip(grips, inFrame(from, frame, scale, lies), finger), pull: { from, to: from, snap: snap?.() },
      ...(finger && { finger: new FingerPull(hand, e.timeStamp), second: new SecondFinger(hand) }) };
    setHeld(true);
  };
  const move = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    const hand = place(e), to = d.finger ? d.finger.to(hand, e.timeStamp) : hand;
    d.second?.pulls(hand);
    if (to) pull({ to: at(to), shift: e.shiftKey, ctrl: e.ctrlKey });
  };
  const end = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    // A finger which leaves is none of two any more, however quick it was.
    const to = e.type === "pointerup" ? d.finger?.to(place(e)) : undefined;
    if (to) pull({ to: at(to) });
    callOff();
    if (e.type !== "pointerup") return;
    if (d.change) reshape(d.change); else if (e.pointerType === "touch") tap?.(place(e));
  };

  /** What is said of what is pulled: how it lies while it is turned, above it in every position, and how round or how large a part of it is, above the hand. */
  const number = turning ? { text: turning.degrees + "°", at: { x: turning.middle.x, y: turning.middle.y - Math.hypot(frame.width, frame.height) / 2 } }
    : pulled && "point" in pulled.grip && pulled.grip.point && { text: adjustmentReadoutText(now.chosen[0], pulled.grip.point, t), at: pulled.to };
  const box = frameOf(frame, scale);
  return <>
    {drawn.length > 0 && <div className="notebook-reshaped" data-under-ink={show ? "" : undefined}>
      {drawn.map(s => <OverlayShapeReadOnlyView key={s.id} shape={{ ...s, id: "reshaped-" + s.id }} assets={assets}/>)}</div>}
    <DragLines canvas={canvas} guides={change && !("turn" in change) && change.guides || NONE} lines={lines}/>
    {number && number.text !== null && <HandReadout canvas={canvas} scale={scale} text={number.text} at={number.at}/>}
    {chosen.length > 0 && <SelectionChrome {...now} scale={scale} crop={free} locked={locked} edge={edge} hoverEdge={hoverEdge}/>}
    <div className="notebook-selection" style={lies ? { ...box, rotate: lies.angle + "rad", transformOrigin: `${lies.middle.x - box.left}px ${lies.middle.y - box.top}px` } : box}
      data-changing={change ? "" : undefined} data-locked={locked ? "" : undefined} data-still={locked || !chosen.length ? "" : undefined}>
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
