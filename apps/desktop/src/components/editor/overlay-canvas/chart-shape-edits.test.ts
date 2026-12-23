import { describe, expect, it } from "vitest";
import type { OverlayShape } from "@/features/document";
import { chartInsertForTable, chartSettingsView, setChartSpec } from "./chart-shape-edits";
import { buildInsertShape } from "./shapes/create-shape";
import { CHART_CREATE_GAP_PX } from "./shapes/chart";

const origin = { x: 0, y: 0 };
function table(x: number, y: number) {
  const made = buildInsertShape({ kind: "insert", command: "table" }, { x, y }, { x: x + 300, y: y + 120 }, "table");
  if (made?.type !== "tableShape") throw new Error("Expected a table");
  return made;
}
function chartOf(source: ReturnType<typeof table>, canvas = { width: 800, height: 1000 }) {
  const { tool, start, end } = chartInsertForTable(source, canvas);
  const made = buildInsertShape(tool, start, end, "chart");
  if (made?.type !== "chartShape") throw new Error("Expected a chart");
  return made;
}

describe("chartInsertForTable", () => {
  it("makes a chart as wide as the table, directly beneath it", () => {
    const source = table(100, 200), chart = chartOf(source);
    expect(chart).toMatchObject({ x: 100, y: 200 + source.props.h + CHART_CREATE_GAP_PX, props: { w: source.props.w, sourceTableShapeId: "table" } });
  });

  it("keeps the chart inside the canvas", () => {
    const chart = chartOf(table(700, 950));
    expect(chart.x + chart.props.w).toBe(800);
    expect(chart.y + chart.props.h).toBe(1000);
  });

  it("starts at the edge of a canvas which is smaller than the chart", () => {
    expect(chartOf(table(100, 200), { width: 50, height: 50 })).toMatchObject(origin);
  });
});

describe("chartSettingsView", () => {
  const source = table(100, 200), chart = chartOf(source);

  it("reads the data from the table while it is there", () => {
    expect(chartSettingsView(chart, [source, chart])).toMatchObject({ shapeId: "chart", spec: chart.props.spec, linked: true });
  });

  it("shows the data which the chart has kept once the table is gone", () => {
    const kept = { labels: ["A"], series: [{ id: "c1", name: "数学", values: [10] }] };
    const alone = { ...chart, props: { ...chart.props, dataSnapshot: kept } };
    expect(chartSettingsView(alone, [alone])).toMatchObject({ linked: false, data: kept });
  });
});

describe("setChartSpec", () => {
  it("changes only the chart which is meant", () => {
    const source = table(100, 200), chart = chartOf(source), other = { ...chartOf(source), id: "other" };
    const shapes: OverlayShape[] = [source, chart, other], next = setChartSpec(shapes, "chart", { ...chart.props.spec, kind: "pie" });
    expect(next[1]).toMatchObject({ id: "chart", props: { spec: { kind: "pie" } } });
    expect([next[0], next[2]]).toEqual([source, other]);
  });
});
