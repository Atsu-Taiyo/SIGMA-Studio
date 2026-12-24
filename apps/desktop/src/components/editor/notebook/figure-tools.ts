import type { OverlayDash, OverlayPoint, OverlayShape } from "@/features/document";
import { constrainPointToAspectFromStart, isConnector, type DrawingPoint, type OverlayInsertCommand } from "@/features/drawing";
import { ICONS } from "@/components/ui/icons";
import type { Translate } from "@/lib/i18n";
import { createId } from "@/lib/id";
import { buildShapeAndLineSections, type ShapeGalleryItem, type ShapeGallerySection } from "../overlay-canvas/shape-gallery";
import { buildInsertShape, getRegularInsertAspect } from "../overlay-canvas/shapes/create-shape";
import type { FigureSize } from "./figures";

/** The figures a notebook of mathematics needs most. They stay in sight while the tool is in hand. */
export const FIRST_FIGURES = ["line", "arrow", "rectangle", "circle", "triangle", "graph"] as const satisfies readonly OverlayInsertCommand[];
/** Drawn by the pen itself, or edited with a keyboard. */
const ELSEWHERE: readonly string[] = ["freehand", "text", "table"];

/**
 * Everything the tool draws, in the groups and the order in which the editor of the material changes the kind of a
 * figure. A graph, which has a button of its own there, is with the other figures, and is called what it is there.
 */
export function figureSections(t: Translate<"shape">, graph: string): ShapeGallerySection[] {
  return buildShapeAndLineSections(t, command => !ELSEWHERE.includes(command)).map(section => section.id !== "other" ? section
    : { ...section, items: [...section.items, { action: "command", command: "graph", label: graph, icon: ICONS.graph.picture }] });
}
export interface FigureChoice { command: OverlayInsertCommand; label: string; icon: ShapeGalleryItem["icon"] }
export const figuresOf = (sections: readonly ShapeGallerySection[]): FigureChoice[] =>
  sections.flatMap(({ items }) => items.flatMap(({ command, label, icon }) => command && command !== "select" ? [{ command, label, icon }] : []));
/** Those needed most, in their own order. */
export const firstFigures = (figures: readonly FigureChoice[]): FigureChoice[] => FIRST_FIGURES.map(first => figures.find(figure => figure.command === first)!);

let offered: ReadonlySet<unknown> | undefined;
/** Whether the tool has this figure. What was kept from another version of the app may not be one of them. */
export function isFigureCommand(value: unknown): value is OverlayInsertCommand {
  offered ??= new Set(figuresOf(figureSections((key => key) as Translate<"shape">, "")).map(figure => figure.command));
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
