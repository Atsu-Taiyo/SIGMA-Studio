/**
 * The one place which knows the tool in hand. The bar, the arc beside the pencil, the pencil, a finger, the caret,
 * the keyboard and Scribble of the iPad all follow from it; nothing else keeps a tool of its own.
 *
 * The bar has six tools. The first, "write", holds five kinds (ballpoint, fountain pen, pencil, highlighter and
 * tape); what is in hand is one of those kinds or one of the other five tools (`Hand`). The page draws with the
 * tool of the hand (`NotebookTool`), and a ballpoint, a fountain pen and a pencil are all the pen there.
 */

/** What the pencil does on the paper. Only `text` lets the body be edited, and `point` leaves nothing in the note. */
export type ToolKind = "ink" | "shape" | "erase" | "select" | "text" | "point";

export const NOTEBOOK_TOOLS = [
  { id: "pen", kind: "ink" },
  { id: "highlighter", kind: "ink" },
  { id: "tape", kind: "ink" },
  { id: "shape", kind: "shape" },
  { id: "eraser", kind: "erase" },
  { id: "lasso", kind: "select" },
  { id: "text", kind: "text" },
  { id: "pointer", kind: "point" },
] as const satisfies readonly { id: string; kind: ToolKind }[];

type Entry = typeof NOTEBOOK_TOOLS[number];
export type NotebookTool = Entry["id"];
export type ToolOf<K extends ToolKind> = Extract<Entry, { kind: K }>["id"];
/** The tools which leave ink, with their own colors and widths. */
export type DrawingTool = ToolOf<"ink">;
/** The tools of the pencil: everything except the text, which the pencil leaves to Scribble. */
export type PencilTool = Exclude<NotebookTool, ToolOf<"text">>;

const entry = (tool: NotebookTool): Entry => NOTEBOOK_TOOLS.find(t => t.id === tool)!;
export const toolKind = (tool: NotebookTool): ToolKind => entry(tool).kind;
export const isNotebookTool = (value: unknown): value is NotebookTool => NOTEBOOK_TOOLS.some(t => t.id === value);
export const isDrawingTool = (tool: NotebookTool): tool is DrawingTool => toolKind(tool) === "ink";
export const isPencilTool = (tool: NotebookTool): tool is PencilTool => toolKind(tool) !== "text";

/** The kinds of "write", in the order of the row below the bar. Each keeps its own color and width. */
export const WRITE_KINDS = ["ballpoint", "fountain", "pencil", "highlighter", "tape"] as const;
export type WriteKind = typeof WRITE_KINDS[number];
/** The tools of the bar, in their order. The last one changes nothing in the note: it only points. */
export const BAR_TOOLS = ["write", "eraser", "lasso", "shape", "text", "pointer"] as const;
export type BarTool = typeof BAR_TOOLS[number];
/** What is in hand. */
export type Hand = WriteKind | Exclude<NotebookTool, DrawingTool>;
export type PencilHand = Exclude<Hand, "text">;

export const isWriteKind = (value: unknown): value is WriteKind => WRITE_KINDS.includes(value as WriteKind);
export const isHand = (value: unknown): value is Hand =>
  isWriteKind(value) || (isNotebookTool(value) && !isDrawingTool(value));
/** The tool the page draws with. */
export const toolOf = (hand: Hand): NotebookTool => hand === "highlighter" || hand === "tape" ? hand : isWriteKind(hand) ? "pen" : hand;
/** The button of the bar which holds a tool. */
export const barOf = (hand: Hand): BarTool => isWriteKind(hand) ? "write" : hand;
/** The brush of a stroke: the pen draws as a ballpoint, a fountain pen or a pencil. */
export const brushOf = (kind: WriteKind) => kind === "ballpoint" ? "pen" : kind;

/**
 * How the page takes input with a tool. A tool which draws never leaves the body editable, never shows a caret
 * or the keyboard, and turns Scribble off; the text tool is the only one which does all of that. No other
 * combination can be written down.
 */
export type InputMode =
  | { tool: PencilTool; kind: Exclude<ToolKind, "text">; pen: "draw"; editable: false; scribble: false }
  | { tool: ToolOf<"text">; kind: "text"; pen: "type"; editable: true; scribble: true };

export function inputMode(tool: NotebookTool): InputMode {
  if (isPencilTool(tool)) return { tool, kind: toolKind(tool) as Exclude<ToolKind, "text">, pen: "draw", editable: false, scribble: false };
  return { tool, kind: "text", pen: "type", editable: true, scribble: true };
}

/**
 * `hand` is what is in hand and `tool` the tool the page draws with (always `toolOf(hand)`). `kind` is the last
 * kind written with, which "write" takes up again and which the bar shows on it. `previous` is the pencil tool to
 * go back to; the text is never one of them.
 *
 * `visit`: a finger tapped the text of the body, and the text is in hand only while that is edited. The pencil still
 * has its tool (`previous`), which comes back by itself afterwards.
 *
 * `fromText`: the eraser in hand was taken up from the text, which it goes back to when it was only borrowed (`erased`).
 *
 * `placing`: a part of the list "挿入" is on its way to the paper, and nothing of the bar is in hand meanwhile.
 */
export interface ToolState { hand: Hand; tool: NotebookTool; kind: WriteKind; previous: PencilHand; visit?: true; fromText?: true; placing?: Placing }

/** The parts which the editor of the material puts where an area is pulled for them. */
export type PlacedPart = "graph" | "graph3d" | "table" | "variation";
/**
 * The steps of the editor of the material: an area is pulled over the paper, and a graph is asked for its origin after
 * that. `before` is what was in hand, and comes back afterwards.
 */
export interface Placing {
  part: PlacedPart;
  /** The graph which lies on the paper and waits for its origin. */
  origin?: string;
  /** It came from the list "挿入". The axes among the figures are drawn with their own tool, and only wait for the origin here. */
  listed?: true;
  before: ToolState;
}

/**
 * What the side of an Apple Pencil asked for, after the settings of the app and of the iPad. `palette` opens the
 * arc of tools beside the tip (`pencil-palette.ts`), which then chooses through this table like the bar.
 * `options` (the color palette of the iPad) opens the same arc: the colors and widths are on it.
 */
export type PencilAction = "eraser" | "previous" | "options" | "palette" | "nothing";

export type ToolEvent =
  /** A tool of the bar was pressed. "write" takes up the last kind. */
  | { type: "choose"; tool: BarTool }
  /** A kind of the row below the bar, or a tool of the arc. */
  | { type: "hand"; hand: Hand }
  | { type: "pencil"; action: PencilAction }
  /** A finger tapped the text of the body, whatever is in hand: it is edited there. */
  | { type: "edit" }
  /** That editing has ended. */
  | { type: "edited" }
  /** The eraser has taken something, and was only borrowed: the tool before it comes back, the text as well. */
  | { type: "erased" }
  /** A part was chosen from the list "挿入": its area comes next. */
  | { type: "place"; part: PlacedPart }
  /** A graph was put on the paper, from that list or with the figures: its origin comes next. */
  | { type: "origin"; id: string }
  /** The graph waits for its origin no more: an undo took it away, or it keeps the middle. The next area comes. */
  | { type: "again" }
  /** The part is where it belongs, or was called off. */
  | { type: "placed" }
  /** A note was opened, or the tools came back from the editor of the material. The pencil writes again. */
  | { type: "resume" };

/** What has to be shown besides the new state: the arc beside the tip. */
export type ToolEffect = "palette" | undefined;

const isPencilHand = (hand: Hand): hand is PencilHand => hand !== "text";
/** The tool to go back to is never the one in hand. */
function settle(hand: Hand, previous: PencilHand, kind: WriteKind): ToolState {
  const back = previous !== hand ? previous : isWriteKind(hand) ? "eraser" : kind;
  return { hand, tool: toolOf(hand), kind: isWriteKind(hand) ? hand : kind, previous: back };
}
const take = (state: ToolState, hand: Hand): ToolState => hand === state.hand ? (state.visit ? settle(hand, state.previous, state.kind) : state)
  : { ...settle(hand, isPencilHand(state.hand) ? state.hand : state.previous, state.kind), ...(hand === "eraser" && state.hand === "text" && !state.visit && { fromText: true as const }) };
/** Back to the pencil tool before. From the text it is the last pencil tool, and the text is left behind. */
const back = (state: ToolState): ToolState => isPencilHand(state.hand) ? take(state, state.previous) : settle(state.previous, state.previous, state.kind);
/** A part is drawn over the paper like a figure. After an editing which a tap began the pencil has its own tool again. */
const place = (state: ToolState, step: Omit<Placing, "before">): ToolState => {
  const before = state.placing?.before ?? (state.visit ? back(state) : state);
  return { ...take(before, "shape"), placing: { ...step, before } };
};
/** What leaves a part on its way: another tool was asked for, or the note is opened anew. */
const leaves = (event: ToolEvent) => event.type === "pencil" ? event.action === "eraser" || event.action === "previous" : event.type !== "edited" && event.type !== "erased";

/** The transitions of the tool in hand, the whole of them. `tool-state.test.ts` goes through every pair. */
export function nextToolState(state: ToolState, event: ToolEvent): { state: ToolState; effect?: ToolEffect } {
  const { placing } = state;
  switch (event.type) {
    case "place": return { state: place(state, { part: event.part, listed: true }) };
    case "origin": return { state: place(state, { part: "graph", origin: event.id, ...(placing?.listed && { listed: true }) }) };
    case "placed": return { state: placing?.before ?? state };
    case "again": return { state: !placing?.origin ? state : placing.listed ? place(state, { part: placing.part, listed: true }) : placing.before };
  }
  if (placing) {
    // The tool before is the one which is changed.
    const next = nextToolState(placing.before, event);
    return leaves(event) ? next : { ...next, state };
  }
  switch (event.type) {
    case "choose":
      if (event.tool === "write") return { state: isWriteKind(state.hand) ? state : take(state, state.kind) };
      return { state: take(state, event.tool) };
    case "hand":
      return { state: take(state, event.hand) };
    case "edit":
      return { state: isPencilHand(state.hand) ? { ...take(state, "text"), visit: true } : state };
    case "edited":
      return { state: state.visit ? back(state) : state };
    case "erased":
      return { state: state.hand !== "eraser" ? state : state.fromText ? settle("text", state.previous, state.kind) : back(state) };
    case "resume":
      return { state: isPencilHand(state.hand) ? state : back(state) };
    case "pencil":
      switch (event.action) {
        case "nothing": return { state };
        // The tool stays; the arc shows it and offers the others, also from the text.
        case "palette": case "options": return { state, effect: "palette" };
        case "previous": return { state: back(state) };
        case "eraser": return { state: state.hand === "eraser" ? back(state) : take(state, "eraser") };
      }
  }
}

export const DEFAULT_TOOL_STATE: ToolState = settle("ballpoint", "eraser", "ballpoint");
const STORAGE_KEY = "sigma-notebook-tool";
/** Before the kinds of "write", the pen was one tool: what was kept then is read as the ballpoint. */
const handOf = (value: unknown): Hand | undefined => value === "pen" ? "ballpoint" : isHand(value) ? value : undefined;

export function readToolState(json: string | null): ToolState {
  let stored: Partial<Record<keyof ToolState, unknown>> = {};
  try { stored = (json && JSON.parse(json)) || {}; } catch { /* Use the default. */ }
  const hand = handOf(stored.hand) ?? handOf(stored.tool) ?? DEFAULT_TOOL_STATE.hand;
  const before = handOf(stored.previous);
  const previous = before && isPencilHand(before) ? before : DEFAULT_TOOL_STATE.previous;
  return settle(hand, previous, isWriteKind(stored.kind) ? stored.kind : DEFAULT_TOOL_STATE.kind);
}

type Listener = () => void;
/** Keeps the tool for the whole app, so that a page which is drawn anew finds it as it was. */
export class ToolStore {
  private state: ToolState;
  private readonly listeners = new Set<Listener>();
  constructor(private readonly storage: Pick<Storage, "getItem" | "setItem"> | undefined) {
    let json: string | null = null;
    try { json = storage?.getItem(STORAGE_KEY) ?? null; } catch { /* Not kept. */ }
    this.state = readToolState(json);
  }
  get = () => this.state;
  subscribe = (listener: Listener) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  dispatch(event: ToolEvent): ToolEffect {
    const { state, effect } = nextToolState(this.state, event);
    if (state !== this.state) {
      this.state = state;
      const { hand, kind, previous } = state.placing?.before ?? state;
      try { this.storage?.setItem(STORAGE_KEY, JSON.stringify({ hand, kind, previous })); } catch { /* It still applies now. */ }
      for (const listener of this.listeners) listener();
    }
    return effect;
  }
}

let shared: ToolStore | undefined;
export function toolStore() {
  shared ??= new ToolStore(typeof localStorage === "undefined" ? undefined : localStorage);
  return shared;
}
