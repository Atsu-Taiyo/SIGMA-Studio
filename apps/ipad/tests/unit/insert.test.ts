// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import { buildInsertion, INSERT_TOOLS, toolDefinitions } from "../../ai/insert";

// Run from apps/desktop: pnpm exec vitest run --root ../ipad --config "$PWD/vitest.config.ts" tests/unit
const note = () => createBlankDocument("note");
const call = (name: string, args: object, id = "call_1") => ({ id, name, arguments: JSON.stringify(args) });

describe("the tools SIGMA AI may call on the iPad", () => {
  it("are the four that add, with the desktop's schemas, small enough for the relay", () => {
    const tools = toolDefinitions();
    expect(tools.map(tool => tool.function.name)).toEqual([...INSERT_TOOLS]);
    const graph = tools.find(tool => tool.function.name === "insert_graph")!.function.parameters as { properties: Record<string, unknown> };
    expect(Object.keys(graph.properties)).toEqual(expect.arrayContaining(["curves", "graphViewBox", "axes", "points"]));
    expect(Object.keys(graph.properties)).not.toEqual(expect.arrayContaining(["x"]));
    expect(JSON.stringify(graph)).toContain("\"expr\"");
    expect(JSON.stringify(tools).length).toBeLessThan(64 * 1024);
  });

  it("make a graph on a copy of the note, and say what it was made from", async () => {
    const doc = note();
    const built = await buildInsertion(doc, [call("insert_graph", {
      curves: [{ id: "f", expr: "x^2-2*x" }], graphViewBox: { xMin: "-2", xMax: "4", yMin: "-2", yMax: "6" },
    })]);
    expect(built.results).toEqual([{ id: "call_1", text: expect.stringContaining("preview") }]);
    const insertion = built.insertion!;
    expect(insertion.shapes.map(shape => shape.type)).toContain("graph2dShape");
    expect(insertion.blocks).toEqual([]);
    // As the answer writes math, not as the program's expression.
    expect(insertion.readings).toEqual(["y=x^{2} - 2 x", "-2\\le x\\le 4,\\ -2\\le y\\le 6"]);
    // The graph of a textbook: O, and the exact top and intercept.
    expect(insertion.shown).toEqual(["O", "(1,\\,-1)", "2"]);
    // The note itself is as it was.
    expect(doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).toEqual([]);
  });

  it("make a triangle with its sides, a table, and text with math", async () => {
    const built = await buildInsertion(note(), [
      call("insert_shape", { kind: "polyline", closed: true, points: [{ x: 0, y: 114 }, { x: 152, y: 114 }, { x: 0, y: 0 }] }, "a"),
      call("insert_table", { kind: "plain", cells: [["x", "0", "1"], ["y", "1", "3"]] }, "b"),
      call("insert_content", { markdown: "$$x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}$$" }, "c"),
    ]);
    expect(built.results.map(result => result.text)).toEqual([expect.stringContaining("preview"), expect.stringContaining("preview"), expect.stringContaining("preview")]);
    const types = built.insertion!.shapes.map(shape => shape.type);
    expect(types).toEqual(expect.arrayContaining(["tableShape"]));
    expect(types.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(built.insertion!.blocks)).toContain("\\frac");
    expect(built.insertion!.markdown).toEqual(["$$x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}$$"]);
  });

  it("tell the model what was wrong, and make nothing of it", async () => {
    const built = await buildInsertion(note(), [
      call("insert_graph", { curves: [{ id: "f" }] }, "a"),
      call("delete_block", { blockId: "x" }, "b"),
      { id: "c", name: "insert_content", arguments: "not json" },
    ]);
    expect(built.insertion).toBeUndefined();
    expect(built.results.map(result => result.text)).toEqual([
      expect.stringMatching(/^Not made: curves\.0\.expr/), expect.stringMatching(/^Not made: Unknown tool/), expect.stringMatching(/^Not made: /)]);
  });
});
