import { useCallback, useState } from "react";

/**
 * How the colored sheet was last used: on this device only. It is not part of the note, so nothing of it is saved,
 * synced, printed or undone, and no one else sees it.
 */
export type SheetMode = "full" | "part";
export interface SheetRect { x: number; y: number; width: number; height: number }
export interface SheetPreferences {
  mode: SheetMode;
  /** The ink the sheet hides; its color is the sheet's. */
  ink: string;
  /** 0..1 */
  density: number;
  /** The part sheet, on the screen. Undefined until it is first placed. */
  rect?: SheetRect;
  /** The sentence on what the sheet does has been shown. */
  told: boolean;
}
/** Red, green and blue of the pens, first; any color after them. */
export const SHEET_INKS = ["#ce4751", "#22836c", "#255fd7"] as const;
export const DEFAULT_SHEET: SheetPreferences = { mode: "full", ink: SHEET_INKS[0], density: 0.85, told: false };
export const MIN_SHEET = { width: 120, height: 72 };

const STORAGE_KEY = "sigma-notebook-sheet";
const HEX = /^#[0-9a-f]{6}$/i;
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;

export function readSheetPreferences(json: string | null): SheetPreferences {
  let stored: Partial<Record<keyof SheetPreferences, unknown>> = {};
  try { stored = JSON.parse(json ?? "{}") ?? {}; } catch { /* A broken entry starts over. */ }
  const rect = stored.rect as Partial<Record<keyof SheetRect, unknown>> | undefined;
  const [x, y, width, height] = [rect?.x, rect?.y, rect?.width, rect?.height].map(number);
  return {
    mode: stored.mode === "part" ? "part" : "full",
    ink: typeof stored.ink === "string" && HEX.test(stored.ink) ? stored.ink.toLowerCase() : DEFAULT_SHEET.ink,
    density: Math.min(1, Math.max(0, number(stored.density) ?? DEFAULT_SHEET.density)),
    ...(x !== undefined && y !== undefined && width && height ? { rect: { x, y, width, height } } : {}),
    told: stored.told === true,
  };
}

/** The area the part sheet may use: below the bar, inside the screen. */
export interface SheetBounds { left: number; top: number; right: number; bottom: number }

/** The part sheet always stays whole on the screen, however the screen turns or shrinks. */
export function placeSheet(rect: SheetRect | undefined, bounds: SheetBounds): SheetRect {
  const room = { width: bounds.right - bounds.left, height: bounds.bottom - bounds.top };
  const start = rect ?? {
    width: Math.min(room.width - 48, 560), height: Math.min(room.height / 3, 240),
    x: bounds.left + room.width / 2 - Math.min(room.width - 48, 560) / 2, y: bounds.top + room.height / 3,
  };
  const width = Math.min(room.width, Math.max(MIN_SHEET.width, start.width));
  const height = Math.min(room.height, Math.max(MIN_SHEET.height, start.height));
  return {
    width, height,
    x: Math.min(bounds.right - width, Math.max(bounds.left, start.x)),
    y: Math.min(bounds.bottom - height, Math.max(bounds.top, start.y)),
  };
}

export type SheetEdge = "move" | "nw" | "ne" | "sw" | "se";
/** The rect after dragging `edge` by (dx, dy) from `from`. A corner never makes the sheet smaller than `MIN_SHEET`. */
export function dragSheet(from: SheetRect, edge: SheetEdge, dx: number, dy: number, bounds: SheetBounds): SheetRect {
  if (edge === "move") return placeSheet({ ...from, x: from.x + dx, y: from.y + dy }, bounds);
  let { x, y, width, height } = from;
  const right = x + width, bottom = y + height;
  if (edge === "nw" || edge === "sw") { x = Math.max(bounds.left, Math.min(right - MIN_SHEET.width, x + dx)); width = right - x; }
  else width = Math.max(MIN_SHEET.width, Math.min(bounds.right - x, width + dx));
  if (edge === "nw" || edge === "ne") { y = Math.max(bounds.top, Math.min(bottom - MIN_SHEET.height, y + dy)); height = bottom - y; }
  else height = Math.max(MIN_SHEET.height, Math.min(bounds.bottom - y, height + dy));
  return { x, y, width, height };
}

export function storedSheetPreferences(): SheetPreferences {
  try { return readSheetPreferences(localStorage.getItem(STORAGE_KEY)); } catch { return DEFAULT_SHEET; }
}
export function useSheetPreferences() {
  const [preferences, setPreferences] = useState(storedSheetPreferences);
  const change = useCallback((next: Partial<SheetPreferences>) => setPreferences(current => {
    const merged = { ...current, ...next };
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(merged)); } catch { /* It still applies now. */ }
    return merged;
  }), []);
  return [preferences, change] as const;
}
