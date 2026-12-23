import { useCallback, useState } from "react";
import type { OverlayDash } from "@/features/document";
import type { OverlayInsertCommand } from "@/features/drawing";
import { isFigureCommand } from "./figure-tools";
import { FIGURE_SIZES, type FigureSize } from "./figures";

import type { DrawingTool, PencilAction, WriteKind } from "./tool-state";

/** The tool in hand is kept by `tool-state.ts`. */
export type { DrawingTool, NotebookTool, PencilAction, WriteKind } from "./tool-state";
export const SHAPE_DELAY = { quick: .6, normal: 1, slow: 1.6, off: 0 } as const;
export type EraserMode = "partial" | "stroke";
/** The radius of the eraser on the paper, in points. It is the same whether whole strokes or only the part rubbed go. */
export const ERASER_SIZES = [4, 8, 16] as const;
export type EraserSize = typeof ERASER_SIZES[number];
/** What the eraser takes. A ballpoint and a fountain pen are "pen"; figures are "shape". Scratching out ignores this. */
export const ERASABLE = ["pen", "pencil", "highlighter", "tape", "shape"] as const;
export type Erasable = typeof ERASABLE[number];
/** Which of the five the eraser takes a stroke of this brush with. */
export const erasableOf = (brush: string): Erasable => brush === "pencil" || brush === "highlighter" || brush === "tape" ? brush : "pen";
/** What the side of an Apple Pencil does. `system` is the choice made in the settings of the iPad. */
export type PencilChoice = "system" | PencilAction;
export type PencilGesture = "tap" | "squeeze";

/**
 * The color and width of one kind. `colors` is the whole palette in the order it is shown: where the bar has no
 * room for all of them, a color chosen under "more" takes the place of the current one (`chooseColor`).
 */
export interface InkChoices {
  colors: string[];
  color: number;
  width: number;
}
/** Figures take the colors of the pen, and a width at the same place in their own list (`figureSize`). */
export interface ShapeChoices extends InkChoices { command: OverlayInsertCommand; dash: Extract<OverlayDash, "solid" | "dashed"> }
/** Each kind of "write" keeps its own color and width, and so do the figures. */
export type InkKey = WriteKind | "shape";
export interface InkPreferences extends Record<WriteKind, InkChoices> {
  shape: ShapeChoices;
  eraser: EraserMode;
  eraserSize: EraserSize;
  erases: Record<Erasable, boolean>;
  rectangle: boolean;
  /** Without Apple Pencil: one finger writes and two fingers move the page. */
  finger: boolean;
  /** A pen which scribbles over handwriting takes it away. */
  scratchOut: boolean;
  shapeDelay: keyof typeof SHAPE_DELAY;
  /** Keep the last strokes and what was made of them on this device, to check the judgments (`ink-record.ts`). */
  recordInk: boolean;
  paperOnly: boolean;
  tap: PencilChoice;
  squeeze: PencilChoice;
  /** The settings of the tool are out of sight, but for the button which brings them back (`Islands.tsx`). */
  folded: boolean;
}
const PENCIL_CHOICES = ["system", "palette", "eraser", "previous", "options", "nothing"] as const;

/**
 * What a gesture does, from the choice in the app and the one in Settings > Apple Pencil (`system`, already turned
 * into an action by the app: the tool palette of the iPad is `palette`).
 * The squeeze shows the arc by default, but someone who turned the squeeze off in the iPad, or gave it to the
 * eraser, the previous tool or a shortcut, keeps that. A double tap shows it only when it was chosen here: the
 * double tap of the iPad switches to the eraser unless someone changed it.
 */
export function pencilAction(choice: PencilChoice, system: PencilAction, gesture: PencilGesture): PencilAction {
  if (choice === "system") return system;
  if (choice === "palette" && gesture === "squeeze" && (system === "nothing" || system === "eraser" || system === "previous")) return system;
  return choice;
}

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

/** The palette of colors and widths of a kind: a ballpoint, a fountain pen, a pencil and the figures share the pen's. */
export const paletteOf = (key: InkKey): DrawingTool => key === "highlighter" || key === "tape" ? key : "pen";
export const figureSize = ({ width }: InkChoices): FigureSize => FIGURE_SIZES[Math.max(0, INK_WIDTHS.pen.indexOf(width))];

const choices = (key: InkKey, width: number): InkChoices => ({ colors: [...INK_COLORS[paletteOf(key)]], color: 0, width });

export const DEFAULT_INK_PREFERENCES: InkPreferences = {
  ballpoint: choices("ballpoint", 3.5), fountain: choices("fountain", 3.5), pencil: choices("pencil", 3.5),
  highlighter: choices("highlighter", 21), tape: choices("tape", 21),
  shape: { ...choices("shape", 3.5), command: "line", dash: "solid" },
  eraser: "stroke", eraserSize: 8, erases: { pen: true, pencil: true, highlighter: true, tape: true, shape: true }, shapeDelay: "normal", rectangle: false, finger: false, scratchOut: true, recordInk: false, paperOnly: false, tap: "system", squeeze: "palette",
  folded: false,
};

const STORAGE_KEY = "sigma-notebook-inks";

function readChoices(value: unknown, key: InkKey, fallback: InkChoices = DEFAULT_INK_PREFERENCES[key]): InkChoices {
  const stored = value as Partial<InkChoices> | undefined, palette = paletteOf(key);
  const all = INK_COLORS[palette];
  // The same colors in another order, each once.
  const colors = Array.isArray(stored?.colors) && stored.colors.length === all.length && all.every(c => stored.colors!.includes(c))
    ? stored.colors as string[] : fallback.colors;
  const color = Number.isInteger(stored?.color) && stored!.color! >= 0 && stored!.color! < colors.length ? stored!.color! : fallback.color;
  const width = INK_WIDTHS[palette].includes(stored?.width as number) ? stored!.width! : fallback.width;
  return { colors, color, width };
}

/** Unknown values fall back one by one, so a damaged entry never keeps the tools from opening. */
export function readInkPreferences(json: string | null): InkPreferences {
  let stored: Partial<InkPreferences> = {};
  try { stored = (json && JSON.parse(json)) || {}; } catch { /* Use the defaults. */ }
  const base = DEFAULT_INK_PREFERENCES;
  const one = <T,>(value: unknown, allowed: readonly T[], other: T) => allowed.includes(value as T) ? value as T : other;
  return {
    ballpoint: readChoices(stored.ballpoint, "ballpoint"), fountain: readChoices(stored.fountain, "fountain"),
    pencil: readChoices(stored.pencil, "pencil"), highlighter: readChoices(stored.highlighter, "highlighter"), tape: readChoices(stored.tape, "tape"),
    shape: { ...readChoices(stored.shape, "shape", base.shape), dash: one(stored.shape?.dash, ["solid", "dashed"], base.shape.dash),
      command: isFigureCommand(stored.shape?.command) ? stored.shape.command : base.shape.command },
    // "Only the highlighter" was a third way to erase before the eraser could choose what it takes.
    eraser: one(stored.eraser, ["partial", "stroke"], base.eraser),
    eraserSize: one(stored.eraserSize, ERASER_SIZES, base.eraserSize),
    erases: (stored.eraser as string) === "highlight" ? { pen: false, pencil: false, highlighter: true, tape: false, shape: false }
      : Object.fromEntries(ERASABLE.map(k => [k, (stored.erases as Partial<Record<Erasable, unknown>> | undefined)?.[k] !== false])) as Record<Erasable, boolean>,
    rectangle: stored.rectangle === true, finger: stored.finger === true, paperOnly: stored.paperOnly === true,
    shapeDelay: one(stored.shapeDelay, Object.keys(SHAPE_DELAY) as (keyof typeof SHAPE_DELAY)[], base.shapeDelay),
    scratchOut: stored.scratchOut !== false, recordInk: stored.recordInk === true,
    tap: one(stored.tap, PENCIL_CHOICES, base.tap), squeeze: one(stored.squeeze, PENCIL_CHOICES, base.squeeze),
    folded: stored.folded === true,
  };
}

/**
 * Chooses a color. One of the first `shown` (those in sight on the bar) is simply chosen; one from further on
 * ("more") changes places with the current one, so that it is in sight from then on.
 */
export function chooseColor(current: InkChoices, value: string, shown = current.colors.length): InkChoices {
  const at = current.colors.indexOf(value);
  if (at < 0) return current;
  if (at < shown) return { ...current, color: at };
  const colors = [...current.colors];
  [colors[at], colors[current.color]] = [colors[current.color], colors[at]];
  return { ...current, colors };
}
export const currentColor = (choices: InkChoices) => choices.colors[choices.color];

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
