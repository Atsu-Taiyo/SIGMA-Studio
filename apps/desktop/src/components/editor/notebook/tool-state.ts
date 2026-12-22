/**
 * The one place which knows the tool in hand. The bar, the pencil, a finger, the caret, the keyboard and
 * Scribble of the iPad all follow from it; nothing else keeps a tool of its own.
 *
 * A new tool is one more entry in `NOTEBOOK_TOOLS`. Its kind says what the pencil does with it.
 */

/** What the pencil does on the paper. Only `text` lets the body be edited. */
export type ToolKind = "ink" | "shape" | "erase" | "select" | "text";

export const NOTEBOOK_TOOLS = [
  { id: "pen", kind: "ink", options: true },
  { id: "highlighter", kind: "ink", options: true },
  { id: "tape", kind: "ink", options: true },
  { id: "shape", kind: "shape", options: true },
  // The choices of the eraser are always in sight.
  { id: "eraser", kind: "erase", options: false },
  { id: "lasso", kind: "select", options: true },
  { id: "text", kind: "text", options: false },
] as const satisfies readonly { id: string; kind: ToolKind; options: boolean }[];

type Entry = typeof NOTEBOOK_TOOLS[number];
export type NotebookTool = Entry["id"];
export type ToolOf<K extends ToolKind> = Extract<Entry, { kind: K }>["id"];
/** The tools which leave ink, with their own colors and widths. */
export type DrawingTool = ToolOf<"ink">;
/** The tools of the pencil: everything except the text, which the pencil leaves to Scribble. */
export type PencilTool = Exclude<NotebookTool, ToolOf<"text">>;

const entry = (tool: NotebookTool): Entry => NOTEBOOK_TOOLS.find(t => t.id === tool)!;
export const toolKind = (tool: NotebookTool): ToolKind => entry(tool).kind;
export const hasOptions = (tool: NotebookTool) => entry(tool).options;
export const isNotebookTool = (value: unknown): value is NotebookTool => NOTEBOOK_TOOLS.some(t => t.id === value);
export const isDrawingTool = (tool: NotebookTool): tool is DrawingTool => toolKind(tool) === "ink";
export const isPencilTool = (tool: NotebookTool): tool is PencilTool => toolKind(tool) !== "text";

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

/** `previous` is the pencil tool to go back to. The text is never one of them. */
export interface ToolState { tool: NotebookTool; previous: PencilTool }

/**
 * What the side of an Apple Pencil asked for, after the settings of the app and of the iPad. `palette` opens the
 * arc of tools beside the tip (`pencil-palette.ts`), which then chooses through this table like the bar.
 */
export type PencilAction = "eraser" | "previous" | "options" | "palette" | "nothing";

export type ToolEvent =
  /** A tool of the bar was pressed. */
  | { type: "choose"; tool: NotebookTool }
  | { type: "pencil"; action: PencilAction }
  /** A note was opened, or the tools came back from the editor of the material. The pencil writes again. */
  | { type: "resume" };

/** What has to be shown besides the new state: the choices of the tool in hand, or the arc beside the tip. */
export type ToolEffect = "options" | "palette" | undefined;

/** The tool to go back to is never the one in hand. */
const settle = (tool: NotebookTool, previous: PencilTool): ToolState =>
  ({ tool, previous: previous !== tool ? previous : tool === "pen" ? "eraser" : "pen" });
const take = (state: ToolState, tool: NotebookTool): ToolState => tool === state.tool ? state
  : settle(tool, isPencilTool(state.tool) ? state.tool : state.previous);
/** Back to the pencil tool before. From the text it is the last pencil tool, and the text is left behind. */
const back = (state: ToolState): ToolState => isPencilTool(state.tool) ? take(state, state.previous) : settle(state.previous, state.previous);

/** The transitions of the tool in hand, the whole of them. `tool-state.test.ts` goes through every pair. */
export function nextToolState(state: ToolState, event: ToolEvent): { state: ToolState; effect?: ToolEffect } {
  switch (event.type) {
    case "choose":
      if (event.tool === state.tool) return { state, effect: hasOptions(state.tool) ? "options" : undefined };
      return { state: take(state, event.tool) };
    case "resume":
      return { state: isPencilTool(state.tool) ? state : back(state) };
    case "pencil":
      switch (event.action) {
        case "nothing": return { state };
        // The tool stays; the arc shows it and offers the others, also from the text.
        case "palette": return { state, effect: "palette" };
        case "options": return isPencilTool(state.tool) ? { state, effect: hasOptions(state.tool) ? "options" : undefined } : { state: back(state) };
        case "previous": return { state: back(state) };
        case "eraser": return { state: state.tool === "eraser" ? back(state) : take(state, "eraser") };
      }
  }
}

export const DEFAULT_TOOL_STATE: ToolState = { tool: "pen", previous: "eraser" };
const STORAGE_KEY = "sigma-notebook-tool";
/** Before, the tool was kept with the colors and widths. */
const OLD_KEY = "sigma-notebook-tools";

export function readToolState(json: string | null, old: string | null = null): ToolState {
  let stored: Partial<Record<keyof ToolState, unknown>> = {};
  try { stored = (json && JSON.parse(json)) || (old && { tool: JSON.parse(old)?.tool }) || {}; } catch { /* Use the default. */ }
  const tool = isNotebookTool(stored.tool) ? stored.tool : DEFAULT_TOOL_STATE.tool;
  return settle(tool, isNotebookTool(stored.previous) && isPencilTool(stored.previous) ? stored.previous : DEFAULT_TOOL_STATE.previous);
}

type Listener = () => void;
/** Keeps the tool for the whole app, so that a page which is drawn anew finds it as it was. */
export class ToolStore {
  private state: ToolState;
  private readonly listeners = new Set<Listener>();
  constructor(private readonly storage: Pick<Storage, "getItem" | "setItem"> | undefined) {
    let json: string | null = null, old: string | null = null;
    try { json = storage?.getItem(STORAGE_KEY) ?? null; old = json ? null : storage?.getItem(OLD_KEY) ?? null; } catch { /* Not kept. */ }
    this.state = readToolState(json, old);
  }
  get = () => this.state;
  subscribe = (listener: Listener) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  dispatch(event: ToolEvent): ToolEffect {
    const { state, effect } = nextToolState(this.state, event);
    if (state !== this.state) {
      this.state = state;
      try { this.storage?.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* It still applies now. */ }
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
