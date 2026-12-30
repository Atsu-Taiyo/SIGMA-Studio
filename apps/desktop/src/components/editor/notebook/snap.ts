import type { OverlayBounds, OverlayPoint, OverlayShape } from "@/features/document";
import {
  createOverlaySnapGeometry, DEFAULT_OVERLAY_SNAP_THRESHOLD, findConnectionGuide, getRotatedShapeVisualBounds, getShapesSelectionBounds, getShapesSnapSourcePoints, isConnector, resolveConnectorEndpoints,
  snapBoundsToGeometry, snapMovedPointsToGeometry, snapPointToGeometry, snapResizeBoundsToGeometry, type DrawingPoint, type OverlaySnapGuide, type ResizeHandle,
} from "@/features/drawing";
import { keepMoveWithinReach } from "../page-canvas/overlay-bleed";

export type Guides = readonly OverlaySnapGuide[];
/** Where something comes to lie while it is dragged, and what is shown of why. Without guides it lies where it was put. */
export interface Held<T> { at: T; guides: Guides }
export interface Snapping {
  /** All that is chosen, dragged this far. */
  slide(by: OverlayPoint): Held<OverlayPoint>;
  /** Its box, pulled at a corner or a side. `keep`: the proportion its sides have to keep. */
  size(box: OverlayBounds, handle: ResizeHandle, keep?: { preserveAspect: boolean; targetAspect: number | null }): Held<OverlayBounds>;
  /** An end of a line, which is joined to the figure it comes to lie on. */
  end(at: OverlayPoint): Held<DrawingPoint>;
  /** Any other point which is moved by itself. */
  point(at: OverlayPoint): Held<OverlayPoint>;
  /** The lines which are joined to what is dragged, as they run when it has become this. */
  follow(change: (shape: OverlayShape) => OverlayShape): OverlayShape[];
}

const NONE: Guides = [];
/** The figures a line is joined to. */
export const targetsOf = (shape: OverlayShape): string[] => isConnector(shape)
  ? [shape.props.startConnection, shape.props.endConnection].flatMap(connection => connection?.shapeId ?? []) : [];
/** These, with the lines which are joined to them and all that such a line is joined to: what it takes to know how the lines run. */
export function withLines(shapes: readonly OverlayShape[], ids: ReadonlySet<string>): ReadonlySet<string> {
  const lines = shapes.map(shape => [shape.id, ...targetsOf(shape)]).filter(run => run.length > 1 && run.some(id => ids.has(id)));
  return lines.length ? new Set([...ids, ...lines.flat()]) : ids;
}

/**
 * What is moved, sized or drawn comes to lie on the edges, the middles and the corners of the other figures. How, the
 * functions of the editor of the material say. Made once, when a drag begins. `all` are the figures as they are drawn,
 * those in front last, and `moving` are the ones which go along. `loose`: it lies where it is put, and only the lines
 * which are joined to it follow it.
 */
export function snapping(all: OverlayShape[], chosen: OverlayShape[], moving: ReadonlySet<string>, { scale, page, loose = false }: {
  scale: number;
  /** The size of the paper, and the edges of its columns. A board has neither. */
  page?: { width: number; height: number; columns: readonly number[] };
  loose?: boolean;
}): Snapping {
  const options = { threshold: DEFAULT_OVERLAY_SNAP_THRESHOLD / scale };
  const near = withLines(all, moving), own = all.filter(shape => near.has(shape.id));
  const lines = new Set(own.filter(shape => targetsOf(shape).length).map(shape => shape.id));
  // A line which follows is nothing to lie on: it would hold a figure where it was.
  const geometry = createOverlaySnapGeometry(loose ? [] : all, {
    excludedShapeIds: [...moving, ...lines], canvasWidth: page?.width, canvasHeight: page?.height, includePage: !!page && !loose, verticalGuideValues: loose ? [] : page?.columns,
  });
  const box = getShapesSelectionBounds(chosen), points = getShapesSnapSourcePoints(chosen), seen = page ? chosen.map(getRotatedShapeVisualBounds) : [];
  const onPoint = (at: OverlayPoint): Held<OverlayPoint> => {
    const { point, guides } = snapPointToGeometry(at, geometry, options);
    return { at: point, guides };
  };
  return {
    point: onPoint,
    end(at) {
      const guide = loose ? null : findConnectionGuide(all, at, options.threshold);
      return guide ? { at: guide.active ?? at, guides: [guide] } : onPoint(at);
    },
    slide(by) {
      if (!box) return { at: by, guides: NONE };
      const met = snapMovedPointsToGeometry(points, by, geometry, options);
      const { nudge, guides } = met.guides.length ? met : snapBoundsToGeometry({ ...box, x: box.x + by.x, y: box.y + by.y }, geometry, options);
      const to = { x: by.x + nudge.x, y: by.y + nudge.y };
      if (!page) return { at: to, guides };
      // Further off the paper there is no room, nor a way to scroll there. A drag stops before, as in the editor of the material.
      const at = keepMoveWithinReach(seen, to, page.width);
      return { at, guides: at.x === to.x && at.y === to.y ? guides : NONE };
    },
    size(box, handle, keep) {
      const { bounds, guides } = snapResizeBoundsToGeometry(box, handle, geometry, { ...options, ...keep });
      return { at: bounds, guides };
    },
    follow: change => lines.size ? resolveConnectorEndpoints(own.map(shape => moving.has(shape.id) ? change(shape) : shape)).filter(shape => lines.has(shape.id)) : [],
  };
}
