import { resolveChartData, type SigmaChartSpec } from "@/features/document";
import type { InsertTool } from "./interaction-mode";
import { clamp } from "./math";
import { createChartShapeProps, getChartBoundsForTable } from "./shapes/chart";
import type { OverlayPoint, OverlayShape, OverlayShapeId } from "./types";

type OverlayTableShape = Extract<OverlayShape, { type: "tableShape" }>;
type OverlayChartShape = Extract<OverlayShape, { type: "chartShape" }>;

/**
 * How a chart is made of a table, and its settings, apart from the canvas. The editor of the material runs them on its
 * own shapes and the notebook on the shapes of the document, so that a chart made or changed in either is the same
 * (as `graph-shape-edits.ts` does for graphs).
 */

/** The insert tool and the drag which make the chart of a table: directly beneath the table, inside the canvas. */
export function chartInsertForTable(table: OverlayTableShape, canvas: { width: number; height: number }): { tool: InsertTool; start: OverlayPoint; end: OverlayPoint } {
  const bounds = getChartBoundsForTable({ x: table.x, y: table.y, w: table.props.w, h: table.props.h });
  const x = clamp(bounds.x, 0, Math.max(0, canvas.width - bounds.w));
  const y = clamp(bounds.y, 0, Math.max(0, canvas.height - bounds.h));
  const { spec, dataSnapshot } = createChartShapeProps(table.props.table, table.id, bounds.w, bounds.h);
  return {
    tool: { kind: "insert", command: "chart", chart: { sourceTableShapeId: table.id, spec, dataSnapshot } },
    start: { x, y },
    end: { x: x + bounds.w, y: y + bounds.h },
  };
}

/** What the settings of a chart show of it. `linked` is false once its table is gone, and its data is the last it had. */
export function chartSettingsView(chart: OverlayChartShape, shapes: readonly OverlayShape[]) {
  const { sourceTableShapeId, spec } = chart.props;
  const source = sourceTableShapeId ? shapes.find((shape) => shape.id === sourceTableShapeId) : undefined;
  const table = source?.type === "tableShape" ? source.props.table : null;
  return { shapeId: chart.id, spec, data: resolveChartData(chart.props, table), linked: table !== null };
}

export function setChartSpec(shapes: readonly OverlayShape[], shapeId: OverlayShapeId, spec: SigmaChartSpec): OverlayShape[] {
  return shapes.map((shape) => (
    shape.id === shapeId && shape.type === "chartShape"
      ? { ...shape, props: { ...shape.props, spec } }
      : shape
  ));
}
