import { describe, expect, it } from "vitest";
import {
  BAR_TOOLS, barOf, DEFAULT_TOOL_STATE, inputMode, isWriteKind, NOTEBOOK_TOOLS, nextToolState, readToolState, toolOf, ToolStore,
  WRITE_KINDS, type Hand, type PencilAction, type PencilHand, type PlacedPart, type ToolEvent, type ToolState, type WriteKind,
} from "./tool-state";

const hands: Hand[] = [...WRITE_KINDS, "shape", "eraser", "lasso", "text", "pointer"];
const pencilHands = hands.filter((h): h is PencilHand => h !== "text");
const make = (hand: Hand, previous: PencilHand, kind: WriteKind): ToolState => ({ hand, tool: toolOf(hand), kind, previous });
const states: ToolState[] = hands.flatMap(hand => pencilHands.filter(p => p !== hand).flatMap(previous =>
  (isWriteKind(hand) ? [hand] : WRITE_KINDS).map(kind => make(hand, previous, kind))));
const actions: PencilAction[] = ["eraser", "previous", "options", "palette", "nothing"];
const parts: PlacedPart[] = ["graph", "graph3d", "table", "variation"];
const events: ToolEvent[] = [
  ...BAR_TOOLS.map(tool => ({ type: "choose", tool }) as const),
  ...hands.map(hand => ({ type: "hand", hand }) as const),
  ...actions.map(action => ({ type: "pencil", action }) as const),
  { type: "edit" },
  { type: "edited" },
  { type: "erased" },
  { type: "resume" },
  ...parts.map(part => ({ type: "place", part }) as const),
  { type: "origin", id: "graph_a" },
  { type: "again" },
  { type: "placed" },
];
const name = ({ hand, previous, kind }: ToolState) => `${hand}(${previous},${kind})`;
const said = (e: ToolEvent) => e.type === "choose" ? "choose " + e.tool : e.type === "hand" ? "hand " + e.hand : e.type === "pencil" ? "pencil " + e.action : e.type === "place" ? "place " + e.part : e.type;

/** The table: for each state and event, what is in hand next and whether the arc opens. */
function expected(state: ToolState, event: ToolEvent): { hand: Hand; palette?: boolean } {
  const { hand, previous, kind } = state;
  const text = hand === "text";
  switch (event.type) {
    case "choose": return { hand: event.tool === "write" ? (isWriteKind(hand) ? hand : kind) : event.tool };
    case "hand": return { hand: event.hand };
    case "edit": return { hand: "text" };
    // Only an editing which a tap began ends by itself (below).
    case "edited": return { hand };
    // Only the eraser is borrowed.
    case "erased": return { hand: hand === "eraser" ? previous : hand };
    case "resume": return { hand: text ? previous : hand };
    // A part is drawn over the paper like a figure.
    case "place": case "origin": return { hand: "shape" };
    case "again": case "placed": return { hand };
    case "pencil":
      if (event.action === "nothing") return { hand };
      if (event.action === "palette" || event.action === "options") return { hand, palette: true };
      if (event.action === "previous") return { hand: previous };
      return { hand: hand === "eraser" ? previous : "eraser" };
  }
}

describe("the tool in hand", () => {
  for (const state of states) for (const event of events) {
    it(`${name(state)} + ${said(event)}`, () => {
      const { state: next, effect } = nextToolState(state, event);
      const want = expected(state, event);
      expect(next.hand).toBe(want.hand);
      expect(effect === "palette").toBe(!!want.palette);
      // The page draws with the tool of the hand, and "write" remembers the last kind.
      expect(next.tool).toBe(toolOf(next.hand));
      if (isWriteKind(next.hand)) expect(next.kind).toBe(next.hand); else expect(next.kind).toBe(state.kind);
      // The tool to go back to is a tool of the pencil and never the one in hand.
      expect(next.previous).not.toBe("text");
      expect(next.previous).not.toBe(next.hand);
      // Leaving a pencil tool remembers it.
      if (next.hand !== state.hand && state.hand !== "text") expect(next.previous).toBe(state.hand);
      // An unchanged state is the same object, so that nothing is drawn again.
      if (next.hand === state.hand && !next.placing) expect(next).toBe(state);
      expect(!!next.placing).toBe(event.type === "place" || event.type === "origin");
    });
  }

  describe("while the body is edited which a finger tapped", () => {
    const visits = states.filter(s => s.hand !== "text").map(state => ({ before: state, visit: nextToolState(state, { type: "edit" }).state }));
    it("keeps the tool of the pencil, and gives it back when the editing ends", () => {
      for (const { before, visit } of visits) {
        expect(visit).toMatchObject({ hand: "text", tool: "text", previous: before.hand, visit: true });
        expect(nextToolState(visit, { type: "edit" }).state).toBe(visit);
        const { state: after } = nextToolState(visit, { type: "edited" });
        expect(after).toMatchObject({ hand: before.hand, tool: before.tool, kind: before.kind });
        expect(after.visit).toBeUndefined();
      }
    });
    it("a tool which is chosen meanwhile stays, the text as well", () => {
      for (const { visit } of visits) for (const event of [{ type: "choose", tool: "text" }, { type: "hand", hand: "text" }, { type: "choose", tool: "lasso" }, { type: "pencil", action: "eraser" }] as const) {
        const { state: next } = nextToolState(visit, event);
        expect(next.visit).toBeUndefined();
        expect(nextToolState(next, { type: "edited" }).state).toBe(next);
      }
    });
    it("opening the tools again starts with the tool of the pencil", () => {
      for (const { before, visit } of visits) expect(nextToolState(visit, { type: "resume" }).state.hand).toBe(before.hand);
    });
  });

  describe("an eraser which was only borrowed", () => {
    const takes = [{ type: "choose", tool: "eraser" }, { type: "hand", hand: "eraser" }, { type: "pencil", action: "eraser" }] as const;
    it("gives back the tool before it, however it was taken up", () => {
      for (const state of states.filter(s => s.hand !== "eraser")) for (const event of takes) {
        const borrowed = nextToolState(state, event).state;
        expect(borrowed.hand).toBe("eraser");
        const { state: after, effect } = nextToolState(borrowed, { type: "erased" });
        expect(after).toMatchObject({ hand: state.hand, tool: state.tool, kind: state.kind });
        expect(after.fromText).toBeUndefined();
        expect(effect).toBeUndefined();
        // It is over: nothing is given back twice.
        expect(nextToolState(after, { type: "erased" }).state).toBe(after);
      }
    });
    it("leaves the text as if it had never been taken, and the pencil goes to its own tool from it", () => {
      for (const state of states.filter(s => s.hand === "text")) for (const event of takes) {
        const borrowed = nextToolState(state, event).state, own = state.previous === "eraser" ? state.kind : state.previous;
        expect(nextToolState(borrowed, { type: "erased" }).state).toEqual({ ...state, previous: own });
        // The side of the pencil never goes to the text.
        expect(nextToolState(borrowed, { type: "pencil", action: "previous" }).state.hand).toBe(own);
      }
    });
    it("gives back the tool of the pencil where a finger was only editing the body", () => {
      for (const state of states.filter(s => s.hand !== "text" && s.hand !== "eraser")) {
        const visit = nextToolState(state, { type: "edit" }).state, borrowed = nextToolState(visit, { type: "choose", tool: "eraser" }).state;
        expect(nextToolState(borrowed, { type: "erased" }).state.hand).toBe(state.hand);
      }
    });
    it("stays where another tool was chosen after it", () => {
      for (const state of states.filter(s => s.hand === "text")) for (const hand of hands.filter(h => h !== "eraser")) {
        const other = nextToolState(nextToolState(state, takes[0]).state, { type: "hand", hand }).state;
        expect(other.fromText).toBeUndefined();
        expect(nextToolState(other, { type: "erased" }).state).toBe(other);
      }
    });
  });

  describe("a part on its way to the paper", () => {
    const next = (state: ToolState, event: ToolEvent) => nextToolState(state, event).state;
    const steps = states.flatMap(before => parts.flatMap(part => {
      const area = next(before, { type: "place", part });
      return [{ before, step: area }, { before, step: next(area, { type: "origin", id: "graph_a" }) }];
    }));
    it("asks for the area, then for the origin of the graph, and gives back the tool before as it was", () => {
      for (const before of states) for (const part of parts) {
        const area = next(before, { type: "place", part });
        expect(area.placing).toEqual({ part, listed: true, before });
        const origin = next(area, { type: "origin", id: "graph_a" });
        expect(origin.placing).toEqual({ part: "graph", origin: "graph_a", listed: true, before });
        expect(next(area, { type: "placed" })).toBe(before);
        expect(next(origin, { type: "placed" })).toBe(before);
      }
    });
    it("asks for the origin of a graph which was drawn with the figures, and gives them back", () => {
      for (const before of states.filter(s => s.hand === "shape")) {
        const origin = next(before, { type: "origin", id: "graph_a" });
        expect(origin.placing).toEqual({ part: "graph", origin: "graph_a", before });
        expect(next(origin, { type: "placed" })).toBe(before);
        // An undo takes the graph away: the figures are in hand again, to draw another one.
        expect(next(origin, { type: "again" })).toBe(before);
      }
    });
    it("asks for the area anew when an undo has taken the graph away, and for the origin of a graph pulled beside it", () => {
      for (const before of states) {
        const area = next(before, { type: "place", part: "graph" }), origin = next(area, { type: "origin", id: "graph_a" });
        expect(next(origin, { type: "again" })).toEqual(area);
        expect(next(origin, { type: "origin", id: "graph_b" }).placing).toEqual({ part: "graph", origin: "graph_b", listed: true, before });
        // Before there is a graph, the area is asked for already.
        expect(next(area, { type: "again" })).toBe(area);
      }
    });
    it("another part takes its place, and the tool before is still the same one", () => {
      for (const { before, step } of steps) for (const part of parts) {
        const other = next(step, { type: "place", part });
        expect(other.placing).toEqual({ part, listed: true, before });
      }
    });
    it("ends when a tool is taken up, which then comes after the tool before", () => {
      const takes: ToolEvent[] = [...BAR_TOOLS.map(tool => ({ type: "choose", tool }) as const), ...hands.map(hand => ({ type: "hand", hand }) as const),
        { type: "pencil", action: "eraser" }, { type: "pencil", action: "previous" }, { type: "edit" }, { type: "resume" }];
      for (const { before, step } of steps) for (const event of takes) {
        expect(next(step, event)).toEqual(next(before, event));
        expect(next(step, event).placing).toBeUndefined();
      }
    });
    it("goes on under the arc, and while nothing else is asked for", () => {
      for (const { step } of steps) {
        for (const event of [{ type: "pencil", action: "nothing" }, { type: "edited" }, { type: "erased" }] as const) expect(nextToolState(step, event)).toEqual({ state: step });
        for (const action of ["palette", "options"] as const) {
          const { state, effect } = nextToolState(step, { type: "pencil", action });
          expect(state).toBe(step);
          expect(effect).toBe("palette");
        }
      }
    });
    it("gives back the tool of the pencil where a finger was only editing the body", () => {
      for (const before of states.filter(s => s.hand !== "text")) for (const part of parts) {
        const area = next(next(before, { type: "edit" }), { type: "place", part });
        const after = next(area, { type: "placed" });
        expect(after).toMatchObject({ hand: before.hand, tool: before.tool, kind: before.kind });
        expect(after.visit).toBeUndefined();
      }
    });
  });

  it("never goes to the text from the side of the pencil", () => {
    for (const state of states) for (const action of actions) {
      const { state: next } = nextToolState(state, { type: "pencil", action });
      if (state.hand !== "text") expect(next.hand).not.toBe("text");
    }
  });

  it("two taps of the pencil from the text go to the eraser and back to the kind written with", () => {
    let state = make("fountain", "eraser", "fountain");
    for (const event of [{ type: "choose", tool: "text" }, { type: "pencil", action: "eraser" }, { type: "pencil", action: "eraser" }] as const)
      state = nextToolState(state, event).state;
    expect(state.hand).toBe("fountain");
  });

  it("“write” takes up the kind last written with, and a kind changes only the hand", () => {
    let state = DEFAULT_TOOL_STATE;
    for (const event of [{ type: "hand", hand: "highlighter" }, { type: "choose", tool: "lasso" }, { type: "choose", tool: "write" }] as const)
      state = nextToolState(state, event).state;
    expect(state).toMatchObject({ hand: "highlighter", tool: "highlighter", kind: "highlighter" });
    state = nextToolState(state, { type: "hand", hand: "pencil" }).state;
    expect(state).toMatchObject({ hand: "pencil", tool: "pen", previous: "highlighter" });
  });

  it("every kind of “write” draws: none of them takes text", () => {
    for (const kind of WRITE_KINDS) {
      const mode = inputMode(toolOf(kind));
      expect(mode).toMatchObject({ kind: "ink", pen: "draw", editable: false, scribble: false });
      expect(barOf(kind)).toBe("write");
    }
  });

  it("derives everything else from the tool", () => {
    for (const { id: tool } of NOTEBOOK_TOOLS) {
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
    const store = new ToolStore(storage);
    store.dispatch({ type: "hand", hand: "tape" });
    store.dispatch({ type: "choose", tool: "lasso" });
    expect(new ToolStore(storage).get()).toEqual(make("lasso", "tape", "tape"));
  });
  it("falls back to the ballpoint", () => {
    expect(readToolState("{")).toEqual(DEFAULT_TOOL_STATE);
    expect(DEFAULT_TOOL_STATE).toEqual(make("ballpoint", "eraser", "ballpoint"));
    expect(readToolState(JSON.stringify({ hand: "pen", previous: "text" }))).toEqual(DEFAULT_TOOL_STATE);
    expect(readToolState(JSON.stringify({ hand: "eraser", previous: "eraser", kind: "pencil" }))).toEqual(make("eraser", "pencil", "pencil"));
  });
  it("reads what was kept before the kinds of write, under its own key", () => {
    expect(readToolState(JSON.stringify({ tool: "highlighter", previous: "pen" }))).toEqual(make("highlighter", "ballpoint", "highlighter"));
    expect(readToolState(JSON.stringify({ tool: "pen", previous: "eraser" }))).toEqual(DEFAULT_TOOL_STATE);
    const storage = memory();
    new ToolStore(storage).dispatch({ type: "choose", tool: "eraser" });
    // The arc keeps the hand which holds the pencil under another key.
    storage.setItem("sigma-notebook-hand", "left");
    expect(new ToolStore(storage).get().hand).toBe("eraser");
  });
  it("is the tool before a part which was on its way to the paper", () => {
    const storage = memory(), store = new ToolStore(storage);
    store.dispatch({ type: "hand", hand: "highlighter" });
    const before = store.get();
    for (const event of [{ type: "place", part: "graph" }, { type: "origin", id: "graph_a" }] as const) {
      store.dispatch(event);
      expect(store.get().placing).toBeDefined();
      expect(new ToolStore(storage).get()).toEqual(before);
    }
  });
  it("tells the ones who listen only when it changes", () => {
    const store = new ToolStore(memory());
    let heard = 0;
    store.subscribe(() => heard++);
    expect(store.dispatch({ type: "choose", tool: "write" })).toBeUndefined();
    expect(store.dispatch({ type: "pencil", action: "palette" })).toBe("palette");
    store.dispatch({ type: "pencil", action: "nothing" });
    expect(heard).toBe(0);
    store.dispatch({ type: "pencil", action: "eraser" });
    expect(heard).toBe(1);
  });
});
