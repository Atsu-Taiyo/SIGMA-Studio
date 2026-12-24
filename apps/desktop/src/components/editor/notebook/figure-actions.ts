import type { OverlayPoint, OverlayShape } from "@/features/document";
import {
  alignShapes, distributeShapes, flipShapesAround, getShapeSelectionBounds, isInk, isOverlayRichTextShape, mergeShapesById, rotateShapesAround, strokeBounds, type InkLine,
} from "@/features/drawing";
import { applySelectionUnitTransforms, getStyleTargetIds, unlockVisibleShape } from "../overlay-canvas/selection-command-model";
import { createOverlayGroupId } from "../overlay-canvas/ids";
import { canPlaceSelection, getUnlockedTransformShapes, groupOverlayShapes, isShapeLockedInTree, normalizeOverlayGroups, ungroupOverlayShapes } from "../overlay-canvas/grouping";
import { reorderShapes, type OverlayArrangeAction } from "../overlay-canvas/reorder-shapes";
import { changeOverlayShapeType, type ShapeTypeChangeCommand } from "../overlay-canvas/shape-type-change";
import { applyStylePatchToSelected } from "../overlay-canvas/style-patch";
import { formatTextShape, type TextShapeCommand } from "../overlay-canvas/text-format";
import type { OverlayActionRequestInput, OverlaySolidEdgeSelection } from "../page-overlay-types";
import { colored, shapesArea, turningMiddle } from "./figures";
import { cropGraph, type GraphCrop } from "./graph-crop";
import { turnedInk } from "./photos";

/** The letters of a whole box, in the words of the toolbar of the editor of the material. */
interface TextRequest { type: "text"; command: TextShapeCommand; value?: string }
/** Another kind of figure in the place of the one which is chosen. */
interface KindRequest { type: "kind"; command: ShapeTypeChangeCommand }
/** The figures where and as numbers put them. `more`: one more digit of the number before, which is one step of undo. */
interface PlaceRequest { type: "place"; shapes: OverlayShape[]; more?: boolean }
/** Turned by hand, in radians, about the middle which the frame had then. */
interface TurnRequest { type: "turn"; by: number; middle: OverlayPoint }
/** Another part of a graph is seen. All with the same `group` are one step of undo. */
interface GraphCropRequest extends GraphCrop { type: "graphCrop"; group: string }
/** What the editor of the material does with figures, asked for in its own words (`shape-action-menu.ts`). */
export type FigureRequest = TextRequest | KindRequest | PlaceRequest | TurnRequest | GraphCropRequest | Extract<OverlayActionRequestInput,
  { type: "style" | "arrange" | "align" | "distribute" | "group" | "ungroup" | "toggleLock" | "transform" }>;
const REQUESTS = new Set<string>(["text", "kind", "place", "turn", "graphCrop", "style", "arrange", "align", "distribute", "group", "ungroup", "toggleLock", "transform"] satisfies FigureRequest["type"][]);
export const isFigureRequest = (request: { type: string }): request is FigureRequest => REQUESTS.has(request.type);
/** These put figures in other places. What they hang on follows from there, as after a move by hand. */
export const movesFigures = ({ type }: FigureRequest) => ["align", "distribute", "transform", "place", "turn", "graphCrop"].includes(type);

type Ids = ReadonlySet<string>;
const NONE: Ids = new Set();

/** How much of the page a locked picture behind the text covers to be the paper itself: the page of a PDF. */
const PAPER_PART = .9;
/** Figures which are locked, by themselves or with their group, as if they were not: a press can find them. */
export function lockedFigures(shapes: OverlayShape[], page: { widthPx: number; heightPx: number }): OverlayShape[] {
  return shapes.filter(s => !isInk(s) && s.type !== "group" && isShapeLockedInTree(shapes, s) && !isPaper(s, page))
    .map(s => ({ ...unlockVisibleShape(s), ...(s.hidden && { hidden: true }) }));
}
function isPaper(shape: OverlayShape, page: { widthPx: number; heightPx: number }) {
  if (shape.stackLayer !== "background") return false;
  const { w, h } = getShapeSelectionBounds(shape);
  return w >= page.widthPx * PAPER_PART || h >= page.heightPx * PAPER_PART;
}

/** The figures which are chosen, a group as one. Handwriting is none of them. */
export const chosenUnits = (shapes: readonly OverlayShape[], ids: Ids): OverlayShape[] =>
  shapes.filter(s => ids.has(s.id) && !isInk(s) && !(s.parentId && ids.has(s.parentId)));

/**
 * One operation on the figures among `ids`, with the functions the editor of the material uses, so that both do the
 * same. `shapes` are all shapes of the note where they are drawn. Handwriting is not styled, lined up or grouped: one
 * stroke alone means nothing. It is only turned by hand, and turns and is mirrored together with the figures it was
 * chosen with. Of the one solid with a chosen `edge` only that edge gets another line. `ids` in the answer is set when
 * other shapes are chosen afterwards.
 */
export function actOnFigures(shapes: OverlayShape[], ids: Ids, request: FigureRequest, edge?: OverlaySolidEdgeSelection): { shapes: OverlayShape[]; ids?: string[] } {
  const units = chosenUnits(shapes, ids), unitIds = units.map(s => s.id);
  if (!units.length && request.type !== "turn") return { shapes };
  const free = units.filter(s => !isShapeLockedInTree(shapes, s));
  switch (request.type) {
    case "style": {
      const targets = getStyleTargetIds(shapes, unitIds, NONE);
      return { shapes: normalizeOverlayGroups(shapes.map(s => targets.has(s.id) && !isInk(s) ? styled(s, request.style, edge) : s)) };
    }
    case "text": {
      const { command, value } = request, own = new Set(free);
      return { shapes: shapes.map(s => !own.has(s) || !isOverlayRichTextShape(s) ? s : command === "color" && value ? colored(s, value)
        : { ...s, props: { ...s.props, ...formatTextShape(s, command, value) } } as OverlayShape) };
    }
    case "arrange":
      return { shapes: reorderAmongInk(shapes, free.map(s => s.id), request.action) };
    case "align":
    case "distribute": {
      // A label which hangs on a figure of the same choice goes with it.
      const own = free.filter(s => !(s.anchor?.type === "shape" && ids.has(s.anchor.shapeId)));
      if (own.length < (request.type === "align" ? 2 : 3)) return { shapes };
      const to = request.type === "align" ? alignShapes(own, request.action) : distributeShapes(own, request.axis);
      return { shapes: normalizeOverlayGroups(applySelectionUnitTransforms(shapes, own, to)) };
    }
    case "kind": {
      const [own] = units, to = units.length === 1 && free.length === 1 ? changeOverlayShapeType(own, request.command) : null;
      return { shapes: to ? normalizeOverlayGroups(shapes.map(s => s === own ? to : s)) : shapes };
    }
    case "place": {
      const { shapes: to } = request;
      if (!canPlaceSelection(shapes, units, NONE) || to.length !== units.length || to.some((s, i) => s.id !== unitIds[i])) return { shapes };
      // A group moves its members as one. Another size and the ends of a line are changes of one figure.
      return { shapes: normalizeOverlayGroups(units.length === 1 && units[0].type !== "group" ? mergeShapesById(shapes, to) : applySelectionUnitTransforms(shapes, units, to)) };
    }
    case "graphCrop":
      return { shapes: units.length === 1 && free[0]?.id === request.id ? cropGraph(shapes, request) : shapes };
    case "turn":
    case "transform": {
      const turning = getUnlockedTransformShapes(shapes, unitIds).filter(s => !isInk(s)), ink = shapes.filter(isInk).filter(s => ids.has(s.id));
      const middle = request.type === "turn" ? request.middle : turningMiddle(turning, shapes, ink.length ? shapesArea([...turning, ...ink]) : undefined);
      if (!middle) return { shapes };
      const done = (next: OverlayShape[]) => ({ shapes: normalizeOverlayGroups(mergeShapesById(shapes, next)) });
      const turned = (by: number) => done([...rotateShapesAround(turning, middle, by), ...ink.map(s => turnedInk(s, middle, by))]);
      if (request.type === "turn") return turned(request.by);
      const { action } = request;
      if (action === "rotateClockwise" || action === "rotateCounterclockwise") return turned(action === "rotateClockwise" ? Math.PI / 2 : -Math.PI / 2);
      return done([...flipShapesAround(turning, middle, action), ...ink.map(s => mirroredInk(s, middle, action))]);
    }
    case "group": {
      const done = groupOverlayShapes(shapes, unitIds, createOverlayGroupId);
      return { shapes: done.shapes, ids: done.selectedIds };
    }
    case "ungroup": {
      const done = ungroupOverlayShapes(shapes, unitIds);
      return { shapes: done.shapes, ids: done.selectedIds };
    }
    case "toggleLock": {
      const locked = free.length > 0, own = new Set(unitIds);
      return { shapes: shapes.map(s => own.has(s.id) ? { ...s, locked } as OverlayShape : s) };
    }
  }
}

function styled(shape: OverlayShape, style: Extract<FigureRequest, { type: "style" }>["style"], edge?: OverlaySolidEdgeSelection): OverlayShape {
  const next = applyStylePatchToSelected(shape, style, edge);
  // A picture from outside keeps its own weight until a width is chosen here.
  if (edge || style.size === undefined || !("strokeScale" in next.props)) return next;
  const props = { ...next.props };
  delete props.strokeScale;
  return { ...next, props } as OverlayShape;
}

/** Handwriting seen in a mirror through `middle`. */
function mirroredInk(stroke: InkLine, middle: OverlayPoint, axis: "horizontal" | "vertical"): InkLine {
  const across = axis === "horizontal";
  return { ...stroke, ...(across ? { x: middle.x * 2 - stroke.x } : { y: middle.y * 2 - stroke.y }),
    props: { ...stroke.props, points: stroke.props.points.map(p => across ? { ...p, x: -p.x } : { ...p, y: -p.y }) } };
}

const layerOf = (shape: OverlayShape) => shape.stackLayer ?? "foreground";
/**
 * The order of the figures with the handwriting between them. Strokes written one after another count as one thing: a
 * step goes past all of them, where it would else go past a single line, and it never cuts them apart.
 */
function reorderAmongInk(shapes: OverlayShape[], ids: string[], action: OverlayArrangeAction): OverlayShape[] {
  const runs = new Map<string, InkLine[]>();
  let last: InkLine[] | undefined;
  const things = shapes.flatMap((shape): (OverlayShape | InkLine[])[] => {
    if (!isInk(shape) || shape.parentId) { last = undefined; return [shape]; }
    if (last && layerOf(last[0]) === layerOf(shape)) { last.push(shape); return []; }
    last = [shape];
    return [last];
  }).map((thing): OverlayShape => {
    if (!Array.isArray(thing)) return thing;
    const { left: x, top: y, width: w, height: h } = strokeBounds(thing), id = "ink:" + thing[0].id;
    runs.set(id, thing);
    // A box in the place of the run. Only its bounds are looked at.
    return { id, type: "geo", x, y, stackLayer: thing[0].stackLayer, props: { geo: "rectangle", w, h } } as OverlayShape;
  });
  return reorderShapes(things, ids, action).flatMap(s => runs.get(s.id) ?? [s]);
}
