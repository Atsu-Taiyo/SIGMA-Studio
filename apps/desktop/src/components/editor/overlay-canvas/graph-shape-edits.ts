import type { Graph2DSpec } from "@/features/document";
import { createGraphFillId, toggleGraphFillAtPoint } from "@/lib/graph-fill";
import { getGraphNumericRange, getGraphPlotBox, moveGraphOriginToRatios, unmapGraphPoint } from "@/lib/graph2d";
import { createOverlayShapeId } from "./ids";
import {
  createGraphAnnotationLabelShapeEntries, createGraphAxisLabelShapeEntries, createGraphFormulaLabelShapeEntries,
  createGraphPointLabelShapeEntries, getGraphDisplaySpec, getGraphOwnedLabelTextSyncedProps, getGraphShapeSizeForSpec,
} from "./shapes/graph";
import {
  clearGraphFixedAxisLabels, clearMaterializedGraphLabelTexts, getExistingGraphAnnotationLabelTextShapeIdsByAnnotationId,
  getExistingGraphAxisLabelTextShapeIdsByKey, getExistingGraphLabelTextShapeIdsByCurveId,
  getExistingGraphPointLabelTextShapeIdsByPointId, getGraphAxisLabelTextsByKey, getOrderedGraphLabelTextShapeIds,
  hydrateGraphSpecWithOwnedLabelTexts, syncGraphOwnedLabelTextShapePositions,
  withGraphAnnotationLabelTextShapeIds, withGraphAxisLabelTextShapeIds, withGraphLabelTextShapeIds, withGraphPointLabelTextShapeIds,
} from "./shapes/graph-labels";
import type { OverlayGraphAxisLabelKey, OverlayGraphShape, OverlayPoint, OverlayShape, OverlayShapeId } from "./types";

/**
 * The edits of a graph and of the labels it owns, as changes of the list of shapes. The editor of the material runs
 * them on its own shapes (`use-graph2d-controller.ts`, `use-graph-label-controller.ts`), and the notebook on the
 * shapes of the document, so that a graph changed in either is the same graph. Each returns `current` itself when
 * nothing changes.
 */

/** What the settings of a graph show of it: its spec with the texts of its own labels, and those labels. */
export function graphSettingsView(graph: OverlayGraphShape, shapes: OverlayShape[]) {
  const formulaLabelShapeIdsByCurveId = getExistingGraphLabelTextShapeIdsByCurveId(graph, shapes);
  return {
    shapeId: graph.id,
    spec: hydrateGraphSpecWithOwnedLabelTexts(graph, shapes),
    axisLabelShapeIdsByKey: getExistingGraphAxisLabelTextShapeIdsByKey(graph, shapes),
    axisLabelTextsByKey: getGraphAxisLabelTextsByKey(graph, shapes),
    formulaLabelShapeIds: getOrderedGraphLabelTextShapeIds(graph.props.spec, formulaLabelShapeIdsByCurveId),
    formulaLabelShapeIdsByCurveId,
  };
}

/** A new spec from the settings: labels of curves, points and notes that went away go with them, new ones are made. */
export function changeGraphSpec(current: OverlayShape[], shapeId: OverlayShapeId, nextSpec: Graph2DSpec): OverlayShape[] {
  const graphShape = current.find((shape): shape is OverlayGraphShape => (
    shape.id === shapeId && shape.type === "graph2dShape"
  ));
  if (!graphShape) {
    return current;
  }
  const currentSpecWithOwnedLabels = hydrateGraphSpecWithOwnedLabelTexts(graphShape, current);

  const nextCurveIds = new Set(nextSpec.curves.map((curve) => curve.id));
  const currentLabelIdsByCurveId = getExistingGraphLabelTextShapeIdsByCurveId(graphShape, current);
  const nextLabelIdsByCurveId: Record<string, OverlayShapeId> = {};
  const removedLabelIds: OverlayShapeId[] = [];
  for (const [curveId, labelId] of Object.entries(currentLabelIdsByCurveId)) {
    if (nextCurveIds.has(curveId)) {
      nextLabelIdsByCurveId[curveId] = labelId;
    } else {
      removedLabelIds.push(labelId);
    }
  }

  const previousPointLabelsByPointId = new Map(
    (currentSpecWithOwnedLabels.points ?? []).map((point) => [point.id, point.label?.trim() ?? ""]),
  );
  const nextPointLabelsByPointId = new Map(
    (nextSpec.points ?? []).map((point) => [point.id, point.label?.trim() ?? ""]),
  );
  const nextPointIdsWithLabels = new Set((nextSpec.points ?? [])
    .filter((point) => Boolean(point.label?.trim()))
    .map((point) => point.id));
  const currentPointLabelIdsByPointId = getExistingGraphPointLabelTextShapeIdsByPointId(graphShape, current);
  const nextPointLabelIdsByPointId: Record<string, OverlayShapeId> = {};
  const missingPointLabelIds: string[] = [];
  for (const pointId of nextPointIdsWithLabels) {
    const labelId = currentPointLabelIdsByPointId[pointId];
    if (labelId) {
      nextPointLabelIdsByPointId[pointId] = labelId;
    } else {
      missingPointLabelIds.push(pointId);
    }
  }
  for (const [pointId, labelId] of Object.entries(currentPointLabelIdsByPointId)) {
    if (!nextPointIdsWithLabels.has(pointId)) {
      removedLabelIds.push(labelId);
    }
  }

  const previousAnnotationLabelsByAnnotationId = new Map(
    (currentSpecWithOwnedLabels.annotations ?? []).map((annotation) => [annotation.id, annotation.text.trim()]),
  );
  const nextAnnotationLabelsByAnnotationId = new Map(
    (nextSpec.annotations ?? []).map((annotation) => [annotation.id, annotation.text.trim()]),
  );
  const nextAnnotationIdsWithText = new Set((nextSpec.annotations ?? [])
    .filter((annotation) => Boolean(annotation.text.trim()))
    .map((annotation) => annotation.id));
  const currentAnnotationLabelIdsByAnnotationId = getExistingGraphAnnotationLabelTextShapeIdsByAnnotationId(graphShape, current);
  const nextAnnotationLabelIdsByAnnotationId: Record<string, OverlayShapeId> = {};
  const missingAnnotationLabelIds: string[] = [];
  for (const annotationId of nextAnnotationIdsWithText) {
    const labelId = currentAnnotationLabelIdsByAnnotationId[annotationId];
    if (labelId) {
      nextAnnotationLabelIdsByAnnotationId[annotationId] = labelId;
    } else {
      missingAnnotationLabelIds.push(annotationId);
    }
  }
  for (const [annotationId, labelId] of Object.entries(currentAnnotationLabelIdsByAnnotationId)) {
    if (!nextAnnotationIdsWithText.has(annotationId)) {
      removedLabelIds.push(labelId);
    }
  }

  const nextGraphSize = getGraphShapeSizeForSpec(graphShape, nextSpec);
  let nextGraph = withGraphLabelTextShapeIds({
    ...graphShape,
    props: {
      ...graphShape.props,
      spec: nextSpec,
      boundsMode: "plot",
      w: nextGraphSize.w,
      h: nextGraphSize.h,
    },
  }, nextLabelIdsByCurveId);
  const pointLabelShapeEntries = createGraphPointLabelShapeEntries(nextGraph, createOverlayShapeId, {
    pointIds: missingPointLabelIds,
  });
  for (const entry of pointLabelShapeEntries) {
    nextPointLabelIdsByPointId[entry.pointId] = entry.shape.id;
  }
  nextGraph = withGraphPointLabelTextShapeIds(nextGraph, nextPointLabelIdsByPointId);
  const annotationLabelShapeEntries = createGraphAnnotationLabelShapeEntries(nextGraph, createOverlayShapeId, {
    annotationIds: missingAnnotationLabelIds,
  });
  for (const entry of annotationLabelShapeEntries) {
    nextAnnotationLabelIdsByAnnotationId[entry.annotationId] = entry.shape.id;
  }
  nextGraph = withGraphAnnotationLabelTextShapeIds(nextGraph, nextAnnotationLabelIdsByAnnotationId);
  const changedPointLabelIds = [...nextPointIdsWithLabels].filter((pointId) => (
    previousPointLabelsByPointId.get(pointId) !== nextPointLabelsByPointId.get(pointId) &&
    Boolean(nextPointLabelIdsByPointId[pointId])
  ));
  const pointLabelPropsByShapeId = new Map(
    createGraphPointLabelShapeEntries(nextGraph, () => "", { pointIds: changedPointLabelIds })
      .map((entry) => [nextPointLabelIdsByPointId[entry.pointId], entry.shape.props]),
  );
  const changedAnnotationLabelIds = [...nextAnnotationIdsWithText].filter((annotationId) => (
    previousAnnotationLabelsByAnnotationId.get(annotationId) !== nextAnnotationLabelsByAnnotationId.get(annotationId) &&
    Boolean(nextAnnotationLabelIdsByAnnotationId[annotationId])
  ));
  const annotationLabelPropsByShapeId = new Map(
    createGraphAnnotationLabelShapeEntries(nextGraph, () => "", { annotationIds: changedAnnotationLabelIds })
      .map((entry) => [nextAnnotationLabelIdsByAnnotationId[entry.annotationId], entry.shape.props]),
  );
  // Materialize changed text before removing the duplicate labels from the saved spec.
  nextGraph = clearMaterializedGraphLabelTexts(nextGraph);
  const removeIdSet = new Set(removedLabelIds);
  const nextBeforeAxisSync = current
    .filter((shape) => !removeIdSet.has(shape.id))
    .map((shape) => {
      if (shape.id === shapeId) {
        return nextGraph;
      }
      // Same as above: graph-owned point/annotation labels are always "text" shapes,
      // never callout, so this text-only check is intentional.
      if (shape.type !== "text") {
        return shape;
      }
      const syncedProps = pointLabelPropsByShapeId.get(shape.id) ?? annotationLabelPropsByShapeId.get(shape.id);
      if (!syncedProps) {
        return shape;
      }
      return {
        ...shape,
        props: {
          ...shape.props,
          ...getGraphOwnedLabelTextSyncedProps(syncedProps),
        },
      } as OverlayShape;
    })
    .concat(pointLabelShapeEntries.map((entry) => entry.shape))
    .concat(annotationLabelShapeEntries.map((entry) => entry.shape));
  const next = syncGraphOwnedLabelTextShapePositions(nextBeforeAxisSync, nextGraph);
  return next;
}

/** Shows or hides the label with the formula of one curve. `canvas` is the size of the page the label is kept in. */
export function setGraphFormulaLabelVisible(current: OverlayShape[], shapeId: OverlayShapeId, curveId: string, visible: boolean,
  canvas: { width: number; height: number }): OverlayShape[] {
  const graphShape = current.find((shape): shape is OverlayGraphShape => (
    shape.id === shapeId && shape.type === "graph2dShape"
  ));
  if (!graphShape) {
    return current;
  }

  const currentLabelIdsByCurveId = getExistingGraphLabelTextShapeIdsByCurveId(graphShape, current);
  const currentLabelId = currentLabelIdsByCurveId[curveId];
  if (visible) {
    if (currentLabelId) {
      return current;
    }

    const nextVisibleCurveIds = graphShape.props.spec.curves
      .map((curve) => curve.id)
      .filter((id) => id === curveId || Boolean(currentLabelIdsByCurveId[id]));
    const labelShapeEntries = createGraphFormulaLabelShapeEntries(graphShape, createOverlayShapeId, {
      width: canvas.width,
      height: canvas.height,
    }, { curveIds: nextVisibleCurveIds });
    const nextLabelShapeEntry = labelShapeEntries.find((entry) => entry.curveId === curveId);
    if (!nextLabelShapeEntry) {
      return current;
    }

    const nextLabelIdsByCurveId = {
      ...currentLabelIdsByCurveId,
      [curveId]: nextLabelShapeEntry.shape.id,
    };
    const nextGraph = withGraphLabelTextShapeIds(graphShape, nextLabelIdsByCurveId);
    const next = current.map((shape) => (shape.id === shapeId ? nextGraph : shape)).concat(nextLabelShapeEntry.shape);
    return next;
  }

  if (!currentLabelId) {
    return current;
  }

  const nextLabelIdsByCurveId = { ...currentLabelIdsByCurveId };
  delete nextLabelIdsByCurveId[curveId];
  const removeIdSet = new Set([currentLabelId]);
  const next = current
    .filter((shape) => !removeIdSet.has(shape.id))
    .map((shape) => {
      if (shape.id !== shapeId || shape.type !== "graph2dShape") {
        return shape;
      }

      return withGraphLabelTextShapeIds(shape, nextLabelIdsByCurveId);
    });
  return next;
}

/** Shows or hides the label of an axis. */
export function setGraphAxisLabelVisible(current: OverlayShape[], shapeId: OverlayShapeId, key: OverlayGraphAxisLabelKey, visible: boolean): OverlayShape[] {
  const graphShape = current.find((shape): shape is OverlayGraphShape => (
    shape.id === shapeId && shape.type === "graph2dShape"
  ));
  if (!graphShape) {
    return current;
  }

  const currentLabelIdsByKey = getExistingGraphAxisLabelTextShapeIdsByKey(graphShape, current);
  const currentLabelId = currentLabelIdsByKey[key];
  if (visible) {
    if (currentLabelId) {
      return current;
    }

    const labelShapeEntry = createGraphAxisLabelShapeEntries(graphShape, createOverlayShapeId, { keys: [key] })[0];
    if (!labelShapeEntry) {
      return current;
    }

    const nextLabelIdsByKey = {
      ...currentLabelIdsByKey,
      [key]: labelShapeEntry.shape.id,
    };
    const nextGraph = withGraphAxisLabelTextShapeIds(clearGraphFixedAxisLabels(graphShape), nextLabelIdsByKey);
    const next = current.map((shape) => (shape.id === shapeId ? nextGraph : shape)).concat(labelShapeEntry.shape);
    return next;
  }

  const nextLabelIdsByKey = { ...currentLabelIdsByKey };
  delete nextLabelIdsByKey[key];
  const removeIdSet = new Set(currentLabelId ? [currentLabelId] : []);
  const next = current
    .filter((shape) => !removeIdSet.has(shape.id))
    .map((shape) => {
      if (shape.id !== shapeId || shape.type !== "graph2dShape") {
        return shape;
      }

      return withGraphAxisLabelTextShapeIds(clearGraphFixedAxisLabels(shape), nextLabelIdsByKey);
    });
  return next;
}

/** Writes the label of an axis. An empty one takes the label away. */
export function setGraphAxisLabel(current: OverlayShape[], shapeId: OverlayShapeId, key: OverlayGraphAxisLabelKey, text: string): OverlayShape[] {
  const nextText = text.trim();
  const graphShape = current.find((shape): shape is OverlayGraphShape => (
    shape.id === shapeId && shape.type === "graph2dShape"
  ));
  if (!graphShape) {
    return current;
  }

  const currentLabelIdsByKey = getExistingGraphAxisLabelTextShapeIdsByKey(graphShape, current);
  const currentLabelId = currentLabelIdsByKey[key];
  if (!nextText) {
    const nextLabelIdsByKey = { ...currentLabelIdsByKey };
    delete nextLabelIdsByKey[key];
    const removeIdSet = new Set(currentLabelId ? [currentLabelId] : []);
    const next = current
      .filter((shape) => !removeIdSet.has(shape.id))
      .map((shape) => {
        if (shape.id !== shapeId || shape.type !== "graph2dShape") {
          return shape;
        }

        return withGraphAxisLabelTextShapeIds(clearGraphFixedAxisLabels(shape), nextLabelIdsByKey);
      });
    return next;
  }

  const labelShapeEntry = createGraphAxisLabelShapeEntries(graphShape, () => currentLabelId ?? createOverlayShapeId(), {
    keys: [key],
    labelsByKey: { [key]: nextText },
  })[0];
  if (!labelShapeEntry) {
    return current;
  }

  const nextLabelIdsByKey = {
    ...currentLabelIdsByKey,
    [key]: labelShapeEntry.shape.id,
  };
  const nextGraph = withGraphAxisLabelTextShapeIds(clearGraphFixedAxisLabels(graphShape), nextLabelIdsByKey);
  const nextBeforeSync = current
    .map((shape) => {
      if (shape.id === shapeId) {
        return nextGraph;
      }
      // Graph axis/point/annotation label shapes are always created as "text" (see
      // createGraphAxisLabelShapeEntries etc.); callout is never a graph-owned label, so
      // this stays text-only intentionally.
      if (shape.id !== currentLabelId || shape.type !== "text") {
        return shape;
      }
      return {
        ...shape,
        props: {
          ...shape.props,
          ...getGraphOwnedLabelTextSyncedProps(labelShapeEntry.shape.props),
        },
      } as OverlayShape;
    })
    .concat(currentLabelId ? [] : [labelShapeEntry.shape]);
  return syncGraphOwnedLabelTextShapePositions(nextBeforeSync, nextGraph);
}

/** The spec with its origin at a point of the plot (in the coordinates of the graph's picture), or null outside the plot. */
export function originPickSpec(shape: OverlayGraphShape, svgPoint: OverlayPoint): Graph2DSpec | null {
  const spec = getGraphDisplaySpec(shape);
  const plotBox = getGraphPlotBox(spec);
  const plotWidth = spec.width - plotBox.left - plotBox.right;
  const plotHeight = spec.height - plotBox.top - plotBox.bottom;
  if (plotWidth <= 0 || plotHeight <= 0) {
    return null;
  }
  if (
    svgPoint.x < plotBox.left ||
    svgPoint.x > spec.width - plotBox.right ||
    svgPoint.y < plotBox.top ||
    svgPoint.y > spec.height - plotBox.bottom
  ) {
    return null;
  }
  return moveGraphOriginToRatios(
    spec,
    (svgPoint.x - plotBox.left) / plotWidth,
    (svgPoint.y - plotBox.top) / plotHeight,
  );
}

/**
 * The spec with the closed region at a point filled, or its fill taken away. `null` when the range of the graph
 * cannot be read, `undefined` when no closed region is there.
 */
export function fillPickSpec(shape: OverlayGraphShape, svgPoint: OverlayPoint): Graph2DSpec | null | undefined {
  const spec = getGraphDisplaySpec(shape);
  let range: ReturnType<typeof getGraphNumericRange>;
  try {
    range = getGraphNumericRange(spec);
  } catch {
    return null;
  }
  const graphPoint = unmapGraphPoint(svgPoint.x, svgPoint.y, range, spec, getGraphPlotBox(spec));
  const nextSpec = toggleGraphFillAtPoint(spec, graphPoint, createGraphFillId());
  return nextSpec === spec ? undefined : nextSpec;
}

/**
 * A spec put on the graph as it is, with its size and the places of its own labels following it. `patch` is where the
 * graph goes when it was cropped (`getGraphCropPositionPatch`), and `anchored` hangs it on what is there. With
 * `keepLabels` the labels stay where they are on the page, and those of what was cut away are hidden.
 */
export function setGraphSpec(current: OverlayShape[], shapeId: OverlayShapeId, spec: Graph2DSpec, { patch, keepLabels = false, anchored = (graph) => graph }: {
  patch?: Partial<Pick<OverlayGraphShape, "x" | "y">>; keepLabels?: boolean;
  anchored?(graph: OverlayGraphShape, before: OverlayGraphShape): OverlayGraphShape;
} = {}): OverlayShape[] {
  const graphShape = current.find((shape): shape is OverlayGraphShape => shape.id === shapeId && shape.type === "graph2dShape");
  if (!graphShape) {
    return current;
  }
  const size = getGraphShapeSizeForSpec(graphShape, spec);
  const nextGraph = anchored({ ...graphShape, ...patch, props: { ...graphShape.props, spec, boundsMode: "plot", w: size.w, h: size.h } }, graphShape);
  return syncGraphOwnedLabelTextShapePositions(current.map((shape) => (shape.id === shapeId ? nextGraph : shape)), nextGraph, { preserveExistingPositions: keepLabels });
}
