import type { OverlayPoint, OverlayShape } from "@/features/document";
import {
  connectorEndpoint, CORNER_RESIZE_HANDLES, dragConnectorEndpoint, EDGE_RESIZE_HANDLES, getBlockArrowHeadHandlePoint, getBlockArrowShaftHandlePoint,
  getCalloutCornerRadiusHandlePoint, getCalloutGeometry, getResizeHandleSet, getSelectionResizeFrame, getSelectionRotationPivot, getShapeRotation,
  getShapeRotationPivot, getShapeVisualBounds, getSolidPoints, isConnector, isCornerResizeHandle, isInk, isSolidShape, normalizeAngle, pagePointToUnrotatedShapePoint,
  resizeBounds, resizeRotatedShapeToVisualBounds, resizeShapesToVisualBounds, rotateShapesAround, shapePointTransform, snapAngleToStep, updateShapePoint, type PointHandle, type ResizeHandle,
} from "@/features/drawing";
import { getSnappablePointHandlePagePoint } from "../overlay-canvas/interaction-geometry";
import { reshaped, scaleFigure, type Area } from "./figures";
import type { Guides, Snapping } from "./snap";

/** All that is chosen turned about its middle, in radians. `degrees` is what is shown of it: how a single figure lies then. */
export interface Turning { turn: number; middle: OverlayPoint; degrees: number }
/** What is dragged with a grip: one figure in a new shape, or all that is chosen in a new size. `guides`: what it lies on now. */
type Resizing = ({ shape: OverlayShape } | { factor: number; origin: OverlayPoint }) & { guides?: Guides };
export type Reshaping = Resizing | Turning;
export interface Grip {
  id: string; at: OverlayPoint; kind: "corner" | "side" | "point"; cursor?: string;
  /** One of the many points of a callout, a block arrow or a solid. Close to another grip, the nearest is taken hold of. */
  near?: boolean;
  /** `snap`: the other figures, which it comes to lie on. */
  drag(to: OverlayPoint, snap?: Snapping): Resizing;
}
export interface TurnGrip extends Omit<Grip, "kind" | "drag"> { kind: "turn"; drag(to: OverlayPoint, snap?: Snapping): Turning }
/** A grip beside what is chosen: where its dot is shown, and from there to the middle of its room, on the screen. */
export type LaidGrip = (Grip | TurnGrip) & { dot: OverlayPoint; room: OverlayPoint };

/** A finger takes hold of a grip in a room as wide and as high as this, on the screen. */
export const FINGER_PX = 44;
const REACH_PX = FINGER_PX / 2;
/** The frame is drawn this far outside what is chosen. */
export const FRAME_ROOM = 4;
/** The dot of a grip lies at least this far inside its room. */
const INSIDE_PX = 10;

/** On the screen, a selection has room for grips on its sides above the first of these, and on all corners above the second. */
const SIDES_FROM_PX = 88, CORNERS_FROM_PX = 40;
/** A line with more points than this is changed as a whole. */
const MOST_POINTS = 12;
const SMALLEST = .1;
/** The grip which turns lies this far below what is chosen, on the screen. */
const TURN_PX = 36;
const DEGREE = Math.PI / 180;
/** There is no Shift key beside a pencil: this close to a step of 15° the step is taken. */
const NEAR_STEP = 3 * DEGREE;

/** The short side of something on the screen, which decides how many grips it has. */
type Room = (width: number, height: number) => number;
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
/** The end of a line leaves the figure it was joined to, which would hold it there, and is joined to the one it comes to lie on. */
function movePoint(shape: OverlayShape, handle: PointHandle, to: OverlayPoint, snap?: Snapping): { shape: OverlayShape; guides?: Guides } {
  const end = connectorEndpoint(shape, handle);
  if (end && isConnector(shape)) {
    const held = snap?.end(to);
    return { shape: dragConnectorEndpoint(shape, end, held?.at ?? to), guides: held?.guides };
  }
  const put = (p: OverlayPoint) => updateShapePoint(shape, handle, pagePointToUnrotatedShapePoint(p, getShapeRotationPivot(shape), getShapeRotation(shape), shape.flipX, shape.flipY));
  // What was turned or mirrored lies on nothing, as its sides do not.
  const moved = put(to), at = getShapeRotation(shape) || shape.flipX || shape.flipY ? null : getSnappablePointHandlePagePoint(moved, handle), held = at ? snap?.point(at) : undefined;
  return held?.guides.length ? { shape: put(held.at), guides: held.guides } : { shape: moved };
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

/** Which corner or side of the frame a grip is, as steps from the middle. */
const towards = ({ id, kind }: Grip | TurnGrip): OverlayPoint => kind === "point" ? { x: 0, y: 0 }
  : { x: Number(id.includes("e")) - Number(id.includes("w")), y: Number(id.includes("s")) - Number(id.includes("n")) };
/** The ends of a line before the points between them, and a corner before a side. What only one of many points moves comes before a side. */
const rank = (grip: Grip | TurnGrip, points: number) => grip.kind === "turn" ? 20 : grip.near ? 5.5 : grip.kind === "point" ? (["point-0", "point-" + (points - 1)].includes(grip.id) ? 0 : 1)
  : 2 + ["se", "nw", "ne", "sw", "e", "s", "w", "n"].indexOf(grip.id);

/**
 * The dots of the grips, and the room in which a finger takes hold of each. No two rooms share any place, and what is
 * chosen stays free between them, to be moved: beside a small figure the dots move apart and the rooms lie further out.
 * Where there is no room left for a grip it is not offered; closer up it is there again. `fixed`: the dots lie on the
 * edges of a photo and stay there. `all`: nothing is left out, while one of them is being dragged. `lies`: how a turned
 * figure lies, `area` being its box before the turn. The dots and the rooms are laid there, and are turned with the frame.
 */
export function layGrips(grips: readonly (Grip | TurnGrip)[], area: Area, scale: number,
  { fixed = false, all = false, lies }: { fixed?: boolean; all?: boolean; lies?: { middle: OverlayPoint; angle: number } } = {}): LaidGrip[] {
  const inside = (p: OverlayPoint) => lies ? turnedPoint(p, lies.middle, -lies.angle) : p;
  const middle = { x: area.left + area.width / 2, y: area.top + area.height / 2 };
  const half = { x: area.width * scale / 2, y: area.height * scale / 2 }, longer = Math.max(half.x, half.y);
  const points = grips.filter(g => g.kind === "point" && !g.near).length, line = grips.every(g => g.kind === "point" || g.kind === "turn");
  /** A short line grows along itself. A small box gets a frame which has room inside. */
  const grown = (axis: "x" | "y") => fixed || !half[axis] ? 1 : Math.max(1, REACH_PX / (line ? longer : half[axis]));
  /** How much of a room lies towards the middle from a dot at this distance. It never goes beyond the middle. */
  const inner = (distance: number) => Math.min(distance, Math.max(INSIDE_PX, Math.min(REACH_PX, distance - REACH_PX)));
  const outwards = (at: number) => Math.sign(at) * (REACH_PX - inner(Math.abs(at)));
  const laid = grips.map((grip): LaidGrip => {
    const to = towards(grip), corner = (grip.kind === "corner" || grip.kind === "side") && !fixed, seen = inside(grip.at);
    const at = corner ? { x: to.x * Math.max(half.x, REACH_PX), y: to.y * Math.max(half.y, REACH_PX) }
      : { x: (seen.x - middle.x) * scale * grown("x"), y: (seen.y - middle.y) * scale * grown("y") };
    const flat = Math.abs(at.x) >= Math.abs(at.y);
    // Only where the whole figure is small a point has to keep away from its middle.
    const room = corner ? { x: outwards(at.x), y: outwards(at.y) } : longer >= FINGER_PX || grip.kind === "turn" || ("near" in grip && grip.near) ? { x: 0, y: 0 }
      : { x: flat ? outwards(at.x) : 0, y: flat ? 0 : outwards(at.y) };
    return { ...grip, dot: { x: middle.x + at.x / scale, y: middle.y + at.y / scale }, room };
  });
  const center = ({ dot, room }: LaidGrip) => ({ x: (dot.x - middle.x) * scale + room.x, y: (dot.y - middle.y) * scale + room.y });
  const kept: LaidGrip[] = [];
  for (const grip of laid.sort((a, b) => rank(a, points) - rank(b, points))) {
    if (grip.kind === "turn") { kept.push(beyond(grip, kept.map(center))); continue; }
    const own = center(grip);
    if (all || grip.near || kept.every(other => { const taken = center(other); return Math.max(Math.abs(own.x - taken.x), Math.abs(own.y - taken.y)) >= FINGER_PX - .01; })) kept.push(grip);
  }
  return kept;

  /** The grip which turns goes further out, past the rooms which lie in its way. It turns about the same middle there. */
  function beyond(grip: LaidGrip, taken: readonly OverlayPoint[]): LaidGrip {
    const own = center(grip), along = Math.abs(own.x) > Math.abs(own.y) ? "x" : "y", across = along === "x" ? "y" : "x", side = Math.sign(own[along]);
    const far = Math.max(Math.abs(own[along]), ...taken.filter(p => Math.abs(p[across] - own[across]) < FINGER_PX).map(p => p[along] * side + FINGER_PX));
    const dot = { ...grip.dot, [along]: middle[along] + side * far / scale };
    return { ...grip, dot, at: lies ? turnedPoint(dot, lies.middle, lies.angle) : dot } as LaidGrip;
  }
}
/** The grip whose room is meant at a place, laid as they are (`LaidGrip.dot`). */
export function nearestGrip(grips: readonly LaidGrip[], at: OverlayPoint, scale: number): LaidGrip {
  const off = ({ dot, room }: LaidGrip) => Math.max(Math.abs(dot.x + room.x / scale - at.x), Math.abs(dot.y + room.y / scale - at.y));
  return grips.reduce((nearest, grip) => off(grip) < off(nearest) ? grip : nearest);
}
/** The frame around what is chosen, `room` outside it. A flat line and a small figure have to be wide enough to be taken hold of. */
export function frameOf(area: Area, scale: number, room = FRAME_ROOM): Area {
  const width = Math.max(area.width, FINGER_PX / scale) + 2 * room, height = Math.max(area.height, FINGER_PX / scale) + 2 * room;
  return { left: area.left - (width - area.width) / 2, top: area.top - (height - area.height) / 2, width, height };
}
/** What is chosen with the rooms of its grips around it, which nothing else may cover, as it lies on the page. */
export function gripRoom(grips: readonly LaidGrip[], area: Area, scale: number, lies?: { middle: OverlayPoint; angle: number }): Area {
  const rooms = grips.map(({ dot, room }): Area => ({ left: dot.x + (room.x - REACH_PX) / scale, top: dot.y + (room.y - REACH_PX) / scale, width: FINGER_PX / scale, height: FINGER_PX / scale }));
  const points = [area, ...rooms].flatMap(({ left, top, width, height }) => [left, left + width].flatMap(x => [top, top + height].map(y => lies ? turnedPoint({ x, y }, lies.middle, lies.angle) : { x, y })));
  const xs = points.map(p => p.x), ys = points.map(p => p.y), left = Math.min(...xs), top = Math.min(...ys);
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}

/** What `gripsOf` offers. `free`: each side moves by itself, also of a picture. `all`: every point which the editor of the
 * material moves by hand. `kept`: the grips there were when a drag began, which stay, whatever size the figure has by now. */
interface Offer { free?: boolean; all?: boolean; kept?: readonly string[] }
/** The frame of what is chosen, before its turn (`lies`), with its grips laid around it. */
export function laidGrips(chosen: readonly OverlayShape[], area: Area, scale: number, { free = false, all = false, kept }: Offer = {}) {
  const lies = turnedBox(chosen), frame = lies?.area ?? area;
  const turner = all && !free && (!kept || kept.includes("turn")) ? turnGrip(chosen, area, scale) : undefined;
  return { lies, frame, grips: layGrips([...gripsOf(chosen, area, scale, { free, all, kept }), ...(turner ? [turner] : [])], frame, scale, { fixed: free, all: !!kept, lies }) };
}
export type LaidGrips = ReturnType<typeof laidGrips>;
export function gripsOf(chosen: readonly OverlayShape[], area: Area, scale: number, { free = false, all = false, kept }: Offer = {}): Grip[] {
  const grips = offer(chosen, area, (width, height) => kept ? Infinity : Math.min(width, height) * scale, free, all);
  return kept ? grips.filter(grip => kept.includes(grip.id)) : grips;
}
function offer(chosen: readonly OverlayShape[], area: Area, room: Room, free: boolean, all: boolean): Grip[] {
  const only = chosen.length === 1 && !isInk(chosen[0]) && chosen[0].type !== "group" ? chosen[0] : undefined;
  const near = !!only && all && !pointsOf(only, false).length;
  const points = only && !free ? pointsOf(only, all).map(({ handle, at }, i): Grip => ({ id: "point-" + i, at, kind: "point", near,
    drag: (to, snap) => { const { shape, guides } = movePoint(only, handle, to, snap); return { shape: reshaped(only, shape), guides }; } })) : [];
  if (only && isLine(only) && points.length) return points;
  const frame = only && !isLine(only) && getSelectionResizeFrame([only], [only]);
  if (!only || !frame) {
    const corners = room(area.width, area.height) >= CORNERS_FROM_PX ? CORNER_RESIZE_HANDLES : ["se"] as const;
    return corners.map((handle): Grip => {
      const at = place(handle, area), origin = { x: at.x === area.left ? area.left + area.width : area.left, y: at.y === area.top ? area.top + area.height : area.top };
      const dx = at.x - origin.x, dy = at.y - origin.y, length = dx * dx + dy * dy || 1;
      return { id: handle, at, kind: "corner", cursor: cursor(handle),
        drag: (to, snap) => {
          const factor = Math.max(SMALLEST, ((to.x - origin.x) * dx + (to.y - origin.y) * dy) / length), [w, h] = [dx, dy].map(side => Math.abs(side) * factor);
          const held = w && h ? snap?.size({ x: Math.min(origin.x, origin.x + dx * factor), y: Math.min(origin.y, origin.y + dy * factor), w, h }, handle, true) : undefined;
          return { origin, factor: held?.guides.length ? Math.max(SMALLEST, held.at.w / Math.abs(dx)) : factor, guides: held?.guides };
        } };
    });
  }
  // A turned figure is pulled in its own direction. What lies opposite stays where it is.
  const { visual: box } = frame, angle = getShapeRotation(only), middle = getShapeRotationPivot(only), short = room(box.w, box.h);
  const { visible, hitOnly } = getResizeHandleSet([only]);
  const offered = (h: ResizeHandle) => free ? isCornerResizeHandle(h) || short >= SIDES_FROM_PX / 2
    : [...visible, ...hitOnly].includes(h) && (isCornerResizeHandle(h) ? h === "se" || short >= CORNERS_FROM_PX : short >= SIDES_FROM_PX || only.type === "text");
  return [...[...CORNER_RESIZE_HANDLES, ...EDGE_RESIZE_HANDLES].filter(offered).map((handle): Grip => {
    const at = place(handle, { left: box.x, top: box.y, width: box.w, height: box.h }), corner = isCornerResizeHandle(handle);
    return { id: handle, at: turnedPoint(at, middle, angle), kind: corner ? "corner" : "side", cursor: cursor(handle), drag: (to, snap) => {
      // A picture keeps its sides in proportion. Everything else is drawn as wide and as high as it is pulled.
      const p = turnedPoint(to, middle, -angle), even = only.type === "image" && corner && !free, next = resizeBounds(box, handle, p.x - at.x, p.y - at.y, { preserveAspect: even });
      const held = angle ? undefined : snap?.size(next, handle, even);
      const sized = angle ? resizeRotatedShapeToVisualBounds(only, frame, next, handle) : resizeShapesToVisualBounds([only], frame, held?.at ?? next, handle)[0];
      return { shape: free ? sized : reshaped(only, sized), guides: held?.guides };
    } };
  }), ...points];
}

/** What becomes of each of the shapes which are chosen, and of nothing else. */
export function afterReshaping(chosen: readonly OverlayShape[], change: Reshaping): (shape: OverlayShape) => OverlayShape {
  const ids = new Set(chosen.map(s => s.id));
  return shape => !ids.has(shape.id) ? shape : "turn" in change ? rotateShapesAround([shape], change.middle, change.turn)[0] : applyReshaping(shape, change, ids);
}
/** A shape after the drag. A label which hangs on a figure of the same drag keeps its place beside it, `ids` being all of them. */
export function applyReshaping(shape: OverlayShape, change: Resizing, ids: ReadonlySet<string>): OverlayShape {
  if ("shape" in change) return change.shape.id === shape.id ? change.shape : shape;
  const { factor, origin } = change, next = scaleFigure(shape, factor, origin), { anchor } = shape;
  return anchor?.type === "shape" && ids.has(anchor.shapeId) ? { ...next, anchor: { ...anchor, dx: anchor.dx * factor, dy: anchor.dy * factor } } : next;
}
