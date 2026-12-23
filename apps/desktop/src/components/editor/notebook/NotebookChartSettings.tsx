import { useMemo } from "react";
import { ChartSettingsPanel } from "@/components/editor/ChartSettingsPanel";
import { syncChartDataSnapshots, type SigmaChartSpec, type SigmaDocument } from "@/features/document";
import { createId } from "@/lib/id";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { chartSettingsView, setChartSpec } from "../overlay-canvas/chart-shape-edits";

type Change = (change: (doc: SigmaDocument) => SigmaDocument, options?: { historyGroup?: string }) => boolean;

/** The settings of a chart on the paper: the panel of the editor of the material and its changes, written into the note. */
export function NotebookChartSettings({ doc, shapeId, commit, close }: { doc: SigmaDocument; shapeId: string; commit: Change; close(): void }) {
  /** All changes made while the panel is open are one step of undo. */
  const group = useMemo(() => createId("chart_settings"), []);
  const shapes = inkShapes(doc), chart = shapes.find(s => s.id === shapeId);
  if (chart?.type !== "chartShape") return null;
  // The data which is kept with the chart is read from the table in another way after some of these changes.
  const change = (spec: SigmaChartSpec) => commit(d => withInkShapes(d, syncChartDataSnapshots(setChartSpec(inkShapes(d), shapeId, spec))), { historyGroup: group });
  return <ChartSettingsPanel chart={{ ...chartSettingsView(chart, shapes), onSpecChange: change }} onSpecChange={(_, spec) => change(spec)} onClose={close} fitVisibleViewport/>;
}
