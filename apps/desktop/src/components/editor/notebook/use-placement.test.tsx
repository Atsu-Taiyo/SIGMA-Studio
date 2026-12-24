// @vitest-environment happy-dom
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { Graph2DSpec, OverlayPoint, OverlayShape, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { originPickSpec } from "../overlay-canvas/graph-shape-edits";
import { graphSvgPointFromClient } from "../overlay-canvas/interaction-geometry";
import type { OverlayGraphShape } from "../overlay-canvas/types";
import { DEFAULT_TOOL_STATE, nextToolState, type PlacedPart, type ToolEvent, type ToolState } from "./tool-state";
import type { Sketch } from "./use-figure-tool";
import { usePlacement } from "./use-placement";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const canvas = document.createElement("div");
Object.defineProperties(canvas, { offsetWidth: { value: 794 }, offsetHeight: { value: 1123 } });

let root: Root | undefined;
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; });

/** The notebook around it: a note, the tools, and what is seen of the area. */
async function notebook(first: ToolEvent, before: ToolState = DEFAULT_TOOL_STATE) {
  const now = { doc: createBlankDocument() as SigmaDocument, state: nextToolState(before, first).state, shown: undefined as Sketch | undefined,
    groups: [] as string[], done: [] as string[], refuse: false, placement: undefined as unknown as ReturnType<typeof usePlacement> };
  let draw = () => {};
  function Notebook() {
    const [, again] = useState(0), view = useRef({ show: (sketch?: Sketch) => { now.shown = sketch; } });
    draw = () => again(n => n + 1);
    now.placement = usePlacement({ placing: now.state.placing, doc: now.doc, canvas, view, done: shape => { now.done.push(shape.id); },
      act: event => { now.state = nextToolState(now.state, event).state; draw(); },
      commit: (change, { historyGroup }) => { if (now.refuse) return false; now.doc = change(now.doc); now.groups.push(historyGroup); draw(); return true; } });
    return null;
  }
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Notebook/>));
  const sketch = (points: OverlayPoint[], state: "drawn" | "lifted" | "off", tapped = false) => act(async () => now.placement.sketch(points, state, tapped));
  return Object.assign(now, {
    sketch,
    shapes: () => inkShapes(now.doc),
    async pull(from: OverlayPoint, to: OverlayPoint) { await sketch([from, to], "drawn"); await sketch([from, to], "lifted"); },
    async tap(at: OverlayPoint) { await sketch([at, { x: at.x + 5, y: at.y - 5 }], "lifted", true); },
    pick: (spec?: Graph2DSpec) => act(async () => now.placement.pick(spec)),
    change: (doc: SigmaDocument) => act(async () => { now.doc = doc; draw(); }),
    escape: () => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })); }),
  });
}
const A = { x: 160, y: 180 }, B = { x: 460, y: 380 };
/** Rows, columns and the shape itself have IDs of their own each time. */
const nameless = (shape: OverlayShape) => JSON.parse(JSON.stringify(shape, (key, value) => ["id", "rowId", "columnId"].includes(key) ? undefined : value));

describe("a part on its way to the paper", () => {
  it("shows the area while it is pulled, makes a graph of it, and waits for its origin", async () => {
    const note = await notebook({ type: "place", part: "graph" });
    await note.sketch([A, { x: 300, y: 260 }], "drawn");
    expect(note.shown).toEqual({ area: { tool: { kind: "insert", command: "graph" }, start: A, current: { x: 300, y: 260 } } });
    expect(note.shapes()).toEqual([]);
    await note.pull(A, B);
    expect(note.shown).toBeUndefined();
    const [graph] = note.shapes() as OverlayGraphShape[];
    expect(graph).toMatchObject({ type: "graph2dShape", x: 160, y: 180, props: { w: 300, h: 200 } });
    expect(note.state.placing).toMatchObject({ part: "graph", origin: graph.id });
    expect(note.done).toEqual([]);
    // Measured in the app on the Mac for the same area, and a click on (235, 330).
    await note.pick(originPickSpec(graph, graphSvgPointFromClient(graph, 235, 330, (x, y) => ({ x, y }))!)!);
    const { viewBox, width, height } = (note.shapes()[0] as OverlayGraphShape).props.spec;
    expect([viewBox.xMin, viewBox.xMax, viewBox.yMin, viewBox.yMax].map(Number)).toEqual([-2.5, 7.5, -1.66666, 4.99998].map(n => expect.closeTo(n, 3)));
    expect([width, height]).toEqual([364, 252]);
    // The tool before is back, the graph is chosen, and all of it is one step of undo.
    expect(note.state).toBe(DEFAULT_TOOL_STATE);
    expect(note.done).toEqual([graph.id]);
    expect(new Set(note.groups).size).toBe(1);
    expect(note.groups).toHaveLength(2);
    expect(inkShapes(parseSigmaDocument(JSON.parse(JSON.stringify(note.doc))))).toEqual(note.shapes());
  });

  it("leaves the origin in the middle when none is picked", async () => {
    const note = await notebook({ type: "place", part: "graph" });
    await note.pull(A, B);
    const [graph] = note.shapes();
    await note.pick();
    expect(note.shapes()).toEqual([graph]);
    expect(note.state).toBe(DEFAULT_TOOL_STATE);
    expect(note.done).toEqual([graph.id]);
  });

  for (const part of ["graph", "graph3d", "table", "variation"] as const) {
    it(`${part}: the area is the same from any corner, and goes on beyond the edge of the paper`, async () => {
      const made: OverlayShape[] = [];
      for (const [from, to] of [[A, B], [B, A], [{ x: A.x, y: B.y }, { x: B.x, y: A.y }], [{ x: B.x, y: A.y }, { x: A.x, y: B.y }]]) {
        const note = await notebook({ type: "place", part });
        await note.pull(from, to);
        expect(note.shapes()).toHaveLength(1);
        made.push(note.shapes()[0]);
        await act(async () => root!.unmount());
      }
      // The rows and columns of a table are counted from where the pull began, so that it lies at that corner.
      if (part !== "table") for (const other of made.slice(1)) expect(nameless(other)).toEqual(nameless(made[0]));
      const note = await notebook({ type: "place", part });
      await note.pull({ x: 700, y: 1000 }, { x: 900, y: 1300 });
      expect(note.shapes()[0]).toMatchObject({ x: 700, y: 1000 });
      expect((note.shapes()[0].props as { w: number }).w).toBeGreaterThan(94);
    });
  }

  it("makes nothing of a tap or of a pull too short to be one, and the tool before is back", async () => {
    for (const part of ["graph", "graph3d"] as const) for (const short of [(note: Awaited<ReturnType<typeof notebook>>) => note.tap(A), (note: Awaited<ReturnType<typeof notebook>>) => note.pull(A, { x: A.x + 3, y: A.y + 2 })]) {
      const note = await notebook({ type: "place", part });
      await short(note);
      expect(note.shapes()).toEqual([]);
      expect(note.groups).toEqual([]);
      expect(note.state).toBe(DEFAULT_TOOL_STATE);
      await act(async () => root!.unmount());
    }
  });

  it("puts a table where a tap lands, however the finger rolls, and opens its cells", async () => {
    for (const [part, w, h] of [["table", 128, 72], ["variation", 260, 124]] as const) {
      const note = await notebook({ type: "place", part });
      await note.tap(A);
      const [table] = note.shapes();
      expect(table).toMatchObject({ type: "tableShape", ...A, props: { w, h } });
      expect(note.done).toEqual([table.id]);
      expect(note.state).toBe(DEFAULT_TOOL_STATE);
      await act(async () => root!.unmount());
    }
  });

  it("counts the cells of a table along the pull", async () => {
    const note = await notebook({ type: "place", part: "table" });
    await note.pull({ x: 200, y: 240 }, { x: 470, y: 400 });
    // Measured in the app on the Mac: four rows of four.
    expect(note.shapes()[0]).toMatchObject({ x: 200, y: 240, props: { w: 256, h: 144 } });
  });

  it("a second finger or a palm calls off the area, and the next one is pulled anew", async () => {
    const note = await notebook({ type: "place", part: "graph" });
    const { state } = note;
    await note.sketch([A, B], "drawn");
    await note.sketch([A, B], "off");
    expect(note.shown).toBeUndefined();
    expect(note.shapes()).toEqual([]);
    expect(note.state).toBe(state);
    await note.pull(A, B);
    expect(note.shapes()).toHaveLength(1);
  });

  it("Escape calls off the area which is being pulled, then the question for the origin, and at last the part", async () => {
    const note = await notebook({ type: "place", part: "graph" });
    const { state } = note;
    await note.sketch([A, { x: 300, y: 260 }], "drawn");
    await note.escape();
    expect(note.shown).toBeUndefined();
    // The hand goes on, and lifts: this area is over.
    await note.pull(A, B);
    expect(note.shapes()).toEqual([]);
    expect(note.state).toBe(state);
    await note.pull(A, B);
    expect(note.state.placing?.origin).toBe(note.shapes()[0].id);
    // The graph keeps its origin in the middle, and the next one can be pulled.
    const [graph] = note.shapes();
    await note.escape();
    expect(note.shapes()).toEqual([graph]);
    expect(note.state).toEqual(state);
    expect(note.done).toEqual([]);
    await note.pull(A, B);
    expect(note.shapes()).toHaveLength(2);
    await note.escape();
    await note.escape();
    expect(note.state).toBe(DEFAULT_TOOL_STATE);
    expect(note.shapes()).toHaveLength(2);
    // Later the key is no longer its own.
    const key = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    window.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(false);
  });

  it("asks for the area anew when the graph is gone before its origin was picked", async () => {
    const note = await notebook({ type: "place", part: "graph" }), empty = note.doc, area = note.state;
    await note.pull(A, B);
    expect(note.state.placing?.origin).toBeTruthy();
    // Something else changes in the note: the graph is still there.
    await note.change(withInkShapes(note.doc, inkShapes(note.doc).map(shape => ({ ...shape, x: shape.x + 1 }))));
    expect(note.state.placing?.origin).toBeTruthy();
    await note.change(empty);
    expect(note.state).toEqual(area);
  });

  it("makes a graph of the axes among the figures, and gives the figures back", async () => {
    const shape = nextToolState(DEFAULT_TOOL_STATE, { type: "choose", tool: "shape" }).state;
    const note = await notebook({ type: "placed" }, shape);
    expect(note.state.placing).toBeUndefined();
    await note.pull(A, B);
    expect(note.state.placing).toMatchObject({ part: "graph", origin: note.shapes()[0].id });
    await note.change(createBlankDocument());
    expect(note.state).toEqual(shape);
  });

  it("puts nothing on a note which takes no changes", async () => {
    const note = await notebook({ type: "place", part: "graph" });
    note.refuse = true;
    await note.pull(A, B);
    expect(note.shapes()).toEqual([]);
    expect(note.state).toBe(DEFAULT_TOOL_STATE);
    expect(note.done).toEqual([]);
  });

  it("gives each table rows and columns of its own", async () => {
    const ids: string[] = [];
    for (const part of ["table", "variation"] as PlacedPart[]) for (let i = 0; i < 2; i++) {
      const note = await notebook({ type: "place", part });
      await note.tap(A);
      const table = note.shapes()[0];
      if (table.type !== "tableShape") throw new Error("Expected a table");
      ids.push(...table.props.table.rows.map(row => row.id), ...table.props.table.columns.map(column => column.id));
      await act(async () => root!.unmount());
    }
    expect(new Set(ids).size).toBe(ids.length);
  });
});
