import type { OverlayDash, OverlayPoint, OverlayShape } from "@/features/document";
import { constrainPointToAspectFromStart, isConnector, type DrawingPoint, type OverlayInsertCommand } from "@/features/drawing";
import type { Translate } from "@/lib/i18n";
import { createId } from "@/lib/id";
import { createLucideIcon } from "lucide-react";
import { buildLineToolItems, buildShapeGallerySections, type ShapeGalleryItem } from "../overlay-canvas/shape-gallery";
import { buildInsertShape, getRegularInsertAspect } from "../overlay-canvas/shapes/create-shape";
import type { FigureSize } from "./figures";

/** The figures a notebook of mathematics needs most. They stay in sight while the tool is in hand. `graph` is a pair of axes. */
export const FIRST_FIGURES = ["line", "arrow", "rectangle", "circle", "triangle", "graph"] as const satisfies readonly OverlayInsertCommand[];
const AxesIcon = createLucideIcon("axes", [
  ["path", { d: "M3 15h18M8 21V3", key: "axes-lines" }],
  ["path", { d: "m18 12 3 3-3 3M5 6l3-3 3 3", key: "axes-heads" }],
]);
/** Drawn by the pen itself, or edited with a keyboard. */
const ELSEWHERE = new Set<OverlayInsertCommand>(["freehand", "text", "table"]);

export interface FigureChoice { command: OverlayInsertCommand; label: string; icon: ShapeGalleryItem["icon"] }
export function firstFigures(t: Translate<"shape">, axes: string): FigureChoice[] {
  const all = [...buildLineToolItems(t), ...buildShapeGallerySections(t).flatMap(group => group.items)];
  return FIRST_FIGURES.flatMap((command): FigureChoice[] => {
    if (command === "graph") return [{ command, label: axes, icon: AxesIcon }];
    const found = all.find(item => item.command === command);
    return found ? [{ command, label: found.label, icon: found.icon }] : [];
  });
}
/** The rest, in the groups of the editor of the material. */
export function moreFigures(t: Translate<"shape">): { id: string; label: string; items: FigureChoice[] }[] {
  const lines = { id: "lines", label: t("gallery.lines"), items: buildLineToolItems(t).map(item => ({ action: "command" as const, ...item })) };
  return [lines, ...buildShapeGallerySections(t)].flatMap(({ id, label, items }) => {
    const left = items.flatMap(({ command, label, icon }): FigureChoice[] =>
      command && command !== "select" && !ELSEWHERE.has(command) && !FIRST_FIGURES.some(first => first === command) ? [{ command, label, icon }] : []);
    return left.length ? [{ id, label, items: left }] : [];
  });
}
let offered: ReadonlySet<unknown> | undefined;
/** Whether the tool has this figure. What was kept from another version of the app may not be one of them. */
export function isFigureCommand(value: unknown): value is OverlayInsertCommand {
  offered ??= new Set([...FIRST_FIGURES, ...moreFigures((key => key) as Translate<"shape">).flatMap(group => group.items.map(item => item.command))]);
  return offered.has(value);
}
/** Placed point by point. All others are drawn with one line of the pencil. */
export const isPlaced = (command: OverlayInsertCommand) => ["polyline", "curve", "threePointArc"].includes(command);

/** Within this angle a line lies flat or stands upright, and within this share of its size a box has equal sides. */
const FLAT = 4 * Math.PI / 180, EVEN = .08;

/** There is no Shift key beside a pencil: what is nearly level, upright or even becomes so. */
export function tidyEnd(command: OverlayInsertCommand, start: OverlayPoint, end: OverlayPoint): OverlayPoint {
  const dx = Math.abs(end.x - start.x), dy = Math.abs(end.y - start.y);
  if (command === "line" || command === "arrow") {
    if (dy < dx * Math.tan(FLAT)) return { ...end, y: start.y };
    if (dx < dy * Math.tan(FLAT)) return { ...end, x: start.x };
    return end;
  }
  const aspect = getRegularInsertAspect({ kind: "insert", command });
  if (!aspect || !dx || Math.abs(dy / dx / aspect - 1) > EVEN) return end;
  return constrainPointToAspectFromStart(start, end, aspect);
}

export interface FigureStyle { color: string; size: FigureSize; dash: OverlayDash }
/** A tap leaves nothing: the size is what the pencil has drawn. */
const SMALLEST_PX = 6;

/** The figure between two points, made the way the editor of the material makes it. `held`: its end lies on another figure, and stays there. */
export function drawFigure(command: OverlayInsertCommand, start: DrawingPoint, end: DrawingPoint, { color, size, dash }: FigureStyle,
  { points, closed, held, id = createId("overlay_shape") }: { points?: OverlayPoint[]; closed?: boolean; held?: boolean; id?: string } = {}): OverlayShape | undefined {
  if (!points && Math.hypot(end.x - start.x, end.y - start.y) < SMALLEST_PX) return;
  const at = points || held ? end : tidyEnd(command, start, end);
  const shape = buildInsertShape({ kind: "insert", command }, start, at, id, points, closed, { color, size, dash }) ?? undefined;
  if (shape && isConnector(shape)) {
    if (start.connection) shape.props.startConnection = start.connection;
    if (end.connection) shape.props.endConnection = end.connection;
  }
  return shape;
}
