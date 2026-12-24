import type { OverlayPoint, OverlayShape } from "@/features/document";
import {
  angleFromCenter, connectorEndpoint, CORNER_RESIZE_HANDLES, dragConnectorEndpoint, EDGE_RESIZE_HANDLES, fitResizeHandlesToFrame, getResizeHandleSet, getSelectionResizeFrame,
  getShapeInsertHandles, getShapePointHandles, getShapeRotation, getShapeRotationPivot, getShapeVisualBounds, hasPointOnlySelection, insertLinePointAt, isConnector,
  isCornerResizeHandle, isInk, normalizeAngle, pagePointToUnrotatedShapePoint, resizeRotatedShapeToVisualBounds, resizeShapesToVisualBounds, resolveResizePointer,
  resolveRotatePointerDelta, rotateShapesAround, shapePointTransform, snapConnectorEndpointAngle, updateShapePoint, type PointHandle, type ResizeHandle, type SelectionResizeFrame,
} from "@/features/drawing";
import { getUnlockedTransformShapes } from "../overlay-canvas/grouping";
import { getSnappablePointHandlePagePoint } from "../overlay-canvas/interaction-geometry";
import { getAdaptiveEdgeHandleLength } from "../overlay-canvas/selection-chrome";
import { reshaped, scaleFigure, turningMiddle, type Area } from "./figures";
import type { Guides, Snapping } from "./snap";

/**
 * What a hand takes hold of around what is chosen. The frame and its handles are those of the editor of the material
 * (`SelectionBox`), which decides how many there are and where they lie. Here each gets the room in which a finger finds
 * it. What it does is said by the functions which the editor of the material asks as well, so that the same pull comes to
 * the same figures there and here (`same-selection.test.tsx`).
 */

/** All that is chosen turned about its middle, in radians. `degrees` is what is shown of it: how a single figure lies then. */
export interface Turning { turn: number; middle: OverlayPoint; degrees: number }
/** What is dragged with a grip: figures in a new shape, or all that is chosen in a new size. `guides`: what it lies on now. */
type Resizing = ({ shapes: readonly OverlayShape[] } | { factor: number; origin: OverlayPoint }) & { guides?: Guides };
export type Reshaping = Resizing | Turning;
/** From where a hand took hold of a grip to where it is now, both on the page. */
export interface Pull {
  from: OverlayPoint; to: OverlayPoint;
  /** The other figures, which it comes to lie on. */
  snap?: Snapping;
  /** The keys which are held down. Beside a finger another one is the Shift key (`second-finger.ts`). */
  shift?: boolean; ctrl?: boolean;
}
export interface Grip {
  id: string; at: OverlayPoint; cursor?: string;
  /** `insert` lies between two points of a line, and puts another one there. */
  kind: "corner" | "side" | "point" | "insert";
  /** So small a figure has no handle which is seen. A corner is still there, beside it. */
  hidden?: boolean;
  /** The point of the figure which it moves. */
  point?: PointHandle;
  drag(pull: Pull): Resizing;
}
export interface TurnGrip extends Omit<Grip, "kind" | "drag" | "hidden" | "point"> { kind: "turn"; drag(pull: Pull): Turning }
/** A grip beside what is chosen. All of this is measured on the screen, from the middle of the frame and before its turn. */
export type LaidGrip = (Grip | TurnGrip) & {
  /** The middle of its handle. */
  dot: OverlayPoint;
  /** Where the tip of a pencil and a mouse take hold of it: the handle which is seen, and a little around it. */
  handle: Area;
  /** Where a finger does. Left out where only a tip has room. */
  room?: Area;
};

/** A finger takes hold of a grip in a room as wide and as high as this, on the screen. */
export const FINGER_PX = 44;
const REACH_PX = FINGER_PX / 2;
/** The frame which a finger moves reaches this far outside what is chosen. The one which is seen lies on its edges. */
export const FRAME_ROOM = 4;
/** A handle lies at least this far inside its room, and a room at least this far from the middle of what is chosen. */
const INSIDE_PX = 6, FREE_PX = 10;
/** A figure whose longer side is less than twice this is all in the reach of one finger. */
const SMALL_PX = 16;
/** An exact tip takes hold of a handle this far from its middle, as in the editor of the material. */
const TIP_PX = 10;
/** The handles on the sides of an arc are not drawn, since its ends lie near them. From this size on a finger finds them. */
const SIDES_FROM_PX = 88;
/** The middle of the handle which turns lies this far above the frame (`.overlay-rotate-handle`), and its room begins there. */
const TURN_PX = 23.5, TURN_ROOM_PX = 12;
/** The size is written below the frame, as high as this (`.overlay-shape-dimension-label`). */
const LABEL_PX = 16;
const SMALLEST = .1;
const DEGREE = Math.PI / 180;

const place = (handle: ResizeHandle, { left, top, width, height }: Area): OverlayPoint => ({
  x: handle.includes("w") ? left : handle.includes("e") ? left + width : left + width / 2,
  y: handle.includes("n") ? top : handle.includes("s") ? top + height : top + height / 2,
});
/** A point after a turn about `middle`. */
export const turnedPoint = (p: OverlayPoint, middle: OverlayPoint, by: number): OverlayPoint => pagePointToUnrotatedShapePoint(p, middle, -by);

/** How a single figure lies which is turned: its box before that. Its frame is turned with it, as in the editor of the material. */
interface Lies { area: Area; middle: OverlayPoint; angle: number }
export function turnedBox([only, ...others]: readonly OverlayShape[]): Lies | undefined {
  if (!only || others.length || isInk(only) || only.type === "group" || !getShapeRotation(only)) return;
  const { x, y, w, h } = getShapeVisualBounds(only);
  return { area: { left: x, top: y, width: w, height: h }, middle: getShapeRotationPivot(only), angle: getShapeRotation(only) };
}

/** The figures which are changed, as in the editor of the material: the members of a group and not the group itself, and none which is locked. */
function figuresOf(chosen: readonly OverlayShape[]): OverlayShape[] {
  const figures = chosen.filter(s => !isInk(s));
  return getUnlockedTransformShapes(figures, figures.map(s => s.id));
}

/** The points of a figure which move by themselves, and where a line takes another one. */
function pointsOf(shape: OverlayShape, scale: number): Grip[] {
  const seen = shapePointTransform(shape), on = (p: OverlayPoint) => seen({ x: shape.x + p.x, y: shape.y + p.y });
  const grip = (kind: "point" | "insert", i: number, point: OverlayPoint, of: OverlayShape, handle: PointHandle): Grip => {
    const at = on(point);
    return { id: kind + "-" + i, at, kind, point: handle, drag: ({ from, to, snap, shift }) => {
      // A finger lands beside the point rather than on it. The point goes as far as the finger does, and does not jump under it.
      const { moved, guides } = movePoint(of, handle, { x: at.x + to.x - from.x, y: at.y + to.y - from.y }, snap, shift);
      return { shapes: [reshaped(shape, moved)], guides };
    } };
  };
  return [...getShapePointHandles(shape, scale).map(({ handle, point }, i) => grip("point", i, point, shape, handle)),
    ...(shape.type === "line" ? getShapeInsertHandles(shape, scale).map(({ index, point }) => grip("insert", index, point,
      { ...shape, props: { ...shape.props, points: insertLinePointAt(shape.props.points, index, point) } }, { type: "line", index })) : [])];
}
/** The end of a line leaves the figure it was joined to, which would hold it there, and is joined to the one it comes to lie on. */
function movePoint(shape: OverlayShape, handle: PointHandle, to: OverlayPoint, snap?: Snapping, shift = false): { moved: OverlayShape; guides?: Guides } {
  const end = connectorEndpoint(shape, handle);
  if (end && isConnector(shape)) {
    const at = shift ? snapConnectorEndpointAngle(shape, end, to) : to, held = snap?.end(at);
    return { moved: dragConnectorEndpoint(shape, end, held?.at ?? at), guides: held?.guides };
  }
  const put = (p: OverlayPoint) => updateShapePoint(shape, handle, pagePointToUnrotatedShapePoint(p, getShapeRotationPivot(shape), getShapeRotation(shape), shape.flipX, shape.flipY), shift);
  // What was turned or mirrored lies on nothing, as its sides do not.
  const moved = put(to), turned = getShapeRotation(shape) || shape.flipX || shape.flipY;
  const at = turned ? null : getSnappablePointHandlePagePoint(moved, handle), held = at ? snap?.point(at) : undefined;
  return held?.guides.length ? { moved: put(held.at), guides: held.guides } : { moved };
}

/** Whether these are turned by hand, as in the editor of the material: a table stands upright, and a line alone has its ends. Handwriting is turned as well. */
export function canTurn(chosen: readonly OverlayShape[]): boolean {
  const own = figuresOf(chosen), written = chosen.some(isInk);
  return (written || own.length > 0) && !own.some(s => s.type === "tableShape") && !(!written && own.length === 1 && hasPointOnlySelection(own[0]));
}
/** The grip which turns all that is chosen: above the frame, wherever that side of a turned figure looks. */
export function turnGrip(chosen: readonly OverlayShape[], area: Area, scale: number): TurnGrip | undefined {
  const own = figuresOf(chosen), middle = canTurn(chosen) && turningMiddle(own, chosen, chosen.some(isInk) ? area : undefined);
  if (!middle) return;
  const lies = turnedBox(chosen), { left, top, width } = lies?.area ?? area, above = { x: left + width / 2, y: top - TURN_PX / scale };
  const at = lies ? turnedPoint(above, lies.middle, lies.angle) : above, start = own.length === 1 ? getShapeRotation(own[0]) : 0;
  return { id: "turn", at, kind: "turn", cursor: "grab", drag: ({ from, to, shift = false }) => {
    const turn = resolveRotatePointerDelta({ shapes: own, center: middle, startAngle: angleFromCenter(middle, from) }, to, shift);
    return { turn, middle, degrees: Math.round(normalizeAngle(start + turn) / DEGREE) };
  } };
}

/** A place of the page as the grips are laid: from the middle of the frame, before its turn, on the screen. */
export const inFrame = (p: OverlayPoint, { left, top, width, height }: Area, scale: number, lies?: { middle: OverlayPoint; angle: number }): OverlayPoint => {
  const { x, y } = lies ? turnedPoint(p, lies.middle, -lies.angle) : p;
  return { x: (x - left - width / 2) * scale, y: (y - top - height / 2) * scale };
};

type Span = readonly [from: number, to: number];
const box = ([left, right]: Span, [top, bottom]: Span): Area => ({ left, top, width: right - left, height: bottom - top });
const around = (at: number, reach: number): Span => [at - reach, at + reach];

/**
 * Where a finger and a tip take hold of each grip. The rooms are as large as a finger wherever the handles lie, so that
 * some of them share a place: it belongs to the handle which is nearest there (`nearestGrip`). The middle of what is
 * chosen stays free, to move it by: beside a small figure the rooms lie further out.
 */
export function layGrips(grips: readonly (Grip | TurnGrip)[], frame: Area, scale: number, lies?: Lies): LaidGrip[] {
  const half = { x: frame.width * scale / 2, y: frame.height * scale / 2 }, small = Math.max(half.x, half.y) < SMALL_PX;
  const onScreen = (p: OverlayPoint) => inFrame(p, frame, scale, lies);
  const points = grips.flatMap(g => g.kind === "point" ? [onScreen(g.at)] : []), line = points.length === 2 && !grips.some(g => g.kind === "corner" || g.kind === "side");
  /** The room of what lies on an edge, along one axis. */
  const outwards = (at: number): Span => {
    const far = Math.abs(at), from = small ? FREE_PX : far - Math.min(REACH_PX, Math.max(INSIDE_PX, far - REACH_PX));
    return at < 0 ? [-from - FINGER_PX, -from] : [from, from + FINGER_PX];
  };
  /** The handles on the edges of a small figure leave its middle to a tip as well. */
  const tip = (far: number) => Math.min(TIP_PX, Math.max(TIP_PX / 2, far * .4));
  return grips.map((grip): LaidGrip => {
    const at = onScreen(grip.at), flat = Math.abs(at.x) >= Math.abs(at.y), exact = box(around(at.x, TIP_PX), around(at.y, TIP_PX));
    if (grip.kind === "corner") {
      const room = box(outwards(at.x), outwards(at.y));
      if (!grip.hidden) return { ...grip, dot: at, handle: box(around(at.x, tip(half.x)), around(at.y, tip(half.y))), room };
      const beside = (at: number) => Math.sign(at || 1) * (Math.max(Math.abs(at), FREE_PX) + TIP_PX / 2), dot = { x: beside(at.x), y: beside(at.y) };
      return { ...grip, dot, handle: box(around(dot.x, TIP_PX / 2), around(dot.y, TIP_PX / 2)), room };
    }
    if (grip.kind === "side") {
      // Its handle is as long as the one which is seen (`getEdgeResizeHandleStyle`).
      const long = (axis: "x" | "y") => around(0, Math.max(tip(half[axis]), getAdaptiveEdgeHandleLength(half[axis] * 2) / 2));
      return grip.id === "e" || grip.id === "w" ? { ...grip, dot: at, handle: box(around(at.x, tip(half.x)), long("y")), room: box(outwards(at.x), around(0, REACH_PX)) }
        : { ...grip, dot: at, handle: box(long("x"), around(at.y, tip(half.y))), room: box(around(0, REACH_PX), outwards(at.y)) };
    }
    if (grip.kind === "turn") return { ...grip, dot: at, handle: exact, room: box(around(at.x, REACH_PX), [at.y + TURN_PX - TURN_ROOM_PX - FINGER_PX, at.y + TURN_PX - TURN_ROOM_PX]) };
    const near = Math.min(...points.map(p => Math.hypot(p.x - at.x, p.y - at.y)).filter(far => far > 0));
    // Between two points a finger takes hold of the line itself, and only a long part has room for one more.
    if (grip.kind === "insert") return { ...grip, dot: at, handle: exact, ...(near >= 2 * FINGER_PX && { room: box(around(at.x, REACH_PX), around(at.y, REACH_PX)) }) };
    if (line) return { ...grip, dot: at, handle: exact, room: flat ? box(outwards(at.x), around(at.y, REACH_PX)) : box(around(at.x, REACH_PX), outwards(at.y)) };
    const reach = Math.min(REACH_PX, Math.max(TIP_PX, near / 2));
    const inwards = (at: number): Span => {
      const inner = Math.min(reach, Math.max(TIP_PX, Math.abs(at) - FREE_PX));
      return at < 0 ? [at - reach, at + inner] : [at - inner, at + reach];
    };
    return { ...grip, dot: at, handle: exact, room: flat ? box(inwards(at.x), around(at.y, reach)) : box(around(at.x, reach), inwards(at.y)) };
  });
}
/** The grip which is meant at a place, measured as the grips are: the one whose handle is nearest among those with a room there. */
export function nearestGrip(grips: readonly LaidGrip[], { x, y }: OverlayPoint, finger = true): LaidGrip {
  const holds = (area?: Area) => !!area && x >= area.left && x <= area.left + area.width && y >= area.top && y <= area.top + area.height;
  const here = grips.filter(({ room, handle }) => holds(finger ? room : handle)), off = ({ dot }: LaidGrip) => Math.hypot(dot.x - x, dot.y - y);
  return (here.length ? here : grips).reduce((nearest, grip) => off(grip) < off(nearest) ? grip : nearest);
}
/** The frame which a finger moves, `room` outside what is chosen. A flat line and a small figure have to be wide enough to be taken hold of. */
export function frameOf(area: Area, scale: number, room = FRAME_ROOM): Area {
  const width = Math.max(area.width, FINGER_PX / scale) + 2 * room, height = Math.max(area.height, FINGER_PX / scale) + 2 * room;
  return { left: area.left - (width - area.width) / 2, top: area.top - (height - area.height) / 2, width, height };
}
/** What is chosen with its size below it and the rooms of its grips around it, which nothing else may cover, as it lies on the page. */
export function gripRoom(grips: readonly LaidGrip[], area: Area, scale: number, lies?: { middle: OverlayPoint; angle: number }): Area {
  const middle = { x: area.left + area.width / 2, y: area.top + area.height / 2 };
  const rooms = grips.flatMap(({ room }): Area[] => room ? [{ left: middle.x + room.left / scale, top: middle.y + room.top / scale, width: room.width / scale, height: room.height / scale }] : []);
  const turned = (areas: readonly Area[]) => {
    const points = areas.flatMap(({ left, top, width, height }) => [left, left + width].flatMap(x => [top, top + height].map(y => lies ? turnedPoint({ x, y }, lies.middle, lies.angle) : { x, y })));
    const xs = points.map(p => p.x), ys = points.map(p => p.y), left = Math.min(...xs), top = Math.min(...ys);
    return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
  };
  const own = turned([area]), all = turned([area, ...rooms]);
  return { ...all, height: Math.max(all.height, own.top + own.height + LABEL_PX / scale - all.top) };
}

/** The frame of what is chosen, before its turn (`lies`), with its grips laid around it. `free`: it is the frame of a photo being cropped. */
export function laidGrips(chosen: readonly OverlayShape[], area: Area, scale: number, { free = false }: { free?: boolean } = {}) {
  const lies = turnedBox(chosen), frame = lies?.area ?? area, turner = free ? undefined : turnGrip(chosen, area, scale);
  return { lies, frame, grips: layGrips([...gripsOf(chosen, area, scale, { free }), ...(turner ? [turner] : [])], frame, scale, lies) };
}
export type LaidGrips = ReturnType<typeof laidGrips>;
/**
 * The grips of what is chosen: one for each handle which the editor of the material shows of it (`SelectionBox`), those
 * first which lie over the others. `free`: each side moves by itself, also of a picture.
 */
export function gripsOf(chosen: readonly OverlayShape[], area: Area, scale: number, { free = false }: { free?: boolean } = {}): Grip[] {
  if (!chosen.length) return [];
  const only = chosen.length === 1 && !isInk(chosen[0]) && chosen[0].type !== "group" ? chosen[0] : undefined;
  const points = only && !free ? pointsOf(only, scale) : [];
  if (only && hasPointOnlySelection(only)) return points;
  const written = chosen.some(isInk), figures = new Set(figuresOf(chosen)), own = only ? [only] : chosen.filter(s => isInk(s) || figures.has(s));
  const frame = getSelectionResizeFrame(own, own);
  if (!frame) return points;
  const { visual: from } = frame, on = only ? { left: from.x, top: from.y, width: from.w, height: from.h } : area;
  const { visible, hitOnly } = fitResizeHandlesToFrame(getResizeHandleSet(only ? [only] : []), { x: 0, y: 0, w: on.width * scale, h: on.height * scale });
  const handles = [...CORNER_RESIZE_HANDLES, ...EDGE_RESIZE_HANDLES].filter(h => free || visible.includes(h)
    || (hitOnly.includes(h) && (h === "se" || only?.type === "text" || (only?.type === "arc" && Math.min(on.width, on.height) * scale >= SIDES_FROM_PX))));
  return [...points, ...handles.map((handle): Grip => {
    const at = place(handle, on), corner = isCornerResizeHandle(handle), box = pullBox(own, handle, frame, free);
    return { id: handle, kind: corner ? "corner" : "side", cursor: handle + "-resize", ...(corner && !free && !visible.includes(handle) && { hidden: true }),
      at: only ? turnedPoint(at, getShapeRotationPivot(only), getShapeRotation(only)) : at, drag: written && corner ? pullAll(at, on, box) : box };
  })];
}

/**
 * A picture alone keeps its proportions from a corner, and all else is as wide and as high as it is pulled. Shift says
 * the other of the two. A turned figure is pulled in its own direction, and what lies opposite stays where it is.
 */
function pullBox(own: OverlayShape[], handle: ResizeHandle, frame: SelectionResizeFrame, free: boolean): Grip["drag"] {
  const ids = new Set(own.map(s => s.id)), { visual: from } = frame, rotation = own.length === 1 ? getShapeRotation(own[0]) : 0;
  return ({ from: start, to, snap, shift = false, ctrl = false }) => {
    // The frame which cuts a picture is no picture. Each of its sides moves by itself.
    const { bounds, isRotated, ...keep } = resolveResizePointer({ shapes: free ? [] : own, handle, start, bounds: from, rotation }, to, { shiftKey: shift && !free, ctrlKey: ctrl });
    const held = isRotated ? undefined : snap?.size(bounds, handle, keep), next = held?.at ?? bounds;
    const sized = isRotated ? [resizeRotatedShapeToVisualBounds(own[0], frame, next, handle)] : resizeShapesToVisualBounds(own, frame, next, handle);
    return { guides: held?.guides, shapes: free ? sized : sized.map((shape, i) => hung(own[i], ids, next.w / from.w, next.h / from.h)(shape) ?? reshaped(own[i], shape)) };
  };
}
/**
 * With handwriting in it a choice becomes larger as a whole from a corner: a pen is as wide in every direction. There
 * Shift lets it be stretched, as at the corner of a picture.
 */
function pullAll(at: OverlayPoint, area: Area, stretch: Grip["drag"]): Grip["drag"] {
  const origin = { x: at.x === area.left ? area.left + area.width : area.left, y: at.y === area.top ? area.top + area.height : area.top };
  const dx = at.x - origin.x, dy = at.y - origin.y, length = dx * dx + dy * dy || 1;
  return pull => {
    if (pull.shift) return stretch({ ...pull, shift: false });
    const { from, to } = pull;
    return { origin, factor: Math.max(SMALLEST, 1 + ((to.x - from.x) * dx + (to.y - from.y) * dy) / length) };
  };
}

/** A label which hangs on a figure of the same drag keeps its place beside it, `ids` being all of them. */
const hung = ({ anchor }: OverlayShape, ids: ReadonlySet<string>, wider: number, higher: number) => (shape: OverlayShape): OverlayShape | undefined =>
  anchor?.type === "shape" && ids.has(anchor.shapeId) ? { ...shape, anchor: { ...anchor, dx: anchor.dx * wider, dy: anchor.dy * higher } } : undefined;
/** A shape after the drag. */
export function applyReshaping(shape: OverlayShape, change: Resizing, ids: ReadonlySet<string>): OverlayShape {
  if ("shapes" in change) return change.shapes.find(s => s.id === shape.id) ?? shape;
  if (shape.locked) return shape;
  const { factor, origin } = change, next = scaleFigure(shape, factor, origin);
  return hung(shape, ids, factor, factor)(next) ?? next;
}
/** What becomes of each of the shapes which are chosen, and of nothing else. */
export function afterReshaping(chosen: readonly OverlayShape[], change: Reshaping): (shape: OverlayShape) => OverlayShape {
  const ids = new Set(chosen.map(s => s.id));
  return shape => !ids.has(shape.id) ? shape : "turn" in change ? rotateShapesAround([shape], change.middle, change.turn)[0] : applyReshaping(shape, change, ids);
}
