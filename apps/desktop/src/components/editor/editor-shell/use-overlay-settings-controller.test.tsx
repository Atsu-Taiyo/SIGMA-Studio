// @vitest-environment happy-dom
import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createEmptyEditorDocument } from "@/lib/blank-document";
import { createGraph2DSpecPreset } from "@/lib/graph2d";
import { LETTERS, lettersAtOnce } from "../../../../tests/helpers/letters-at-once";
import { SELECT_OVERLAY_CHART_EVENT, SELECT_OVERLAY_GRAPH_EVENT, type SelectedOverlayChart, type SelectedOverlayGraph } from "../EditorSettings";
import { Graph3DSettingsPanelHost, SELECT_OVERLAY_GRAPH3D_EVENT } from "../Graph3DSettingsPanel";
import { useOverlaySettingsController } from "./use-overlay-settings-controller";

const doc = createEmptyEditorDocument(), getDocument = () => doc;
/** What the canvas tells is made anew each time, with its callbacks. */
const graph = (shapeId = "graph") => ({
  shapeId, spec: createGraph2DSpecPreset("blank"), axisLabelShapeIdsByKey: {}, axisLabelTextsByKey: {}, formulaLabelShapeIds: [],
  formulaLabelShapeIdsByCurveId: {}, pickingOrigin: false, pickingFill: false, onSpecChange: vi.fn(),
}) as unknown as SelectedOverlayGraph;
const chart = (shapeId = "chart") => ({
  shapeId, linked: true, spec: { kind: "bar", sourceShapeId: "table" }, data: { labels: [], series: [] }, onSpecChange: vi.fn(),
}) as unknown as SelectedOverlayChart;

const drawn = vi.fn();
let root: Root, write: (letter: number) => void, now: ReturnType<typeof useOverlaySettingsController>;
const tell = (graph: SelectedOverlayGraph | null, chart: SelectedOverlayChart | null) => {
  window.dispatchEvent(new CustomEvent(SELECT_OVERLAY_GRAPH_EVENT, { detail: graph }));
  window.dispatchEvent(new CustomEvent(SELECT_OVERLAY_CHART_EVENT, { detail: chart }));
  window.dispatchEvent(new CustomEvent(SELECT_OVERLAY_GRAPH3D_EVENT, { detail: null }));
};
const nothing = () => {};
/** The shell holds what is written, and its canvas tells what is chosen again with each change of its shapes. */
function Shell({ chosen }: { chosen?: "graph" | "chart" }) {
  const [letter, setLetter] = useState(0), controller = useOverlaySettingsController(doc, getDocument);
  drawn();
  useEffect(() => { write = setLetter; now = controller; }, [controller]);
  useEffect(() => tell(chosen === "graph" ? graph() : null, chosen === "chart" ? chart() : null), [letter, chosen]);
  return <Graph3DSettingsPanelHost shapeId={null} onClose={nothing} onUndo={nothing} onRedo={nothing}/>;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.createElement("div"));
});
afterEach(() => act(() => root.unmount()));

it.each([undefined, "graph", "chart"] as const)("is drawn once with each letter, however fast they come, with %s chosen", chosen => {
  act(() => root.render(<Shell chosen={chosen}/>));
  drawn.mockClear();
  lettersAtOnce(letter => write(letter));
  expect(drawn).toHaveBeenCalledTimes(LETTERS);
  expect([now.selectedOverlayGraph?.shapeId, now.selectedOverlayChart?.shapeId]).toEqual([chosen === "graph" ? "graph" : undefined, chosen === "chart" ? "chart" : undefined]);
});

it("follows what is chosen on the canvas", () => {
  act(() => root.render(<Shell/>));
  const chosen = () => [now.selectedOverlayGraph?.shapeId, now.selectedOverlayChart?.shapeId];
  act(() => tell(graph("a"), null));
  expect(chosen()).toEqual(["a", undefined]);
  act(() => tell(graph("b"), null));
  expect(chosen()).toEqual(["b", undefined]);
  act(() => tell(null, chart("c")));
  expect(chosen()).toEqual([undefined, "c"]);
  act(() => { now.setSelectedOverlayChart(null); });
  expect(chosen()).toEqual([undefined, undefined]);
  // What was taken away from outside counts as well: the same chart is news again.
  act(() => tell(null, chart("c")));
  expect(chosen()).toEqual([undefined, "c"]);
});
