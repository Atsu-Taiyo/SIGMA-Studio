import { useCallback, useState } from "react";
import type { OverlayDash } from "@/features/document";
import type { OverlayInsertCommand } from "@/features/drawing";
import { isFigureCommand } from "./figure-tools";
import { FIGURE_SIZES, type FigureSize } from "./figures";
import { DOCKS, type Dock } from "./island-dock";

import type { DrawingTool, PencilAction, WriteKind } from "./tool-state";

/** The tool in hand is kept by `tool-state.ts`. */
export type { DrawingTool, NotebookTool, PencilAction, WriteKind } from "./tool-state";
export const SHAPE_DELAY = { quick: .6, normal: 1, slow: 1.6, off: 0 } as const;
export type EraserMode = "partial" | "stroke";
/** The sizes the eraser begins with. A size is its radius on the paper, in points, and the same whether whole strokes or only the part rubbed go. */
const ERASER_SIZES = [4, 8, 16];
/** How far a size can be set: from a circle as wide as a thin pen, for one stroke of a small letter, to one over three lines of ruled paper (`RULED_SPACING_PX`). */
export const ERASER_RANGE = { min: 1, max: 48, step: 1 };
/** What the eraser takes. A ballpoint and a fountain pen are "pen"; figures are "shape". Scratching out ignores this. */
export const ERASABLE = ["pen", "pencil", "highlighter", "tape", "shape"] as const;
export type Erasable = typeof ERASABLE[number];
/** Which of the five the eraser takes a stroke of this brush with. */
export const erasableOf = (brush: string): Erasable => brush === "pencil" || brush === "highlighter" || brush === "tape" ? brush : "pen";
/** The kinds which are on and off, in their order, and what that makes of the eraser: with none it does nothing. */
export function erasesOf(erases: Record<Erasable, boolean>): { on: Erasable[]; off: Erasable[]; takes: "all" | "some" | "none" } {
  const on = ERASABLE.filter(kind => erases[kind]), off = ERASABLE.filter(kind => !erases[kind]);
  return { on, off, takes: !off.length ? "all" : on.length ? "some" : "none" };
}
/** What stays of the light of the red pointer: nothing, the trail for a moment after the hand has stopped, or the trail until it is cleared. */
export const POINTER_MODES = ["dot", "fading", "lasting"] as const;
export type PointerMode = typeof POINTER_MODES[number];
/** What the side of an Apple Pencil does. `system` is the choice made in the settings of the iPad. */
export type PencilChoice = "system" | PencilAction;
export type PencilGesture = "tap" | "squeeze";

/** Three widths are within reach, and `at` is the place of the one in hand (`widthOf`). */
export interface InkWidths {
  widths: readonly number[];
  at: number;
}
/** The color of one kind, and its widths. */
export interface InkChoices extends InkWidths { color: string }
/** Figures take the colors of the pen, and a width at the same place in their own list (`figureSize`). */
export interface ShapeChoices extends InkChoices { command: OverlayInsertCommand; dash: OverlayDash }
/** Each kind of "write" keeps its own color and width, and so do the figures. */
export type InkKey = WriteKind | "shape";
export interface InkPreferences extends Record<WriteKind, InkChoices> {
  shape: ShapeChoices;
  /** The colors someone added after the basic ones (`ownColors`). Whatever shares the palette of the pen shares those as well. */
  added: Record<DrawingTool, readonly string[]>;
  eraser: EraserMode;
  /** The three sizes of the eraser, chosen and set finely as the widths of a pen are. */
  eraserSize: InkWidths;
  erases: Record<Erasable, boolean>;
  /** Once the eraser has taken something, the tool before it is in hand again. */
  eraserReturns: boolean;
  rectangle: boolean;
  pointer: PointerMode;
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
  /** The edge of the screen of this iPad at which they lie. */
  dock: Dock;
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

/** So many of a palette are the basic colors: always there, on the iPad with those someone added, on the PC with the rest. */
const BASIC: Record<DrawingTool, number> = { pen: 4, highlighter: 3, tape: 3 };
/** How finely and how far a width can be set. The figures have the five widths of the pen (`figureSize`). */
export const WIDTH_RANGE: Record<DrawingTool, { min: number; max: number; step: number }> = {
  pen: { min: .5, max: 12, step: .1 }, highlighter: { min: 4, max: 60, step: 1 }, tape: { min: 8, max: 80, step: 1 },
};

/** The palette of colors and widths of a kind: a ballpoint, a fountain pen, a pencil and the figures share the pen's. */
export const paletteOf = (key: InkKey): DrawingTool => key === "highlighter" || key === "tape" ? key : "pen";
export const widthOf = ({ widths, at }: InkWidths): number => widths[at];
export const figureSize = (shape: InkChoices): FigureSize => FIGURE_SIZES[Math.max(0, INK_WIDTHS.pen.indexOf(widthOf(shape)))];

/** The width each kind begins with, between the two next to it. */
const FIRST_WIDTH: Record<DrawingTool, number> = { pen: 3.5, highlighter: 21, tape: 21 };
const choices = (key: InkKey): InkChoices => {
  const palette = paletteOf(key), first = INK_WIDTHS[palette].indexOf(FIRST_WIDTH[palette]);
  return { color: INK_COLORS[palette][0], widths: INK_WIDTHS[palette].slice(first - 1, first + 2), at: 1 };
};

export const DEFAULT_INK_PREFERENCES: InkPreferences = {
  ballpoint: choices("ballpoint"), fountain: choices("fountain"), pencil: choices("pencil"),
  highlighter: choices("highlighter"), tape: choices("tape"),
  shape: { ...choices("shape"), command: "line", dash: "solid" },
  added: { pen: [], highlighter: [], tape: [] },
  eraser: "stroke", eraserSize: { widths: ERASER_SIZES, at: 1 }, erases: { pen: true, pencil: true, highlighter: true, tape: true, shape: true }, eraserReturns: false, shapeDelay: "normal", rectangle: false, pointer: "dot", finger: false, scratchOut: true, recordInk: false, paperOnly: false, tap: "system", squeeze: "palette",
  folded: false, dock: "top",
};

const STORAGE_KEY = "sigma-notebook-inks";

const isColor = (value: unknown): value is string => typeof value === "string" && /^#[0-9a-f]{6}$/.test(value);

const within = ({ min, max }: { min: number; max: number }) => (width: unknown): width is number => typeof width === "number" && width >= min && width <= max;
/** `width` was the one width there was, before three could be set. */
interface StoredWidths { widths?: unknown; at?: unknown; width?: unknown }
function readWidths<T extends InkWidths>(stored: StoredWidths | undefined, own: T, fits: (width: unknown) => width is number): T {
  if (fits(stored?.width)) return withWidth(own, stored.width);
  if (!Array.isArray(stored?.widths) || stored.widths.length !== own.widths.length || !stored.widths.every(fits)) return own;
  return { ...own, widths: stored.widths, at: stored.widths[stored.at as number] === undefined ? own.at : stored.at as number };
}
function readChoices(value: unknown, key: InkKey): InkChoices {
  // Before colors could be added, `color` was a place in `colors`.
  const stored = value as StoredWidths & { color?: unknown; colors?: unknown } | undefined;
  const color = Array.isArray(stored?.colors) ? stored.colors[stored.color as number] : stored?.color;
  return readWidths(stored, { ...choices(key), ...(isColor(color) && { color }) },
    key === "shape" ? (width): width is number => INK_WIDTHS.pen.includes(width as number) : within(WIDTH_RANGE[paletteOf(key)]));
}

/** Every color in hand is one of its palette: what a kind was left with is added where it is not there. */
function readAdded(value: unknown, kinds: readonly (readonly [InkKey, InkChoices])[]): InkPreferences["added"] {
  const of = (palette: DrawingTool) => {
    const stored = (value as Partial<Record<DrawingTool, unknown>> | undefined)?.[palette];
    const all = [...(Array.isArray(stored) ? stored.filter(isColor) : []), ...kinds.filter(([key]) => paletteOf(key) === palette).map(([, { color }]) => color)];
    return [...new Set(all)].filter(color => !basicColors(palette).includes(color));
  };
  return { pen: of("pen"), highlighter: of("highlighter"), tape: of("tape") };
}

/** Unknown values fall back one by one, so a damaged entry never keeps the tools from opening. */
export function readInkPreferences(json: string | null): InkPreferences {
  let stored: Partial<InkPreferences> = {};
  try { stored = (json && JSON.parse(json)) || {}; } catch { /* Use the defaults. */ }
  const base = DEFAULT_INK_PREFERENCES;
  const one = <T,>(value: unknown, allowed: readonly T[], other: T) => allowed.includes(value as T) ? value as T : other;
  const ballpoint = readChoices(stored.ballpoint, "ballpoint"), fountain = readChoices(stored.fountain, "fountain"), pencil = readChoices(stored.pencil, "pencil");
  const highlighter = readChoices(stored.highlighter, "highlighter"), tape = readChoices(stored.tape, "tape"), shape = readChoices(stored.shape, "shape");
  return {
    ballpoint, fountain, pencil, highlighter, tape,
    added: readAdded(stored.added, [["ballpoint", ballpoint], ["fountain", fountain], ["pencil", pencil], ["highlighter", highlighter], ["tape", tape], ["shape", shape]]),
    shape: { ...shape, dash: one(stored.shape?.dash, ["solid", "dashed", "dotted"], base.shape.dash),
      command: isFigureCommand(stored.shape?.command) ? stored.shape.command : base.shape.command },
    // "Only the highlighter" was a third way to erase before the eraser could choose what it takes.
    eraser: one(stored.eraser, ["partial", "stroke"], base.eraser),
    eraserSize: readWidths(typeof stored.eraserSize === "number" ? { width: stored.eraserSize } : stored.eraserSize, base.eraserSize, within(ERASER_RANGE)),
    erases: (stored.eraser as string) === "highlight" ? { pen: false, pencil: false, highlighter: true, tape: false, shape: false }
      : Object.fromEntries(ERASABLE.map(k => [k, (stored.erases as Partial<Record<Erasable, unknown>> | undefined)?.[k] !== false])) as Record<Erasable, boolean>,
    eraserReturns: stored.eraserReturns === true, rectangle: stored.rectangle === true, finger: stored.finger === true, paperOnly: stored.paperOnly === true,
    pointer: one(stored.pointer, POINTER_MODES, base.pointer),
    shapeDelay: one(stored.shapeDelay, Object.keys(SHAPE_DELAY) as (keyof typeof SHAPE_DELAY)[], base.shapeDelay),
    scratchOut: stored.scratchOut !== false, recordInk: stored.recordInk === true,
    tap: one(stored.tap, PENCIL_CHOICES, base.tap), squeeze: one(stored.squeeze, PENCIL_CHOICES, base.squeeze),
    folded: stored.folded === true, dock: one(stored.dock, DOCKS, base.dock),
  };
}

export const basicColors = (palette: DrawingTool): readonly string[] => INK_COLORS[palette].slice(0, BASIC[palette]);
/** The basic colors, then the added ones. */
export const ownColors = ({ added }: Pick<InkPreferences, "added">, palette: DrawingTool): readonly string[] => [...basicColors(palette), ...added[palette]];
/** The first `count` of them. The one in hand takes the last place if it comes further on. */
export function colorsInSight(own: readonly string[], color: string, count: number): string[] {
  const shown = own.slice(0, count);
  if (count > 0 && own.indexOf(color) >= count) shown[count - 1] = color;
  return shown;
}

const KEYS: readonly InkKey[] = ["ballpoint", "fountain", "pencil", "highlighter", "tape", "shape"];
/** Every kind of the palette which has the color `from` in hand goes on with `to`. */
const recolored = (preferences: InkPreferences, palette: DrawingTool, from: string, to: string): Partial<InkPreferences> =>
  Object.fromEntries(KEYS.filter(key => paletteOf(key) === palette && preferences[key].color === from).map(key => [key, { ...preferences[key], color: to }]));

/** Adds a color at the end of a palette, if it is new there. */
export const addColor = (preferences: InkPreferences, palette: DrawingTool, color: string): Partial<InkPreferences> =>
  ownColors(preferences, palette).includes(color) ? {} : { added: { ...preferences.added, [palette]: [...preferences.added[palette], color] } };
/** Takes a color for a kind, and adds it to its palette if it is new there: at the end, or in the place of the added color `instead`. */
export function takeColor(preferences: InkPreferences, key: InkKey, color: string, instead?: string): Partial<InkPreferences> {
  const palette = paletteOf(key), taken = { [key]: { ...preferences[key], color } };
  const added = preferences.added[palette], known = ownColors(preferences, palette).includes(color);
  if (instead === undefined || instead === color) return { ...taken, ...addColor(preferences, palette, color) };
  const others = known ? added.filter(other => other !== instead) : added.map(other => other === instead ? color : other);
  return { ...recolored(preferences, palette, instead, color), ...taken, added: { ...preferences.added, [palette]: others } };
}
/** Takes an added color away. What had it in hand goes on with the first one. */
export const dropColor = (preferences: InkPreferences, palette: DrawingTool, color: string): Partial<InkPreferences> => ({
  ...recolored(preferences, palette, color, INK_COLORS[palette][0]),
  added: { ...preferences.added, [palette]: preferences.added[palette].filter(other => other !== color) },
});

/** Sets the width in hand finely: the one of the three it was taken from is that from now on. */
export const fineWidth = <T extends InkWidths>(current: T, width: number): T => ({ ...current, widths: current.widths.map((other, i) => i === current.at ? width : other) });
/** Takes a width by its size. One which is not among the three takes the place of the nearest. */
export function withWidth<T extends InkWidths>(current: T, width: number): T {
  const away = current.widths.map(other => Math.abs(other - width)), at = away.indexOf(Math.min(...away));
  return fineWidth({ ...current, at }, width);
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
