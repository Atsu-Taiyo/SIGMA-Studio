import { useCallback, useState } from "react";
import type { InkStyle } from "@/features/document";

export type DrawingTool = "pen" | "highlighter" | "tape";
export type NotebookTool = DrawingTool | "eraser" | "lasso" | "text";
export type PenKind = Extract<InkStyle["brush"], "pen" | "fountain" | "pencil">;
export type EraserMode = "partial" | "stroke" | "highlight";
/** What the side of an Apple Pencil does. `system` is the choice made in the settings of the iPad. */
export type PencilAction = "eraser" | "previous" | "options" | "nothing";
export type PencilChoice = "system" | PencilAction;
export type PencilGesture = "tap" | "squeeze";

/** Three colors and three widths stay one tap away. Choosing another one replaces the current place. */
export interface InkChoices {
  colors: string[];
  color: number;
  widths: number[];
  width: number;
}
export interface InkPreferences {
  tool: NotebookTool;
  kind: PenKind;
  pen: InkChoices;
  highlighter: InkChoices;
  tape: InkChoices;
  eraser: EraserMode;
  rectangle: boolean;
  /** Without Apple Pencil: one finger writes and two fingers move the page. */
  finger: boolean;
  /** A pen which scribbles over handwriting takes it away. */
  scratchOut: boolean;
  paperOnly: boolean;
  tap: PencilChoice;
  squeeze: PencilChoice;
}
const PENCIL_CHOICES = ["system", "eraser", "previous", "options", "nothing"] as const;

export const INK_COLORS: Record<DrawingTool, readonly string[]> = {
  pen: ["#1e263b", "#255fd7", "#ce4751", "#22836c", "#8a55bc", "#d97b1f", "#8a5a3c", "#7b8190", "#2a9bc4", "#d6569b"],
  highlighter: ["#ffcb16", "#5fddb4", "#68b4ff", "#fc849e", "#f8994e", "#b79bf2"],
  tape: ["#139780", "#5284dc", "#dc7661", "#ca9749", "#58627c"],
};
export const INK_WIDTHS: Record<DrawingTool, readonly number[]> = {
  pen: [1.2, 2, 3.5, 6, 9],
  highlighter: [8, 13, 21, 30, 42],
  tape: [13, 21, 30, 42, 60],
};

const choices = (tool: DrawingTool, widths: number[]): InkChoices =>
  ({ colors: INK_COLORS[tool].slice(0, 3), color: 0, widths, width: 1 });

export const DEFAULT_INK_PREFERENCES: InkPreferences = {
  tool: "pen", kind: "pen",
  pen: choices("pen", [2, 3.5, 6]),
  highlighter: choices("highlighter", [13, 21, 30]),
  tape: choices("tape", [13, 21, 30]),
  eraser: "stroke", rectangle: false, finger: false, scratchOut: true, paperOnly: false, tap: "system", squeeze: "system",
};

const STORAGE_KEY = "sigma-notebook-tools";

function readChoices(value: unknown, tool: DrawingTool): InkChoices {
  const fallback = DEFAULT_INK_PREFERENCES[tool];
  const stored = value as Partial<InkChoices> | undefined;
  const list = <T,>(items: unknown, allowed: readonly T[], other: T[]) =>
    Array.isArray(items) && items.length === 3 && items.every(item => allowed.includes(item)) ? items as T[] : other;
  const index = (at: unknown, other: number) => at === 0 || at === 1 || at === 2 ? at : other;
  return {
    colors: list(stored?.colors, INK_COLORS[tool], fallback.colors), color: index(stored?.color, fallback.color),
    widths: list(stored?.widths, INK_WIDTHS[tool], fallback.widths), width: index(stored?.width, fallback.width),
  };
}

/** Unknown values fall back one by one, so a damaged entry never keeps the tools from opening. */
export function readInkPreferences(json: string | null): InkPreferences {
  let stored: Partial<InkPreferences> = {};
  try { stored = (json && JSON.parse(json)) || {}; } catch { /* Use the defaults. */ }
  const base = DEFAULT_INK_PREFERENCES;
  const one = <T,>(value: unknown, allowed: readonly T[], other: T) => allowed.includes(value as T) ? value as T : other;
  return {
    tool: one(stored.tool, ["pen", "highlighter", "tape", "eraser", "lasso", "text"], base.tool),
    kind: one(stored.kind, ["pen", "fountain", "pencil"], base.kind),
    pen: readChoices(stored.pen, "pen"),
    highlighter: readChoices(stored.highlighter, "highlighter"),
    tape: readChoices(stored.tape, "tape"),
    eraser: one(stored.eraser, ["partial", "stroke", "highlight"], base.eraser),
    rectangle: stored.rectangle === true, finger: stored.finger === true, paperOnly: stored.paperOnly === true,
    scratchOut: stored.scratchOut !== false,
    tap: one(stored.tap, PENCIL_CHOICES, base.tap), squeeze: one(stored.squeeze, PENCIL_CHOICES, base.squeeze),
  };
}

export function chooseColor(current: InkChoices, value: string): InkChoices {
  const at = current.colors.indexOf(value);
  return at >= 0 ? { ...current, color: at }
    : { ...current, colors: current.colors.map((color, i) => i === current.color ? value : color) };
}
export function chooseWidth(current: InkChoices, value: number): InkChoices {
  const at = current.widths.indexOf(value);
  if (at >= 0) return { ...current, width: at };
  const widths = current.widths.map((width, i) => i === current.width ? value : width).sort((a, b) => a - b);
  return { ...current, widths, width: widths.indexOf(value) };
}

export function storedInkPreferences(): InkPreferences {
  try { return readInkPreferences(localStorage.getItem(STORAGE_KEY)); } catch { return DEFAULT_INK_PREFERENCES; }
}

/** The tools reopen the way they were left. */
export function useInkPreferences() {
  const [preferences, set] = useState(storedInkPreferences);
  const change = useCallback((next: Partial<InkPreferences>) => set(current => {
    const merged = { ...current, ...next };
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(merged)); } catch { /* The choice still applies now. */ }
    return merged;
  }), []);
  return [preferences, change] as const;
}
