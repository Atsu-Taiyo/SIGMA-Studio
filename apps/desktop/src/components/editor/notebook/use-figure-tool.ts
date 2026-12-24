import { useRef, useState, type RefObject } from "react";
import type { OverlayPoint, OverlayShape } from "@/features/document";
import type { DrawingPoint, OverlayInsertCommand } from "@/features/drawing";
import type { InsertTool } from "../overlay-canvas/interaction-mode";
import { isPointSnappedClickDrawingTool, isPointSnappedInsertDragTool } from "../overlay-canvas/shapes/create-shape";
import { drawFigure, isPlaced, tidyEnd, type FigureStyle } from "./figure-tools";
import type { Guides, Held, Snapping } from "./snap";

/** What is shown while a figure is drawn. */
export interface Sketch {
  /** The figure so far, and where the pencil is which pulls it. */
  shape?: OverlayShape; tip?: OverlayPoint;
  /** Its points when they are placed one by one, and the one under the pencil, which is not placed yet. */
  points?: readonly OverlayPoint[]; next?: OverlayPoint;
  /** A tap on the first point closes it. */
  closes?: boolean;
  /** What its end lies on. */
  guides?: Guides;
  /** The area which is pulled for a part (`use-placement.ts`), shown as in the editor of the material. */
  area?: { tool: InsertTool; start: OverlayPoint; current: OverlayPoint };
}
export interface SketchView { show(sketch?: Sketch): void }
/** A tap this close to the first or the last point on the screen ends a line which is placed point by point. */
const END_PX = 16;
/** The figure on its way is not in the note, and has no name anyone could find. */
const SKETCH_ID = "figure-sketch";

/**
 * A figure is drawn with one line of the pencil, as in the editor of the material: from corner to corner, and a circle
 * from its middle. A polyline, a curve and an arc through three points go on from tap to tap (or line to line), until
 * the last point is tapped again, or the first one to close it. The points of a line come to lie on the other figures,
 * and its ends are joined to them.
 */
export function useFigureTool({ view, command, style, scale, add, tap, snap }: {
  view: RefObject<SketchView | null>; command: OverlayInsertCommand; style: FigureStyle; scale: number;
  add(shape: OverlayShape): void;
  /** A tap where nothing is being drawn. Tells whether it was for something else. */
  tap(point: OverlayPoint): boolean;
  /** Asked when a line starts: the other figures, which it comes to lie on. */
  snap(): Snapping | undefined;
}) {
  const placed = useRef<DrawingPoint[]>([]);
  const [placing, setPlacing] = useState(false);
  const byPoints = isPlaced(command), insert = { kind: "insert", command } as const, joins = isPointSnappedInsertDragTool(insert) || isPointSnappedClickDrawingTool(insert);
  const others = useRef<Snapping>(undefined);
  /** Where a point comes to lie. */
  const held = (at: OverlayPoint): Held<DrawingPoint> => (joins ? others.current ??= snap() : undefined)?.end(at) ?? { at, guides: [] };
  const through = (points: readonly DrawingPoint[], closed: boolean, id?: string) => {
    if (points.length < 2) return;
    // An arc needs three points. With two of them it is a line.
    const line = command === "threePointArc" && points.length < 3;
    return drawFigure(line ? "line" : command, points[0], points[points.length - 1], style, { ...(!line && { points: points.slice() }), closed, id });
  };
  const canClose = (points: readonly DrawingPoint[]) => command !== "threePointArc" && points.length > 2;
  /** `next` is under the pencil and not placed yet. `closing`: the pencil is on the first point. */
  const preview = (points: readonly DrawingPoint[], { next, closing = false, guides }: { next?: DrawingPoint; closing?: boolean; guides?: Guides } = {}) =>
    view.current?.show({ shape: through(next ? [...points, next] : points, closing, SKETCH_ID), points, next, guides,
      // A finger does not hover, so that the first point says beforehand that a tap there closes the figure.
      closes: closing || (!next && canClose(points)) });
  const near = (a: OverlayPoint | undefined, b: OverlayPoint) => !!a && Math.hypot(a.x - b.x, a.y - b.y) * scale < END_PX;
  /** Take what was placed so far. One point alone is nothing. */
  const finish = (closed = false): boolean => {
    const points = placed.current;
    placed.current = [];
    setPlacing(false);
    view.current?.show();
    const shape = through(points, closed);
    if (shape) add(shape);
    return !!shape;
  };
  const place = (points: readonly OverlayPoint[], state: "drawn" | "lifted" | "off", tapped: boolean) => {
    const before = placed.current, tip = points[points.length - 1];
    if (state === "off") { preview(before); return; }
    const start = before.length ? before : tapped ? [] : [held(points[0]).at], last = start[start.length - 1];
    const { at, guides } = held(tip), next = last && !tapped && at === tip ? tidyEnd("line", last, tip) : at;
    const closes = canClose(start) && near(start[0], tip);
    if (state === "drawn") { preview(start, closes ? { closing: true } : { next, guides }); return; }
    if (!before.length && tapped && tap(tip)) return;
    if (closes || (before.length > 1 && near(last, tip))) { finish(closes); return; }
    if (before.length === 1 && near(last, tip)) return;
    placed.current = [...start, next];
    setPlacing(true);
    if (command === "threePointArc" && placed.current.length === 3) finish(); else preview(placed.current);
  };
  return {
    /** Points of an unfinished figure lie on the page: `back` takes the last one. */
    placing,
    /** The line of the pencil so far. */
    sketch(points: readonly OverlayPoint[], state: "drawn" | "lifted" | "off", tapped: boolean) {
      if (byPoints) { place(points, state, tapped); if (state !== "drawn") others.current = undefined; return; }
      const tip = points[points.length - 1], start = held(points[0]).at, { at: end, guides } = held(tip), as = { held: end !== tip };
      if (state === "drawn") { if (tapped) view.current?.show(); else view.current?.show({ shape: drawFigure(command, start, end, style, { ...as, id: SKETCH_ID }), tip, guides }); return; }
      view.current?.show();
      others.current = undefined;
      if (state === "off") return;
      if (tapped) { tap(tip); return; }
      const shape = drawFigure(command, start, end, style, as);
      if (shape) add(shape);
    },
    finish,
    busy: () => placed.current.length > 0,
    /** One step back while points are placed. Tells whether there was one. */
    back(): boolean {
      if (!placed.current.length) return false;
      placed.current = placed.current.slice(0, -1);
      setPlacing(placed.current.length > 0);
      preview(placed.current);
      return true;
    },
  };
}
export type FigureTool = ReturnType<typeof useFigureTool>;
