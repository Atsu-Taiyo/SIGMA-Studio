import { describe, expect, it } from "vitest";
import {
  DEFAULT_TOOL_STATE, inputMode, isPencilTool, NOTEBOOK_TOOLS, nextToolState, readToolState, ToolStore,
  type NotebookTool, type PencilAction, type ToolEvent, type ToolState,
} from "./tool-state";

const tools = NOTEBOOK_TOOLS.map(t => t.id);
const pencilTools = tools.filter(isPencilTool);
const states: ToolState[] = tools.flatMap(tool => pencilTools.filter(p => p !== tool).map(previous => ({ tool, previous })));
const actions: PencilAction[] = ["eraser", "previous", "options", "palette", "nothing"];
const events: ToolEvent[] = [...tools.map(tool => ({ type: "choose", tool }) as const), ...actions.map(action => ({ type: "pencil", action }) as const), { type: "resume" }];
const name = ({ tool, previous }: ToolState) => `${tool}(${previous})`;
const said = (e: ToolEvent) => e.type === "choose" ? "choose " + e.tool : e.type === "pencil" ? "pencil " + e.action : "resume";

const withOptions: NotebookTool[] = ["pen", "highlighter", "tape", "shape", "lasso"];
/** The table: for each state and event, the next state and what is shown. */
function expected(state: ToolState, event: ToolEvent): { tool: NotebookTool; options?: boolean; palette?: boolean } {
  const { tool, previous } = state;
  const text = tool === "text";
  switch (event.type) {
    case "choose": return event.tool === tool ? { tool, options: withOptions.includes(tool) } : { tool: event.tool };
    case "resume": return { tool: text ? previous : tool };
    case "pencil":
      if (event.action === "nothing") return { tool };
      if (event.action === "palette") return { tool, palette: true };
      if (event.action === "options") return text ? { tool: previous } : { tool, options: withOptions.includes(tool) };
      if (event.action === "previous") return { tool: previous };
      return { tool: tool === "eraser" ? previous : "eraser" };
  }
}

describe("the tool in hand", () => {
  for (const state of states) for (const event of events) {
    it(`${name(state)} + ${said(event)}`, () => {
      const { state: next, effect } = nextToolState(state, event);
      const want = expected(state, event);
      expect(next.tool).toBe(want.tool);
      expect(effect === "options").toBe(!!want.options);
      expect(effect === "palette").toBe(!!want.palette);
      // The tool to go back to is a tool of the pencil and never the one in hand.
      expect(isPencilTool(next.previous)).toBe(true);
      expect(next.previous).not.toBe(next.tool);
      // Leaving a pencil tool remembers it.
      if (next.tool !== state.tool && isPencilTool(state.tool)) expect(next.previous).toBe(state.tool);
      // An unchanged state is the same object, so that nothing is drawn again.
      if (next.tool === state.tool && next.previous === state.previous) expect(next).toBe(state);
    });
  }

  it("never goes to the text from the side of the pencil", () => {
    for (const state of states) for (const action of actions) {
      const { state: next } = nextToolState(state, { type: "pencil", action });
      if (state.tool !== "text") expect(next.tool).not.toBe("text");
    }
  });

  it("two taps of the pencil from the text go to the eraser and back to the pen", () => {
    let state: ToolState = { tool: "pen", previous: "eraser" };
    for (const event of [{ type: "choose", tool: "text" }, { type: "pencil", action: "eraser" }, { type: "pencil", action: "eraser" }] as const)
      state = nextToolState(state, event).state;
    expect(state.tool).toBe("pen");
  });

  it("derives everything else from the tool", () => {
    for (const tool of tools) {
      const mode = inputMode(tool);
      expect(mode.tool).toBe(tool);
      expect(mode.editable).toBe(tool === "text");
      expect(mode.scribble).toBe(tool === "text");
      expect(mode.pen).toBe(tool === "text" ? "type" : "draw");
    }
  });
});

describe("the tool as it was left", () => {
  const memory = () => { const items = new Map<string, string>(); return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => { items.set(k, v); }, items }; };
  it("is kept and read back", () => {
    const storage = memory();
    new ToolStore(storage).dispatch({ type: "choose", tool: "lasso" });
    expect(new ToolStore(storage).get()).toEqual({ tool: "lasso", previous: "pen" });
  });
  it("comes from where the colors were kept before", () => {
    expect(readToolState(null, JSON.stringify({ tool: "highlighter", kind: "pen" }))).toEqual({ tool: "highlighter", previous: "eraser" });
  });
  it("falls back to the pen", () => {
    expect(readToolState("{")).toEqual(DEFAULT_TOOL_STATE);
    expect(readToolState(JSON.stringify({ tool: "hand", previous: "text" }))).toEqual(DEFAULT_TOOL_STATE);
    expect(readToolState(JSON.stringify({ tool: "eraser", previous: "eraser" }))).toEqual({ tool: "eraser", previous: "pen" });
  });
  it("tells the ones who listen only when it changes", () => {
    const store = new ToolStore(memory());
    let heard = 0;
    store.subscribe(() => heard++);
    expect(store.dispatch({ type: "choose", tool: "pen" })).toBe("options");
    store.dispatch({ type: "pencil", action: "nothing" });
    expect(heard).toBe(0);
    store.dispatch({ type: "pencil", action: "eraser" });
    expect(heard).toBe(1);
  });
});
