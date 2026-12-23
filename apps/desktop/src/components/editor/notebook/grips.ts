import type { OverlayPoint, OverlayShape } from "@/features/document";
import {
  CORNER_RESIZE_HANDLES, EDGE_RESIZE_HANDLES, getBlockArrowHeadHandlePoint, getBlockArrowShaftHandlePoint, getCalloutCornerRadiusHandlePoint, getCalloutGeometry,
  getResizeHandleSet, getSelectionRotationPivot, getShapeRotation, getShapeSelectionBounds, getSolidPoints, isCornerResizeHandle, isInk, isSolidShape, normalizeAngle,
  resizeBounds, resizeShapesToBounds, snapAngleToStep, updateShapePoint, type PointHandle, type ResizeHandle,
} from "@/features/drawing";
import { reshaped, scaleFigure, type Area } from "./figures";

/** All that is chosen turned about its middle, in radians. `degrees` is what is shown of it: how a single figure lies then. */
export interface Turning { turn: number; middle: OverlayPoint; degrees: number }
/** What is dragged with a grip: one figure in a new shape, or all that is chosen in a new size. */
type Resizing = { shape: OverlayShape } | { factor: number; origin: OverlayPoint };
export type Reshaping = Resizing | Turning;
export interface Grip { id: string; at: OverlayPoint; kind: "corner" | "side" | "point"; cursor?: string; drag(to: OverlayPoint): Resizing }
export interface TurnGrip extends Omit<Grip, "kind" | "drag"> { kind: "turn"; drag(to: OverlayPoint): Turning }

/** On the screen, a selection has room for grips on its sides above the first of these, and on all corners above the second. */
const SIDES_FROM_PX = 88, CORNERS_FROM_PX = 40;
/** A line with more points than this is changed as a whole. */
const MOST_POINTS = 12;
const SMALLEST = .1;
/** The grip which turns lies this far below what is chosen, on the screen. */
const TURN_PX = 36;
/** All the room it takes there. */
export const TURN_ROOM_PX = TURN_PX + 16;
const DEGREE = Math.PI / 180;
/** There is no Shift key beside a pencil: this close to a step of 15° the step is taken. */
const NEAR_STEP = 3 * DEGREE;

const place = (handle: ResizeHandle, { left, top, width, height }: Area): OverlayPoint => ({
  x: handle.includes("w") ? left : handle.includes("e") ? left + width : left + width / 2,
  y: handle.includes("n") ? top : handle.includes("s") ? top + height : top + height / 2,
});
const cursor = (handle: ResizeHandle) => handle + "-resize";

/** The ends and the corners of a line, and the tip of a triangle: moved by themselves. `all`: also the mouth of a callout and the like. */
function pointsOf(shape: OverlayShape, all: boolean): { handle: PointHandle; at: OverlayPoint }[] {
  if (getShapeRotation(shape) || shape.flipX || shape.flipY) return [];
  const on = (p: OverlayPoint) => ({ x: shape.x + p.x, y: shape.y + p.y });
  if (shape.type === "arrow") return (["start", "end"] as const).map(endpoint => ({ handle: { type: "arrow", endpoint }, at: on(shape.props[endpoint]) }));
  if (shape.type === "line" && !isInk(shape) && shape.props.points.length <= MOST_POINTS) {
    return shape.props.points.map((p, index) => ({ handle: { type: "line", index }, at: on(p) }));
  }
  if (shape.type === "geo" && shape.props.geo === "triangle") return [{ handle: { type: "triangleApex" }, at: on({ x: shape.props.apexX ?? shape.props.w / 2, y: 0 }) }];
  if (shape.type === "arc") {
    const rx = shape.props.rx ?? shape.props.r, ry = shape.props.ry ?? shape.props.r;
    return (["start", "end"] as const).map(endpoint => {
      const angle = shape.props[endpoint === "start" ? "startAngle" : "endAngle"];
      return { handle: { type: "arc", endpoint }, at: on({ x: rx + rx * Math.cos(angle), y: ry + ry * Math.sin(angle) }) };
    });
  }
  if (!all) return [];
  if (shape.type === "callout") {
    const { tip, baseStart, baseEnd } = getCalloutGeometry(shape);
    return [{ handle: { type: "calloutTailBase", endpoint: "start" }, at: on(baseStart) }, { handle: { type: "calloutTailBase", endpoint: "end" }, at: on(baseEnd) },
      { handle: { type: "calloutCornerRadius" }, at: on(getCalloutCornerRadiusHandlePoint(shape)) }, { handle: { type: "calloutTailTip" }, at: on(tip) }];
  }
  if (shape.type === "geo" && shape.props.geo === "blockArrow") {
    return [{ handle: { type: "blockArrowHead" }, at: on(getBlockArrowHeadHandlePoint(shape)) }, { handle: { type: "blockArrowShaft" }, at: on(getBlockArrowShaftHandlePoint(shape)) }];
  }
  if (shape.type === "geo" && isSolidShape(shape) && shape.props.geo !== "sphere") {
    return getSolidPoints(shape).map((p, index) => ({ handle: { type: "solidVertex", index }, at: on(p) }));
  }
  return [];
}
const isLine = (shape: OverlayShape) => shape.type === "arrow" || (shape.type === "line" && !isInk(shape));

/**
 * The edges of one figure, each moved by itself in the figure's own direction, also when it is turned: the frame of a
 * photo being cropped.
 */
function edgesOf(shape: OverlayShape, scale: number): Grip[] {
  const box = getShapeSelectionBounds(shape), angle = getShapeRotation(shape);
  const middle = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  const turn = (p: OverlayPoint, by: number) => {
    const dx = p.x - middle.x, dy = p.y - middle.y;
    return { x: middle.x + dx * Math.cos(by) - dy * Math.sin(by), y: middle.y + dx * Math.sin(by) + dy * Math.cos(by) };
  };
  const own = { left: box.x, top: box.y, width: box.w, height: box.h };
  const short = Math.min(box.w, box.h) * scale;
  return [...CORNER_RESIZE_HANDLES, ...(short >= SIDES_FROM_PX / 2 ? EDGE_RESIZE_HANDLES : [])].map((handle): Grip => {
    const local = place(handle, own);
    return { id: handle, at: turn(local, angle), kind: isCornerResizeHandle(handle) ? "corner" : "side", drag: to => {
      const p = turn(to, -angle), next = resizeBounds(box, handle, p.x - local.x, p.y - local.y, { preserveAspect: false });
      // The new frame keeps its turn about its own middle, where that lies after the turn of the old one.
      const at = turn({ x: next.x + next.w / 2, y: next.y + next.h / 2 }, angle);
      const sized = resizeShapesToBounds([{ ...shape, rotation: 0 }], box, next)[0];
      return { shape: { ...sized, rotation: shape.rotation, x: sized.x + at.x - (next.x + next.w / 2), y: sized.y + at.y - (next.y + next.h / 2) } };
    } };
  });
}

/** Whether these are turned by hand, as in the editor of the material: a table stands upright, and a line has its ends. */
export function canTurn(chosen: readonly OverlayShape[]): boolean {
  const own = chosen.filter(s => !isInk(s) && s.type !== "group");
  return own.length > 0 && !own.some(s => s.type === "tableShape") && !(own.length === 1 && isLine(own[0]));
}
/** The grip which turns all that is chosen, below its middle: the actions lie above it. */
export function turnGrip(chosen: readonly OverlayShape[], area: Area, scale: number): TurnGrip | undefined {
  const own = chosen.filter(s => !isInk(s) && s.type !== "group"), middle = canTurn(chosen) && getSelectionRotationPivot(own, chosen);
  if (!middle) return;
  const at = { x: area.left + area.width / 2, y: area.top + area.height + TURN_PX / scale };
  const angle = (p: OverlayPoint) => Math.atan2(p.y - middle.y, p.x - middle.x), from = angle(at), start = own.length === 1 ? getShapeRotation(own[0]) : 0;
  return { id: "turn", at, kind: "turn", drag: to => {
    const lies = start + normalizeAngle(angle(to) - from), step = snapAngleToStep(lies);
    const next = Math.abs(step - lies) <= NEAR_STEP ? step : Math.round(lies / DEGREE) * DEGREE;
    return { turn: normalizeAngle(next - start), middle, degrees: Math.round(normalizeAngle(next) / DEGREE) };
  } };
}

export function gripsOf(chosen: readonly OverlayShape[], area: Area, scale: number, { free = false, all = false } = {}): Grip[] {
  const only = chosen.length === 1 && !isInk(chosen[0]) ? chosen[0] : undefined;
  if (only && free) return edgesOf(only, scale);
  const points = only ? pointsOf(only, all).map(({ handle, at }, i): Grip => ({ id: "point-" + i, at, kind: "point",
    drag: to => ({ shape: reshaped(only, updateShapePoint(only, handle, to)) }) })) : [];
  if (only && isLine(only) && points.length) return points;
  const short = Math.min(area.width, area.height) * scale;
  const box = only && !getShapeRotation(only) && !only.flipX && !only.flipY && !isLine(only) ? getShapeSelectionBounds(only) : undefined;
  if (!only || !box) {
    const corners = short >= CORNERS_FROM_PX ? CORNER_RESIZE_HANDLES : ["se"] as const;
    return corners.map((handle): Grip => {
      const at = place(handle, area), origin = { x: at.x === area.left ? area.left + area.width : area.left, y: at.y === area.top ? area.top + area.height : area.top };
      const dx = at.x - origin.x, dy = at.y - origin.y, length = dx * dx + dy * dy || 1;
      return { id: handle, at, kind: "corner", cursor: cursor(handle),
        drag: to => ({ origin, factor: Math.max(SMALLEST, ((to.x - origin.x) * dx + (to.y - origin.y) * dy) / length) }) };
    });
  }
  const { visible, hitOnly } = getResizeHandleSet([only]);
  const own = { left: box.x, top: box.y, width: box.w, height: box.h };
  const offered = [...visible, ...hitOnly].filter(h => isCornerResizeHandle(h) ? h === "se" || short >= CORNERS_FROM_PX : short >= SIDES_FROM_PX || only.type === "text");
  return [...[...CORNER_RESIZE_HANDLES, ...EDGE_RESIZE_HANDLES].filter(h => offered.includes(h)).map((handle): Grip => {
    const at = place(handle, own);
    return { id: handle, at, kind: isCornerResizeHandle(handle) ? "corner" : "side", cursor: cursor(handle), drag: to => {
      // A picture keeps its sides in proportion. Everything else is drawn as wide and as high as it is pulled.
      const next = resizeBounds(box, handle, to.x - at.x, to.y - at.y, { preserveAspect: only.type === "image" && isCornerResizeHandle(handle) });
      return { shape: reshaped(only, resizeShapesToBounds([only], box, next)[0]) };
    } };
  }), ...points];
}

/** A shape after the drag. A label which hangs on a figure of the same drag keeps its place beside it, `ids` being all of them. */
export function applyReshaping(shape: OverlayShape, change: Resizing, ids: ReadonlySet<string>): OverlayShape {
  if ("shape" in change) return change.shape.id === shape.id ? change.shape : shape;
  const { factor, origin } = change, next = scaleFigure(shape, factor, origin), { anchor } = shape;
  return anchor?.type === "shape" && ids.has(anchor.shapeId) ? { ...next, anchor: { ...anchor, dx: anchor.dx * factor, dy: anchor.dy * factor } } : next;
}
