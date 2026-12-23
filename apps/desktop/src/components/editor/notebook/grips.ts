import type { OverlayPoint, OverlayShape } from "@/features/document";
import {
  CORNER_RESIZE_HANDLES, EDGE_RESIZE_HANDLES, getResizeHandleSet, getShapeRotation, getShapeSelectionBounds, isCornerResizeHandle, isInk,
  resizeBounds, resizeShapesToBounds, updateShapePoint, type PointHandle, type ResizeHandle,
} from "@/features/drawing";
import { reshaped, scaleFigure, type Area } from "./figures";

/** What is dragged with a grip: one figure in a new shape, or all that is chosen in a new size. */
export type Reshaping = { shape: OverlayShape } | { factor: number; origin: OverlayPoint };
export interface Grip { id: string; at: OverlayPoint; kind: "corner" | "side" | "point"; cursor?: string; drag(to: OverlayPoint): Reshaping }
/** A grip beside what is chosen: where its dot is shown, and from there to the middle of its room, on the screen. */
export interface LaidGrip extends Grip { dot: OverlayPoint; room: OverlayPoint }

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

/** The short side of something on the screen, which decides how many grips it has. */
type Room = (width: number, height: number) => number;
const place = (handle: ResizeHandle, { left, top, width, height }: Area): OverlayPoint => ({
  x: handle.includes("w") ? left : handle.includes("e") ? left + width : left + width / 2,
  y: handle.includes("n") ? top : handle.includes("s") ? top + height : top + height / 2,
});
const cursor = (handle: ResizeHandle) => handle + "-resize";

/** The ends and the corners of a line, and the tip of a triangle: moved by themselves. */
function pointsOf(shape: OverlayShape): { handle: PointHandle; at: OverlayPoint }[] {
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
  return [];
}
const isLine = (shape: OverlayShape) => shape.type === "arrow" || (shape.type === "line" && !isInk(shape));

/**
 * The edges of one figure, each moved by itself in the figure's own direction, also when it is turned: the frame of a
 * photo being cropped.
 */
function edgesOf(shape: OverlayShape, room: Room): Grip[] {
  const box = getShapeSelectionBounds(shape), angle = getShapeRotation(shape);
  const middle = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  const turn = (p: OverlayPoint, by: number) => {
    const dx = p.x - middle.x, dy = p.y - middle.y;
    return { x: middle.x + dx * Math.cos(by) - dy * Math.sin(by), y: middle.y + dx * Math.sin(by) + dy * Math.cos(by) };
  };
  const own = { left: box.x, top: box.y, width: box.w, height: box.h };
  return [...CORNER_RESIZE_HANDLES, ...(room(box.w, box.h) >= SIDES_FROM_PX / 2 ? EDGE_RESIZE_HANDLES : [])].map((handle): Grip => {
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

/** Which corner or side of the frame a grip is, as steps from the middle. */
const towards = ({ id, kind }: Grip): OverlayPoint => kind === "point" ? { x: 0, y: 0 }
  : { x: Number(id.includes("e")) - Number(id.includes("w")), y: Number(id.includes("s")) - Number(id.includes("n")) };
/** The ends of a line before the points between them, and a corner before a side. */
const rank = (grip: Grip, points: number) => grip.kind === "point" ? (["point-0", "point-" + (points - 1)].includes(grip.id) ? 0 : 1)
  : 2 + ["se", "nw", "ne", "sw", "e", "s", "w", "n"].indexOf(grip.id);

/**
 * The dots of the grips, and the room in which a finger takes hold of each. No two rooms share any place, and what is
 * chosen stays free between them, to be moved: beside a small figure the dots move apart and the rooms lie further out.
 * Where there is no room left for a grip it is not offered; closer up it is there again. `fixed`: the dots lie on the
 * edges of a photo and stay there. `all`: nothing is left out, while one of them is being dragged.
 */
export function layGrips(grips: readonly Grip[], area: Area, scale: number, { fixed = false, all = false } = {}): LaidGrip[] {
  const middle = { x: area.left + area.width / 2, y: area.top + area.height / 2 };
  const half = { x: area.width * scale / 2, y: area.height * scale / 2 }, longer = Math.max(half.x, half.y);
  const points = grips.filter(g => g.kind === "point").length, line = points === grips.length;
  /** A short line grows along itself. A small box gets a frame which has room inside. */
  const grown = (axis: "x" | "y") => fixed || !half[axis] ? 1 : Math.max(1, REACH_PX / (line ? longer : half[axis]));
  /** How much of a room lies towards the middle from a dot at this distance. It never goes beyond the middle. */
  const inner = (distance: number) => Math.min(distance, Math.max(INSIDE_PX, Math.min(REACH_PX, distance - REACH_PX)));
  const outwards = (at: number) => Math.sign(at) * (REACH_PX - inner(Math.abs(at)));
  const laid = grips.map((grip): LaidGrip => {
    const to = towards(grip), corner = grip.kind !== "point" && !fixed;
    const at = corner ? { x: to.x * Math.max(half.x, REACH_PX), y: to.y * Math.max(half.y, REACH_PX) }
      : { x: (grip.at.x - middle.x) * scale * grown("x"), y: (grip.at.y - middle.y) * scale * grown("y") };
    const flat = Math.abs(at.x) >= Math.abs(at.y);
    // Only where the whole figure is small a point has to keep away from its middle.
    const room = corner ? { x: outwards(at.x), y: outwards(at.y) } : longer >= FINGER_PX ? { x: 0, y: 0 }
      : { x: flat ? outwards(at.x) : 0, y: flat ? 0 : outwards(at.y) };
    return { ...grip, dot: { x: middle.x + at.x / scale, y: middle.y + at.y / scale }, room };
  });
  if (all) return laid;
  const center = ({ dot, room }: LaidGrip) => ({ x: dot.x * scale + room.x, y: dot.y * scale + room.y });
  const kept: LaidGrip[] = [];
  for (const grip of laid.sort((a, b) => rank(a, points) - rank(b, points))) {
    const own = center(grip);
    if (kept.every(other => { const taken = center(other); return Math.max(Math.abs(own.x - taken.x), Math.abs(own.y - taken.y)) >= FINGER_PX - .01; })) kept.push(grip);
  }
  return kept;
}
/** The frame around what is chosen, `room` outside it. A flat line and a small figure have to be wide enough to be taken hold of. */
export function frameOf(area: Area, scale: number, room = FRAME_ROOM): Area {
  const width = Math.max(area.width, FINGER_PX / scale) + 2 * room, height = Math.max(area.height, FINGER_PX / scale) + 2 * room;
  return { left: area.left - (width - area.width) / 2, top: area.top - (height - area.height) / 2, width, height };
}
/** What is chosen with the rooms of its grips around it, which nothing else may cover. */
export function gripRoom(grips: readonly LaidGrip[], area: Area, scale: number): Area {
  const xs = grips.flatMap(({ dot, room }) => [-REACH_PX, REACH_PX].map(by => dot.x + (room.x + by) / scale));
  const ys = grips.flatMap(({ dot, room }) => [-REACH_PX, REACH_PX].map(by => dot.y + (room.y + by) / scale));
  const left = Math.min(area.left, ...xs), top = Math.min(area.top, ...ys);
  return { left, top, width: Math.max(area.left + area.width, ...xs) - left, height: Math.max(area.top + area.height, ...ys) - top };
}

/** `kept`: the grips there were when a drag began. They stay, whatever size the figure has by now. */
export function gripsOf(chosen: readonly OverlayShape[], area: Area, scale: number, { free = false, kept }: { free?: boolean; kept?: readonly string[] } = {}): Grip[] {
  const grips = offer(chosen, area, (width, height) => kept ? Infinity : Math.min(width, height) * scale, free);
  return kept ? grips.filter(grip => kept.includes(grip.id)) : grips;
}
function offer(chosen: readonly OverlayShape[], area: Area, room: Room, free: boolean): Grip[] {
  const only = chosen.length === 1 && !isInk(chosen[0]) ? chosen[0] : undefined;
  if (only && free) return edgesOf(only, room);
  const points = only ? pointsOf(only).map(({ handle, at }, i): Grip => ({ id: "point-" + i, at, kind: "point",
    drag: to => ({ shape: reshaped(only, updateShapePoint(only, handle, to)) }) })) : [];
  if (only && isLine(only) && points.length) return points;
  const short = room(area.width, area.height);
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
export function applyReshaping(shape: OverlayShape, change: Reshaping, ids: ReadonlySet<string>): OverlayShape {
  if ("shape" in change) return change.shape.id === shape.id ? change.shape : shape;
  const { factor, origin } = change, next = scaleFigure(shape, factor, origin), { anchor } = shape;
  return anchor?.type === "shape" && ids.has(anchor.shapeId) ? { ...next, anchor: { ...anchor, dx: anchor.dx * factor, dy: anchor.dy * factor } } : next;
}
