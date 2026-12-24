import { formatOverlayTextBlocks, removeShapes, type OverlayPoint, type OverlayShape, type OverlayTextSize, type SigmaDocument } from "@/features/document";
import { containsPoint, expandShapeIdsWithGroupMembers, getArcRadii, getLocalGeoPolygonPoints, getRotatedShapeVisualBounds, getSelectionRotationPivot, getShapeSelectionBounds, getSolidPoints, getSolidTopology, hitTestShape, isInk, isOverlayRichTextShape, isSolidShape, moveShape, normalizeLineKind, resizeShapesToBounds, scaleInk, setSolidSize, shapePointTransform, strokeBounds, type InkLine } from "@/features/drawing";
import { intersectSegments } from "@/lib/graph-fill";
import { foldInkOverlay, inkShapes, withBodyShapes, withInkShapes } from "@/lib/notebook-ink";
import { lassoHits } from "./lasso";

/** Whatever lies on the paper besides the ink: a shape, a graph, a table, a picture. */
export type Figure = Exclude<OverlayShape, InkLine>;
/** Whether the pencil can take it. The page of a PDF under the notes is locked, and a group is its members. */
export const isFigure = (shape: OverlayShape): shape is Figure =>
  !isInk(shape) && !shape.locked && !shape.hidden && shape.type !== "group";
/** A figure of lines. The eraser takes these as a whole; a table, a text or a picture is only taken by choosing it. */
export const isDrawn = (shape: OverlayShape): shape is Extract<Figure, { type: "geo" | "arc" | "arrow" | "line" | "graph2dShape" }> =>
  isFigure(shape) && ["geo", "arc", "arrow", "line", "graph2dShape"].includes(shape.type);

export interface Area { left: number; top: number; width: number; height: number }
export const figureArea = (shape: OverlayShape): Area => {
  const { x, y, w, h } = getRotatedShapeVisualBounds(shape);
  return { left: x, top: y, width: w, height: h };
};
export function joinAreas(areas: readonly Area[]): Area | undefined {
  if (!areas.length) return;
  const left = Math.min(...areas.map(a => a.left)), top = Math.min(...areas.map(a => a.top));
  return { left, top, width: Math.max(...areas.map(a => a.left + a.width)) - left, height: Math.max(...areas.map(a => a.top + a.height)) - top };
}
/** What all of them take on the paper, handwriting as wide as it is drawn. */
export function shapesArea(shapes: readonly OverlayShape[]): Area | undefined {
  const ink = shapes.filter(isInk);
  return joinAreas([...(ink.length ? [strokeBounds(ink)] : []), ...shapes.filter(s => !isInk(s) && s.type !== "group").map(figureArea)]);
}
/**
 * What figures turn about, as in the editor of the material: one about its own middle, several about the middle of the
 * frame around them. Handwriting is never one thing, so with it that is the middle of the frame around all (`area`).
 */
export const turningMiddle = (figures: readonly OverlayShape[], all: readonly OverlayShape[], area?: Area): OverlayPoint | null =>
  area ? { x: area.left + area.width / 2, y: area.top + area.height / 2 } : getSelectionRotationPivot(figures, all);

const ROUND = 32;
const round = (rx: number, ry: number, from = 0, to = Math.PI * 2) => {
  const sweep = to > from ? to - from : to - from + Math.PI * 2;
  return Array.from({ length: ROUND + 1 }, (_, i) => {
    const angle = from + sweep * i / ROUND;
    return { x: rx + rx * Math.cos(angle), y: ry + ry * Math.sin(angle) };
  });
};
const closed = (points: OverlayPoint[]) => [...points, points[0]];

/** The lines a figure is made of, where they are seen. A figure with a surface (a picture, a table, a graph) has none. */
export function figureLines(shape: OverlayShape): OverlayPoint[][] | undefined {
  const at = shapePointTransform(shape);
  const lines = localLines(shape);
  return lines?.map(line => line.map(p => at({ x: shape.x + p.x, y: shape.y + p.y })));
}
function localLines(shape: OverlayShape): OverlayPoint[][] | undefined {
  if (shape.type === "arrow") return [[shape.props.start, shape.props.end]];
  if (shape.type === "line") {
    // A curve is drawn close to its points. That is close enough to be taken.
    const { points, kind } = shape.props;
    return [shape.props.closed && normalizeLineKind(kind) !== "freehand" ? closed(points) : points];
  }
  if (shape.type === "arc") {
    const { rx, ry } = getArcRadii(shape), arc = round(rx, ry, shape.props.startAngle, shape.props.endAngle);
    return [shape.props.kind === "sector" ? closed([{ x: rx, y: ry }, ...arc]) : arc];
  }
  if (shape.type !== "geo" || shape.props.fill === "solid") return;
  const { w, h, geo } = shape.props;
  if (geo === "ellipse" || geo === "sphere") return [round(w / 2, h / 2)];
  if (isSolidShape(shape)) {
    const points = getSolidPoints(shape);
    return getSolidTopology(shape.props.geo as "pyramid" | "prism", shape.props.baseSides ?? 3).edges.map(([a, b]) => [points[a], points[b]]);
  }
  return [closed(getLocalGeoPolygonPoints(shape) ?? [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }])];
}

/** The lines an eraser takes a figure by. A box with a surface has them around it; one whose line is gone has none. */
export const figureOutline = (shape: OverlayShape) => "strokeOpacity" in shape.props && shape.props.strokeOpacity === 0 ? undefined
  : figureLines(shape.type === "geo" ? { ...shape, props: { ...shape.props, fill: "none" } } : shape);

/** What the lasso takes: ink and figures it goes around or across. Handwriting inside a rectangle leaves the rectangle alone. */
export function lassoTakes(polygon: readonly OverlayPoint[], shape: OverlayShape): boolean {
  if (isInk(shape)) return lassoHits(polygon as OverlayPoint[], shape);
  if (!isFigure(shape)) return false;
  const lines = figureLines(shape);
  if (!lines) {
    // A surface is taken when most of it is inside, or the lasso was drawn on it.
    const { left, top, width, height } = figureArea(shape);
    return containsPoint(polygon as OverlayPoint[], { x: left + width / 2, y: top + height / 2 });
  }
  return lines.some(line => line.some((p, i) => {
    if (containsPoint(polygon as OverlayPoint[], p)) return true;
    const before = line[i - 1];
    return !!before && polygon.some((a, j) => intersectSegments(
      { a: before, b: p, kind: "curve" }, { a, b: polygon[(j + 1) % polygon.length], kind: "frame" }));
  }));
}

/** Whether the letters under a point are not seen: a picture or a colored surface in front of the text lies there. */
export const coversText = (shape: OverlayShape, point: OverlayPoint) => shape.stackLayer !== "background" && (shape.opacity ?? 1) === 1
  && (shape.type === "image" || ("fill" in shape.props && shape.props.fill === "solid" && (shape.props.fillOpacity ?? 1) === 1))
  && hitTestShape(shape, point, 0);
export const surrounds = (around: Area, inside: Area) => around.left <= inside.left && around.top <= inside.top
  && around.left + around.width >= inside.left + inside.width && around.top + around.height >= inside.top + inside.height;
/** Whether the tip touches the lines, not only the empty middle of a box. */
export function onLines(shape: OverlayShape, point: OverlayPoint, margin: number, lines = figureLines(shape)): boolean {
  if (!lines) return hitTestShape(shape, point, margin);
  return lines.some(line => line.some((b, i) => {
    const a = line[i - 1] ?? b, dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy) <= margin;
  }));
}

/** A member of a group is taken with the whole group. */
export function withGroups(shapes: readonly OverlayShape[], ids: Iterable<string>): string[] {
  const parents = new Map(shapes.map(s => [s.id, s.parentId]));
  return expandShapeIdsWithGroupMembers(shapes, Array.from(ids, id => {
    let root = id;
    for (let up = parents.get(root), i = 0; up && i < 32; up = parents.get(up), i++) root = up;
    return root;
  }));
}

/**
 * A figure moved on the paper. Its distance from the text it hangs on changes with it. One which hangs on
 * another figure keeps its distance when that figure moves as well (`moving`).
 */
export function shiftFigure<T extends OverlayShape>(shape: T, dx: number, dy: number, moving: ReadonlySet<string> = new Set()): T {
  const moved = moveShape(shape, dx, dy) as T;
  const { anchor } = shape;
  if (anchor?.type === "shape" && !moving.has(anchor.shapeId)) return { ...moved, anchor: { ...anchor, dx: anchor.dx + dx, dy: anchor.dy + dy } };
  if (anchor?.type === "block") return { ...moved, anchor: { ...anchor, dy: anchor.dy + dy,
    ...(anchor.dx === undefined ? {} : { dx: anchor.dx + dx }), ...(anchor.line && { line: { ...anchor.line, dy: anchor.line.dy + dy } }) } };
  return moved;
}
/** A figure with a new box or new points: what it hangs on follows from where it is now. */
export function reshaped<T extends OverlayShape>(before: T, after: T): T {
  const { anchor } = before, dx = after.x - before.x, dy = after.y - before.y;
  if (!anchor || anchor.type === "page" || (!dx && !dy)) return after;
  return { ...after, anchor: shiftFigure(before, dx, dy).anchor };
}
/** Everything chosen made larger or smaller together, seen from `origin`. The size of letters stays as it is. */
export function scaleFigure(shape: OverlayShape, factor: number, origin: OverlayPoint): OverlayShape {
  if (isInk(shape)) return scaleInk(shape, factor, origin);
  const from = getShapeSelectionBounds(shape);
  const to = { x: origin.x + (from.x - origin.x) * factor, y: origin.y + (from.y - origin.y) * factor, w: from.w * factor, h: from.h * factor };
  return reshaped(shape, resizeShapesToBounds([shape], from, to)[0]);
}

export const hasColor = (shape: OverlayShape) => "color" in shape.props;
/** The color of the lines, and of the letters in a figure of text. A surface keeps its own colors. */
export function colored(shape: OverlayShape, color: string): OverlayShape {
  if (!hasColor(shape)) return shape;
  return { ...shape, props: { ...shape.props, color, ...("labelColor" in shape.props ? { labelColor: color } : {}),
    // Letters which had a color of their own take it as well, and so do the formulas between them.
    ...(isOverlayRichTextShape(shape) && { blocks: formatOverlayTextBlocks(shape.props.blocks, "color") }) } } as OverlayShape;
}
/** The widths of a figure's lines, the same as in the editor of the material. */
export const FIGURE_SIZES = ["xs", "s", "m", "l", "xl"] as const satisfies readonly OverlayTextSize[];
export type FigureSize = typeof FIGURE_SIZES[number];
export const hasLineWidth = (shape: OverlayShape) => ["geo", "arc", "arrow"].includes(shape.type) || (shape.type === "line" && !isInk(shape));
export function lined(shape: OverlayShape, size: FigureSize): OverlayShape {
  if (!hasLineWidth(shape)) return shape;
  const next = shape.type === "geo" && isSolidShape(shape) ? setSolidSize(shape, size) : { ...shape, props: { ...shape.props, size } } as OverlayShape;
  // A picture from outside keeps its own weight until a width is chosen here.
  if ("strokeScale" in next.props) { const props = { ...next.props }; delete props.strokeScale; return { ...next, props } as OverlayShape; }
  return next;
}

/** Labels which hang on a figure go with it. */
export const withoutShapes = (doc: SigmaDocument, ids: Iterable<string>): SigmaDocument =>
  withInkShapes(doc, removeShapes(inkShapes(doc), Array.from(ids)));

/**
 * What the figure layer wrote over `before`, with the handwriting back in its chunks. The layer returns lines without
 * the layers they came from. Folded alone, every edit of a figure would cut all the ink into new chunks, and a shared
 * note would send each stroke again as a new one.
 */
export function foldFigureLayer(written: SigmaDocument, before: SigmaDocument): SigmaDocument {
  const shapesOf = (doc: SigmaDocument) => doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [], shapes = shapesOf(written);
  if (!written.ink || shapes.some(shape => shape.type === "inkLayer")) return foldInkOverlay(written);
  return withInkShapes(withBodyShapes(written, shapesOf(before)), shapes);
}
