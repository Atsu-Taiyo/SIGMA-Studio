import { normalizeOverlayGroups, removeShapes, type OverlayArcShape, type OverlayPoint, type OverlayShape } from "@/features/document";
import {
  getArcRadii, getShapeArrowheadPlan, getShapeBounds, isClosedPolyline, isInk, isSolidShape, normalizeLineKind, normalizePositiveAngle, resolveShapeAnchorPositions,
  shapePointTransform, trimPolylinePoints,
} from "@/features/drawing";
import { sketchLine, styledGeoPath } from "@/features/rendering/adapters/react";
import { getArrowheadMarkerSpec, overlayStrokeWidth } from "@/features/rendering/core";
import { getGeoPolygonPoints } from "../overlay-canvas/render-attrs";
import { createOverlayGroupId, createOverlayShapeId } from "../overlay-canvas/ids";
import { figureOutline, onLines, reshaped, type Figure } from "./figures";

/** What an eraser has left of a figure. */
export interface FigureRest {
  /** The figure where it was drawn when the eraser came. */
  figure: Figure;
  /** The figure without its line, for its surface and its letters. */
  base?: OverlayShape;
  pieces: OverlayShape[];
  /** It went as a whole, and what is written on it goes along. */
  whole?: boolean;
}
export interface FigureCut {
  /** The eraser was at these places. Tells whether more of the figure has gone. */
  rub(places: readonly OverlayPoint[], radius: number): boolean;
  rest(): FigureRest;
}

/** The eraser of whole strokes: a figure goes as soon as its line is touched, which is where the other eraser would cut it. A solid has only edges to touch. */
export function takeFigure(figure: Figure): FigureCut | undefined {
  const line = cutFigure(figure), edges = line ? undefined : figureOutline(figure);
  let gone = false;
  return (line || edges) && {
    rub: (places, radius) => !gone && (gone = line ? line.rub(places, radius) : places.some(place => onLines(figure, place, radius + widthOf(figure) / 2, edges))),
    rest: () => gone ? { figure, pieces: [], whole: true } : { figure, pieces: [figure] },
  };
}
/** How thick the line of a figure is drawn. */
const widthOf = ({ props }: Figure) => overlayStrokeWidth((props as Lined["props"]).size, (props as Lined["props"]).strokeScale);

type Lined = Extract<Figure, { type: "geo" | "arc" | "arrow" | "line" }>;
/** A place on a line: on its step `i`, the share `t` of the way along it. */
interface Place { i: number; t: number }
/** The line of a figure in short straight steps on the page, and what the part of it between two places is kept as. */
interface Track { points: OverlayPoint[]; closed?: boolean; part(from: Place, to: Place): Piece }
type Piece = { type: "arc" | "arrow" | "line"; x: number; y: number; rotation?: number; flipX?: boolean; flipY?: boolean; props: object };

/** What is left between two rubbed places can be a speck. It goes as well, as with ink. */
const SPECK = 2;
/** How far a step may lie from the curve it stands for. */
const FINE = .06;
/** A line with more points than this has no grips on them, neither here nor in the editor of the material. */
const MOST_POINTS = 12;

const between = (a: OverlayPoint, b: OverlayPoint, t = .5): OverlayPoint => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const length = (a: OverlayPoint, b: OverlayPoint) => Math.hypot(b.x - a.x, b.y - a.y);
const near = (value: number) => Math.round(value * 100) / 100;
/** How many straight steps a curve of this radius takes. */
const stepsOf = (radius: number, angle: number, fine = FINE) => Math.max(2, Math.ceil(angle / (2 * Math.acos(Math.max(.5, 1 - fine / Math.max(radius, 1))))));
const round = (middle: OverlayPoint, rx: number, ry: number, from: number, sweep: number, steps: number) => Array.from({ length: steps + 1 }, (_, i) => {
  const angle = from + sweep * i / steps;
  return { x: middle.x + rx * Math.cos(angle), y: middle.y + ry * Math.sin(angle) };
});

/**
 * The eraser which takes only what it goes over. The line of the figure is cut, and what is left of it is kept as
 * figures there are already: lines, arrows and arcs. A surface has no line to cut, and letters belong to the whole
 * figure. Both stay with the figure itself, which only loses its line.
 */
export function cutFigure(figure: Figure): FigureCut | undefined {
  const track = isLined(figure) ? trackOf(figure) : undefined;
  if (!track || !isLined(figure)) return;
  const { points, closed } = track, along = [0];
  for (let i = 1; i < points.length; i++) along.push(along[i - 1] + length(points[i - 1], points[i]));
  const whole = along[along.length - 1], width = widthOf(figure), heads = headsOf(figure, width);
  if (!(whole > 0)) return;
  const xs = points.map(p => p.x), ys = points.map(p => p.y), [left0, top, right, bottom] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const place = (at: number): Place => {
    const rounds = at > whole ? 1 : 0, on = at - rounds * whole;
    let i = 1;
    while (i < along.length - 1 && along[i] < on) i++;
    return { i: i + rounds * (along.length - 1), t: along[i] > along[i - 1] ? Math.min(1, (on - along[i - 1]) / (along[i] - along[i - 1])) : 0 };
  };
  /** What is left, from one place on the line to another. Undefined until the eraser touches it: a closed line has no ends. */
  let left: { from: number; to: number; id: string }[] | undefined;

  const gapsAt = (point: OverlayPoint, radius: number) => {
    const gaps: [from: number, to: number][] = [], near = radius + width / 2;
    if (point.x < left0 - near || point.x > right + near || point.y < top - near || point.y > bottom + near) return gaps;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i], step = along[i] - along[i - 1];
      if (!step) continue;
      const dx = (b.x - a.x) / step, dy = (b.y - a.y) / step, t = (point.x - a.x) * dx + (point.y - a.y) * dy;
      // How far the eraser stays outside the edge of the line. Beside it only a part of the eraser touches.
      const outside = Math.max(0, Math.abs((point.x - a.x) * dy - (point.y - a.y) * dx) - width / 2);
      const reach = outside < radius ? Math.sqrt(radius * radius - outside * outside) : 0;
      const from = along[i - 1] + Math.max(0, t - reach), to = along[i - 1] + Math.min(step, t + reach);
      if (to <= from) continue;
      const last = gaps[gaps.length - 1];
      if (last && from - last[1] < .001) last[1] = to; else gaps.push([from, to]);
    }
    return gaps;
  };
  const leaveOut = (from: number, to: number) => {
    let changed = false;
    left = left!.flatMap(span => {
      if (to <= span.from || from >= span.to) return [span];
      changed = true;
      const before = from - span.from >= SPECK ? [{ ...span, to: from }] : [];
      return [...before, ...(span.to - to >= SPECK ? [{ from: to, to: span.to, id: before.length ? createOverlayShapeId() : span.id }] : [])];
    });
    return changed;
  };

  const surface = hasSurface(figure), groupId = surface && !figure.parentId ? createOverlayGroupId() : undefined;
  const base = surface ? { ...figure, ...(groupId && { groupId }), props: { ...figure.props, strokeOpacity: 0 } } as OverlayShape : undefined;
  const { parentId, stackLayer, locked, hidden, opacity, anchor } = figure;
  const shared = Object.fromEntries(Object.entries({ parentId, groupId, stackLayer, locked, hidden, opacity, anchor }).filter(([, value]) => value !== undefined));
  return {
    rub(places, radius) {
      let changed = false;
      for (let [from, to] of places.flatMap(place => gapsAt(place, radius))) {
        if (!left) {
          left = [closed ? { from: to, to: from + whole, id: createOverlayShapeId() } : { from: 0, to: whole, id: createOverlayShapeId() }];
          if (closed) { left = left.filter(span => span.to - span.from >= SPECK); changed = true; continue; }
        }
        // A head stands on the end of the line. It goes as soon as the line under it is touched.
        if (heads.start && left[0]?.from === 0 && from < heads.start) from = 0;
        if (heads.end && left[left.length - 1]?.to === whole && to > whole - heads.end) to = whole;
        changed = leaveOut(from, to) || changed;
        if (closed) changed = leaveOut(from + whole, to + whole) || changed;
      }
      return changed;
    },
    rest() {
      if (!left) return { figure, pieces: [figure] };
      return { figure, ...(base && { base }), pieces: left.map(({ from, to, id }) => {
        const { props, ...at } = track.part(place(from), place(to));
        return reshaped(figure, { id, ...shared, ...at, props: { ...props, ...endsOf(figure, !closed && from === 0, !closed && to === whole) } } as OverlayShape);
      }) };
    },
  };
}

/** A figure whose line can be cut. The edges of a solid stay together, and a line without a color is not there to be rubbed. */
function isLined(figure: Figure): figure is Lined {
  if (figure.type === "geo" ? isSolidShape(figure) : !["arc", "arrow", "line"].includes(figure.type)) return false;
  return (figure as Lined).props.strokeOpacity !== 0;
}
/** Whether something besides the line is drawn: a filled surface, or letters which hang on the line. */
function hasSurface(figure: Lined): boolean {
  if ("label" in figure.props && figure.props.label) return true;
  if (figure.type === "geo") return figure.props.fill === "solid";
  if (figure.type === "arc") return figure.props.kind === "sector" && figure.props.fill !== "none";
  return figure.type === "line" && figure.props.fill === "solid" && isClosedPolyline(figure.props.kind, figure.props.points, figure.props.closed);
}

/** How far from each end the line lies under a head. */
function headsOf(figure: Lined, width: number) {
  if (figure.type === "geo" || (figure.type === "arc" && figure.props.kind === "sector")) return { start: 0, end: 0 };
  const { arrowheadStart, arrowheadEnd, arrowheadScale } = figure.props;
  const reach = (head: typeof arrowheadStart) => (getArrowheadMarkerSpec(head, arrowheadScale)?.tipX ?? 0) * width;
  return { start: reach(arrowheadStart), end: reach(arrowheadEnd) };
}
/** What is on the ends of the line stays on the pieces which have these ends. */
function endsOf(figure: Lined, first: boolean, last: boolean) {
  if (figure.type === "geo" || (figure.type === "arc" && figure.props.kind === "sector")) return {};
  const { arrowheadStart, arrowheadEnd, arrowheadScale } = figure.props, joined = figure.type === "arc" ? {} : figure.props;
  const kept = { ...(first && { arrowheadStart, startConnection: "startConnection" in joined ? joined.startConnection : undefined }),
    ...(last && { arrowheadEnd, endConnection: "endConnection" in joined ? joined.endConnection : undefined }), ...((first || last) && { arrowheadScale }) };
  return { ...(figure.type === "arrow" && { arrowheadEnd: "none" }), ...Object.fromEntries(Object.entries(kept).filter(([, value]) => value !== undefined)) };
}
/** The pen of the line. */
function penOf({ props }: Lined) {
  const { color, strokeOpacity, strokeScale, dash, dashPattern, size } = props, roughness = "roughness" in props ? props.roughness : undefined;
  return Object.fromEntries(Object.entries({ color, strokeOpacity, strokeScale, dash, dashPattern, size, roughness }).filter(([, value]) => value !== undefined));
}
const lineOf = (figure: Lined) => ({ ...penOf(figure), ...("hitTestMode" in figure.props && figure.props.hitTestMode && { hitTestMode: figure.props.hitTestMode }) });

function trackOf(figure: Lined): Track {
  const turn = shapePointTransform(figure), at = (p: OverlayPoint) => turn({ x: figure.x + p.x, y: figure.y + p.y }), hand = handDrawn(figure);
  if (hand) return straight(figure, hand.points.map(at), { closed: hand.closed, smooth: true });
  if (figure.type === "arrow") return straight(figure, [figure.props.start, figure.props.end].map(at));
  if (figure.type === "line") {
    const { points, kind, closed } = figure.props;
    if (normalizeLineKind(kind) !== "polyline") return curve(figure, points.map(at));
    return straight(figure, points.map(at), { closed: isClosedPolyline(kind, points, closed) });
  }
  if (figure.type === "arc") {
    const { rx, ry } = getArcRadii(figure), { startAngle, endAngle, kind } = figure.props;
    const sweep = normalizePositiveAngle(endAngle - startAngle) || Math.PI * 2;
    if (kind !== "sector") return arc(figure, rx, ry, startAngle, sweep);
    const middle = { x: rx, y: ry };
    return straight(figure, [middle, ...round(middle, rx, ry, startAngle, sweep, stepsOf(Math.max(rx, ry), sweep))].map(at), { closed: true });
  }
  if (figure.props.geo === "ellipse") return arc(figure, figure.props.w / 2, figure.props.h / 2, 0, Math.PI * 2);
  const { points, smooth } = cornersOf(figure);
  return straight(figure, points.map(at), { closed: true, smooth });
}

/** How far a line may lie from the one drawn by hand. Its wobble has no exact place. */
const HAND = .15;
/**
 * The very line of a figure in the look of a hand. The wobble is drawn from the figure as a whole: drawn anew for a
 * piece, what is left would jump. Each part of the line ends in a corner, and a corner is held by the same point twice.
 */
function handDrawn(figure: Lined): { points: OverlayPoint[]; closed: boolean } | undefined {
  if (figure.type === "arc" || !figure.props.roughness) return;
  let path: string | undefined, closed = true, ends: readonly OverlayPoint[] = [];
  if (figure.type === "geo") path = styledGeoPath(figure);
  else {
    const points = figure.type === "arrow" ? [figure.props.start, figure.props.end] : figure.props.points, plan = getShapeArrowheadPlan(figure);
    closed = figure.type === "line" && isClosedPolyline(figure.props.kind, points, figure.props.closed);
    path = sketchLine(figure, closed ? points : trimPolylinePoints(points, plan.start.trimPx, plan.end.trimPx), closed);
    // Under a head the line goes on to its end.
    if (!closed) ends = [points[0], points[points.length - 1]];
  }
  const parts = Array.from(path?.matchAll(/([A-Z])([^A-Z]*)/g) ?? [], ([, command, rest]) => ({ command, n: rest.match(/-?[\d.]+(?:e-?\d+)?/g)?.map(Number) ?? [] }));
  if (parts[0]?.command !== "M" || parts.slice(1).some(({ command }) => command !== "C" && command !== "Z")) return;
  let from: OverlayPoint = { x: parts[0].n[0], y: parts[0].n[1] };
  const points = [...ends.slice(0, 1), from, from];
  for (const { n } of parts.slice(1)) {
    if (!n.length) continue;
    const [a, b, c, d] = [from, { x: n[0], y: n[1] }, { x: n[2], y: n[3] }, { x: n[4], y: n[5] }];
    const count = Math.max(1, Math.ceil(Math.sqrt(bent([a, b, c, d]) * 6 / 8 / HAND)));
    for (let i = 1; i <= count; i++) {
      const t = i / count, [p, q, r] = [between(a, b, t), between(b, c, t), between(c, d, t)];
      points.push(between(between(p, q, t), between(q, r, t), t));
    }
    points.push(d);
    from = d;
  }
  // A closed line comes back to where it started, which is a corner as well.
  return { points: closed ? points.slice(1, -1) : [...points, ...ends.slice(1)], closed };
}

/** The corners of a box or a polygon, just as they are drawn: a little inside its frame. */
function cornersOf(figure: Extract<Lined, { type: "geo" }>): { points: OverlayPoint[]; smooth?: boolean } {
  const { w, h, geo, radius = 0, roundedDiamond, apexX, headLengthRatio, shaftRatio, polygonSides } = figure.props;
  if (geo === "triangle" || geo === "diamond" || geo === "pentagon" || geo === "regularPolygon" || geo === "blockArrow") {
    const points = getGeoPolygonPoints(geo, w, h, apexX, headLengthRatio, shaftRatio, polygonSides).split(" ").map(pair => { const [x, y] = pair.split(",").map(Number); return { x, y }; });
    if (geo !== "diamond" || !roundedDiamond) return { points };
    const share = Math.min(.4, 12 / Math.hypot(w / 2 - 1, h / 2 - 1));
    return { smooth: true, points: points.flatMap((corner, i) => {
      const from = between(corner, points[(i + 3) % 4], share), to = between(corner, points[(i + 1) % 4], share);
      return Array.from({ length: 9 }, (_, k) => quadratic({ from, control: corner, to }, k / 8));
    }) };
  }
  const right = 1 + Math.max(1, w - 2), bottom = 1 + Math.max(1, h - 2), r = Math.max(0, Math.min(radius, w / 2 - 1, h / 2 - 1));
  if (!r) return { points: [{ x: 1, y: 1 }, { x: right, y: 1 }, { x: right, y: bottom }, { x: 1, y: bottom }] };
  return { smooth: true, points: [[1 + r, 1 + r, 2], [right - r, 1 + r, 3], [right - r, bottom - r, 0], [1 + r, bottom - r, 1]]
    .flatMap(([x, y, quarter]) => round({ x, y }, r, r, quarter * Math.PI / 2, Math.PI / 2, stepsOf(r, Math.PI / 2))) };
}

function kept(points: readonly OverlayPoint[]) {
  const x = Math.min(...points.map(p => p.x)), y = Math.min(...points.map(p => p.y));
  return { x: near(x), y: near(y), rotation: 0, points: points.map(p => ({ x: near(p.x - near(x)), y: near(p.y - near(y)) })) };
}
/** From corner to corner. `smooth`: the corners are the points of a curve which is drawn through them. */
function straight(figure: Lined, corners: readonly OverlayPoint[], { closed, smooth }: { closed?: boolean; smooth?: boolean } = {}): Track {
  const points = closed ? [...corners, corners[0]] : corners.slice(), steps = points.length - 1;
  const on = ({ i, t }: Place) => between(points[(i - 1) % steps], points[(i - 1) % steps + 1], t);
  return { points, closed, part(from, to) {
    const own = [on(from)];
    for (let i = from.i; i < to.i; i++) if ((smooth && own.length > 1) || length(own[own.length - 1], points[(i - 1) % steps + 1]) > .01) own.push(points[(i - 1) % steps + 1]);
    if (length(own[own.length - 1], on(to)) > .01) own.push(on(to));
    const { points: local, ...at } = kept(own);
    if (figure.type === "arrow" && !smooth) return { type: "arrow", ...at, props: { ...penOf(figure), start: local[0], end: local[local.length - 1], fill: "none", labelColor: figure.props.labelColor } };
    return { type: "line", ...at, props: { ...lineOf(figure), kind: smooth && local.length > 2 ? "freehand" : "polyline", points: local, closed: false, fill: "none" } };
  } };
}

/** A part of a circle or an ellipse is an arc of the same one, turned the same way. */
function arc(figure: Lined, rx: number, ry: number, start: number, sweep: number): Track {
  const turn = shapePointTransform(figure), steps = Math.min(360, stepsOf(Math.max(rx, ry), sweep)), { rotation, flipX, flipY } = figure;
  const middle = turn({ x: figure.x + rx, y: figure.y + ry });
  return { points: round({ x: figure.x + rx, y: figure.y + ry }, rx, ry, start, sweep, steps).map(turn), closed: figure.type === "geo", part(from, to) {
    const [startAngle, endAngle] = [from, to].map(({ i, t }) => normalizePositiveAngle(start + sweep * (i - 1 + t) / steps));
    const piece: OverlayArcShape = { id: "", type: "arc", x: 0, y: 0, ...(rotation && { rotation }), ...(flipX && { flipX }), ...(flipY && { flipY }),
      props: { ...penOf(figure) as Pick<OverlayArcShape["props"], "color" | "dash" | "size">, kind: "arc", r: Math.max(rx, ry), ...(rx !== ry && { rx, ry }), startAngle, endAngle, fill: "none" } };
    // It turns about the middle of what is drawn of it, which is not the middle of the whole circle.
    const off = shapePointTransform(piece)({ x: rx, y: ry }), { id: _id, ...own } = piece;
    void _id;
    return { ...own, x: near(middle.x - off.x), y: near(middle.y - off.y) };
  } };
}

/** One of the bends a curve is drawn with. Without a control it is straight. */
interface Bend { from: OverlayPoint; control?: OverlayPoint; to: OverlayPoint }
const quadratic = ({ from, control, to }: Bend, t: number) => control ? between(between(from, control, t), between(control, to, t), t) : between(from, to, t);
/** How `getLineSvgPath` draws a line which is not straight. */
function bendsOf(points: readonly OverlayPoint[]): Bend[] {
  const last = points.length - 1;
  if (last < 2) return [{ from: points[0], to: points[last] }];
  if (last === 2) return [{ from: points[0], control: points[1], to: points[2] }];
  const bends: Bend[] = [];
  for (let i = 1, from = points[0]; i < last; i++) { const to = between(points[i], points[i + 1]); bends.push({ from, control: points[i], to }); from = to; }
  return [...bends, { from: bends[bends.length - 1].to, to: points[last] }];
}
/** The same curve, held by twice as many points. */
function finer(points: readonly OverlayPoint[]): OverlayPoint[] {
  return [points[0], ...bendsOf(points).flatMap(({ from, control, to }) => control ? [between(from, control), between(control, to)] : [between(from, to), to])];
}
/** How far a curve bends away from the line between its points. A piece of it starts within a thirtieth of this. */
const bent = (points: readonly OverlayPoint[]) => Math.max(...points.slice(2).map((p, i) => Math.hypot(points[i].x - 2 * points[i + 1].x + p.x, points[i].y - 2 * points[i + 1].y + p.y)));
const BENT = 3;

function curve(figure: Extract<Lined, { type: "line" }>, drawn: OverlayPoint[]): Track {
  let points = drawn.length > 1 ? drawn : [drawn[0], drawn[0]];
  // The points of a curve lie as far apart as the hand put them. A piece can only start between points close together.
  while (points.length > 3 && points.length < 600 && bent(points) > BENT) points = finer(points);
  const bends = bendsOf(points), steps = bends.flatMap(({ from, control, to }, k) => {
    const count = control ? Math.max(1, Math.ceil(Math.sqrt(bent([from, control, to]) / 4 / FINE))) : 1;
    return Array.from({ length: count }, (_, i) => ({ k, from: i / count, share: 1 / count }));
  });
  return { points: [points[0], ...steps.map(({ k, from, share }) => quadratic(bends[k], from + share))], part(start, end) {
    const [a, b] = [start, end].map(({ i, t }) => ({ k: steps[i - 1].k, t: steps[i - 1].from + steps[i - 1].share * t }));
    const own = [quadratic(bends[a.k], a.t)];
    for (let k = a.k; k <= b.k; k++) {
      const { from, control, to } = bends[k];
      if (!control) continue;
      // The control of the part of this bend which is left.
      const [first, last] = [k === a.k ? a.t : 0, k === b.k ? b.t : 1];
      own.push(between(between(from, control, last), between(control, to, last), first));
    }
    const { points: local, ...at } = kept([...own, quadratic(bends[b.k], b.t)]);
    return { type: "line", ...at, props: { ...lineOf(figure), kind: local.length > MOST_POINTS ? "freehand" : figure.props.kind, points: local, closed: false, fill: "none" } };
  } };
}

/**
 * The pieces in the place of their figures. What hangs on a figure which was cut (labels, and the handwriting on it)
 * stays where it is, and goes on hanging on the largest of its pieces, or on nothing when there is none.
 */
export function withPieces(all: readonly OverlayShape[], cuts: readonly FigureRest[]): OverlayShape[] {
  const byId = new Map(cuts.map(cut => [cut.figure.id, cut]));
  const owner = (id: string | undefined) => {
    const cut = id === undefined ? undefined : byId.get(id);
    return cut && !cut.base ? { figure: cut.figure, main: mainPiece(cut) } : undefined;
  };
  const next = removeShapes(all.slice(), cuts.filter(cut => cut.whole).map(cut => cut.figure.id)).flatMap((shape): OverlayShape[] => {
    const cut = byId.get(shape.id);
    if (cut) return [...(cut.base ? [cut.base] : []), ...cut.pieces];
    const pin = isInk(shape) ? shape.props.ink.pin : undefined, under = owner(pin?.type === "figure" ? pin.shapeId : undefined);
    if (isInk(shape) && under) {
      const pin = under.main && { type: "figure" as const, shapeId: under.main.id, ...shareOf(under.main, shape) };
      return [{ ...shape, props: { ...shape.props, ink: { ...shape.props.ink, pin } } }];
    }
    const beside = owner(shape.anchor?.type === "shape" ? shape.anchor.shapeId : undefined);
    if (beside) {
      const { x, y } = resolveShapeAnchorPositions([beside.figure, shape])[1];
      if (beside.main) return [{ ...shape, x, y, anchor: { type: "shape", shapeId: beside.main.id, dx: x - beside.main.x, dy: y - beside.main.y } }];
      const free = { ...shape, x, y };
      delete free.anchor;
      return [free];
    }
    if (shape.type !== "arrow" && shape.type !== "line") return [shape];
    const { startConnection, endConnection } = shape.props;
    if (!owner(startConnection?.shapeId) && !owner(endConnection?.shapeId)) return [shape];
    const props = { ...shape.props };
    if (owner(startConnection?.shapeId)) delete props.startConnection;
    if (owner(endConnection?.shapeId)) delete props.endConnection;
    return [{ ...shape, props } as OverlayShape];
  });
  return next.some(shape => shape.groupId) ? normalizeOverlayGroups(next) : next;
}
/** The largest piece is the rest of the figure, for what belongs to it. */
export function mainPiece({ pieces }: FigureRest): OverlayShape | undefined {
  const size = (shape: OverlayShape) => { const { w, h } = getShapeBounds(shape); return w + h; };
  return pieces.length ? pieces.reduce((a, b) => size(b) > size(a) ? b : a) : undefined;
}
/** Where a point lies in the box of a figure as the page draws it, turned with the figure. */
export function shareOf(shape: OverlayShape, point: OverlayPoint) {
  const { x, y, w, h } = getShapeBounds(shape), turn = shapePointTransform(shape);
  const corners = [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }].map(turn);
  const left = Math.min(...corners.map(p => p.x)), top = Math.min(...corners.map(p => p.y));
  return { rx: (point.x - left) / (Math.max(...corners.map(p => p.x)) - left), ry: (point.y - top) / (Math.max(...corners.map(p => p.y)) - top) };
}
