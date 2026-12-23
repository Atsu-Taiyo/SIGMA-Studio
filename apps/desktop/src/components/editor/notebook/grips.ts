import type { OverlayPoint, OverlayShape } from "@/features/document";
import {
  connectorEndpoint, CORNER_RESIZE_HANDLES, dragConnectorEndpoint, EDGE_RESIZE_HANDLES, getBlockArrowHeadHandlePoint, getBlockArrowShaftHandlePoint,
  getCalloutCornerRadiusHandlePoint, getCalloutGeometry, getResizeHandleSet, getSelectionResizeFrame, getSelectionRotationPivot, getShapeRotation,
  getShapeRotationPivot, getShapeVisualBounds, getSolidPoints, isConnector, isCornerResizeHandle, isInk, isSolidShape, normalizeAngle, pagePointToUnrotatedShapePoint,
  resizeBounds, resizeRotatedShapeToVisualBounds, resizeShapesToVisualBounds, shapePointTransform, snapAngleToStep, updateShapePoint, type PointHandle, type ResizeHandle,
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
/** A point after a turn about `middle`. */
export const turnedPoint = (p: OverlayPoint, middle: OverlayPoint, by: number): OverlayPoint => pagePointToUnrotatedShapePoint(p, middle, -by);

/** The box of a single figure which lies turned, before its turn. Its frame is turned with it, as in the editor of the material. */
export function turnedBox([only, ...others]: readonly OverlayShape[]): { area: Area; middle: OverlayPoint; angle: number } | undefined {
  if (!only || others.length || isInk(only) || only.type === "group" || !getShapeRotation(only)) return;
  const { x, y, w, h } = getShapeVisualBounds(only);
  return { area: { left: x, top: y, width: w, height: h }, middle: getShapeRotationPivot(only), angle: getShapeRotation(only) };
}

/** The ends and the corners of a line, and the tip of a triangle: moved by themselves. `all`: also the mouth of a callout and the like. */
function pointsOf(shape: OverlayShape, all: boolean): { handle: PointHandle; at: OverlayPoint }[] {
  const seen = shapePointTransform(shape), on = (p: OverlayPoint) => seen({ x: shape.x + p.x, y: shape.y + p.y });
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
/** The end of a line leaves the figure it was joined to, which would hold it there. */
function movePoint(shape: OverlayShape, handle: PointHandle, to: OverlayPoint): OverlayShape {
  const end = connectorEndpoint(shape, handle);
  return end && isConnector(shape) ? dragConnectorEndpoint(shape, end, to)
    : updateShapePoint(shape, handle, pagePointToUnrotatedShapePoint(to, getShapeRotationPivot(shape), getShapeRotation(shape), shape.flipX, shape.flipY));
}

/** Whether these are turned by hand, as in the editor of the material: a table stands upright, and a line has its ends. */
export function canTurn(chosen: readonly OverlayShape[]): boolean {
  const own = chosen.filter(s => !isInk(s) && s.type !== "group");
  return own.length > 0 && !own.some(s => s.type === "tableShape") && !(own.length === 1 && isLine(own[0]));
}
/** The grip which turns all that is chosen: below it, for the actions lie above. Of a turned figure that is the side which looks down the most. */
export function turnGrip(chosen: readonly OverlayShape[], area: Area, scale: number): TurnGrip | undefined {
  const own = chosen.filter(s => !isInk(s) && s.type !== "group"), middle = canTurn(chosen) && getSelectionRotationPivot(own, chosen);
  if (!middle) return;
  const lies = turnedBox(chosen), { left, top, width, height } = lies?.area ?? area, quarters = Math.round((lies?.angle ?? 0) / (Math.PI / 2));
  const centre = { x: left + width / 2, y: top + height / 2 }, below = { x: centre.x, y: centre.y + (quarters % 2 ? width : height) / 2 + TURN_PX / scale };
  const at = lies ? turnedPoint(turnedPoint(below, centre, -quarters * Math.PI / 2), lies.middle, lies.angle) : below;
  const angle = (p: OverlayPoint) => Math.atan2(p.y - middle.y, p.x - middle.x), from = angle(at), start = own.length === 1 ? getShapeRotation(own[0]) : 0;
  return { id: "turn", at, kind: "turn", drag: to => {
    const lies = start + normalizeAngle(angle(to) - from), step = snapAngleToStep(lies);
    const next = Math.abs(step - lies) <= NEAR_STEP ? step : Math.round(lies / DEGREE) * DEGREE;
    return { turn: normalizeAngle(next - start), middle, degrees: Math.round(normalizeAngle(next) / DEGREE) };
  } };
}

/** `free`: each side moves by itself, also of a picture. `all`: every point which the editor of the material moves by hand. */
export function gripsOf(chosen: readonly OverlayShape[], area: Area, scale: number, { free = false, all = false } = {}): Grip[] {
  const only = chosen.length === 1 && !isInk(chosen[0]) && chosen[0].type !== "group" ? chosen[0] : undefined;
  const points = only && !free ? pointsOf(only, all).map(({ handle, at }, i): Grip => ({ id: "point-" + i, at, kind: "point",
    drag: to => ({ shape: reshaped(only, movePoint(only, handle, to)) }) })) : [];
  if (only && isLine(only) && points.length) return points;
  const frame = only && !isLine(only) && getSelectionResizeFrame([only], [only]);
  if (!only || !frame) {
    const corners = Math.min(area.width, area.height) * scale >= CORNERS_FROM_PX ? CORNER_RESIZE_HANDLES : ["se"] as const;
    return corners.map((handle): Grip => {
      const at = place(handle, area), origin = { x: at.x === area.left ? area.left + area.width : area.left, y: at.y === area.top ? area.top + area.height : area.top };
      const dx = at.x - origin.x, dy = at.y - origin.y, length = dx * dx + dy * dy || 1;
      return { id: handle, at, kind: "corner", cursor: cursor(handle),
        drag: to => ({ origin, factor: Math.max(SMALLEST, ((to.x - origin.x) * dx + (to.y - origin.y) * dy) / length) }) };
    });
  }
  // A turned figure is pulled in its own direction. What lies opposite stays where it is.
  const { visual: box } = frame, angle = getShapeRotation(only), middle = getShapeRotationPivot(only), short = Math.min(box.w, box.h) * scale;
  const { visible, hitOnly } = getResizeHandleSet([only]);
  const offered = (h: ResizeHandle) => free ? isCornerResizeHandle(h) || short >= SIDES_FROM_PX / 2
    : [...visible, ...hitOnly].includes(h) && (isCornerResizeHandle(h) ? h === "se" || short >= CORNERS_FROM_PX : short >= SIDES_FROM_PX || only.type === "text");
  return [...[...CORNER_RESIZE_HANDLES, ...EDGE_RESIZE_HANDLES].filter(offered).map((handle): Grip => {
    const at = place(handle, { left: box.x, top: box.y, width: box.w, height: box.h }), corner = isCornerResizeHandle(handle);
    return { id: handle, at: turnedPoint(at, middle, angle), kind: corner ? "corner" : "side", cursor: cursor(handle), drag: to => {
      // A picture keeps its sides in proportion. Everything else is drawn as wide and as high as it is pulled.
      const p = turnedPoint(to, middle, -angle), next = resizeBounds(box, handle, p.x - at.x, p.y - at.y, { preserveAspect: only.type === "image" && corner && !free });
      const sized = angle ? resizeRotatedShapeToVisualBounds(only, frame, next, handle) : resizeShapesToVisualBounds([only], frame, next, handle)[0];
      return { shape: free ? sized : reshaped(only, sized) };
    } };
  }), ...points];
}

/** A shape after the drag. A label which hangs on a figure of the same drag keeps its place beside it, `ids` being all of them. */
export function applyReshaping(shape: OverlayShape, change: Resizing, ids: ReadonlySet<string>): OverlayShape {
  if ("shape" in change) return change.shape.id === shape.id ? change.shape : shape;
  const { factor, origin } = change, next = scaleFigure(shape, factor, origin), { anchor } = shape;
  return anchor?.type === "shape" && ids.has(anchor.shapeId) ? { ...next, anchor: { ...anchor, dx: anchor.dx * factor, dy: anchor.dy * factor } } : next;
}
