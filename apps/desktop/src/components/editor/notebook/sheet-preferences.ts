import { useSyncExternalStore } from "react";

/**
 * How the colored sheet was last used, and where it lies on the notes: on this device only. It is not part of a note, so
 * nothing of it is saved, synced, printed or undone, and no one else sees it.
 *
 * A part of the sheet lies on the paper, as a figure does, and its place is counted in the units of the paper. What a hand
 * needs to take hold of it is as large on the screen at every zoom.
 */
export type SheetMode = "full" | "part";
export interface SheetRect { x: number; y: number; width: number; height: number }
export interface SheetPreferences {
  mode: SheetMode;
  /** The ink the sheet hides; its color is the sheet's. */
  ink: string;
  /** 0..1 */
  density: number;
  /** Where the part sheet was left last, and on which note. On any other note only its size counts. */
  left?: SheetRect & { note: string };
  /** The sentence on what the sheet does has been shown. */
  told: boolean;
}
/** Red, green and blue of the pens, first; any color after them. */
export const SHEET_INKS = ["#ce4751", "#22836c", "#255fd7"] as const;
export const DEFAULT_SHEET: SheetPreferences = { mode: "full", ink: SHEET_INKS[0], density: 0.85, told: false };

const STORAGE_KEY = "sigma-notebook-sheet";
const HEX = /^#[0-9a-f]{6}$/i;
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;

export function readSheetPreferences(json: string | null): SheetPreferences {
  let stored: Partial<Record<keyof SheetPreferences, unknown>> = {};
  try { stored = JSON.parse(json ?? "{}") ?? {}; } catch { /* A broken entry starts over. */ }
  const left = stored.left as Partial<Record<keyof NonNullable<SheetPreferences["left"]>, unknown>> | undefined;
  const [x, y, width, height] = [left?.x, left?.y, left?.width, left?.height].map(number), note = left?.note;
  return {
    mode: stored.mode === "part" ? "part" : "full",
    ink: typeof stored.ink === "string" && HEX.test(stored.ink) ? stored.ink.toLowerCase() : DEFAULT_SHEET.ink,
    density: Math.min(1, Math.max(0, number(stored.density) ?? DEFAULT_SHEET.density)),
    ...(x !== undefined && y !== undefined && width && height && typeof note === "string" ? { left: { note, x, y, width, height } } : {}),
    told: stored.told === true,
  };
}

/** The paper below the sheet. `scale`: how large one of its units is on the screen. A board has no edges. */
export interface SheetPaper { scale: number; edges?: { width: number; height: number } }

/** On pages the part sheet is always whole on the paper, also when there are fewer of them than before. */
export function placeSheet(rect: SheetRect, { edges }: SheetPaper): SheetRect {
  if (!edges) return rect;
  const width = Math.min(rect.width, edges.width), height = Math.min(rect.height, edges.height);
  return { width, height, x: Math.max(0, Math.min(edges.width - width, rect.x)), y: Math.max(0, Math.min(edges.height - height, rect.y)) };
}

/** As it first comes, and the smallest a hand can make it. Both on the screen. */
const FIRST_SHEET = { width: 560, height: 240 };
export const MIN_SHEET = { width: 120, height: 72 };
/** With this much of it in sight the sheet is there, and does not come to the middle. */
const SEEN_PX = 44;
/** In the middle it leaves this much free on each side: a finger beside it still moves the page. */
const BESIDE_PX = 24;

/**
 * Where the part sheet comes out: where it was `left` on this note, as long as that is in `sight`. Else it comes to the
 * middle of what is seen, with the `size` it had last.
 */
export function bringSheet({ left, size, sight, paper }: { left?: SheetRect; size?: Pick<SheetRect, "width" | "height">; sight: SheetRect; paper: SheetPaper }): SheetRect {
  const { scale } = paper;
  if (left) {
    const kept = placeSheet(left, paper);
    const seen = (at: number, length: number, from: number, room: number) =>
      Math.min(at + length, from + room) - Math.max(at, from) >= Math.min(length, SEEN_PX / scale);
    if (seen(kept.x, kept.width, sight.x, sight.width) && seen(kept.y, kept.height, sight.y, sight.height)) return kept;
  }
  const fitting = (length: number | undefined, first: number, least: number, room: number) =>
    Math.max(least / scale, Math.min(length ?? first / scale, room - 2 * BESIDE_PX / scale));
  const width = fitting(size?.width, FIRST_SHEET.width, MIN_SHEET.width, sight.width);
  const height = fitting(size?.height, FIRST_SHEET.height, MIN_SHEET.height, sight.height);
  return placeSheet({ width, height, x: sight.x + (sight.width - width) / 2, y: sight.y + (sight.height - height) / 2 }, paper);
}

/** What a hand has hold of: the sheet itself, or the sides it pulls, by the points of the compass. */
export type SheetEdge = "move" | "n" | "s" | "w" | "e" | "nw" | "ne" | "sw" | "se";
/**
 * What a hand which lands on `point` takes hold of, or nothing beside the sheet. A side reaches as far out of the sheet as
 * into it (`reach`), so a finger has twice that. The middle half always moves the sheet, however small it is.
 */
export function edgeAt({ x, y, width, height }: SheetRect, point: { x: number; y: number }, reach: number): SheetEdge | undefined {
  const side = (at: number, from: number, length: number, first: string, last: string) => {
    const inner = Math.min(reach, length / 4);
    if (at < from - reach || at > from + length + reach) return undefined;
    return at < from + inner ? first : at > from + length - inner ? last : "";
  };
  const down = side(point.y, y, height, "n", "s"), across = side(point.x, x, width, "w", "e");
  return down === undefined || across === undefined ? undefined : (down + across || "move") as SheetEdge;
}

/** The sheet after `edge` was pulled by (dx, dy) from `from`. The other sides stay where they are. */
export function dragSheet(from: SheetRect, edge: SheetEdge, dx: number, dy: number, paper: SheetPaper): SheetRect {
  if (edge === "move") return placeSheet({ ...from, x: from.x + dx, y: from.y + dy }, paper);
  const pulled = (start: number, length: number, first: boolean, last: boolean, by: number, least: number, room?: number): [number, number] => {
    // Zoomed out, a sheet can be smaller on the screen than a hand can make it there.
    const min = Math.min(length, least / paper.scale), end = start + length;
    if (last) return [start, Math.max(min, Math.min((room ?? Infinity) - start, length + by))];
    const at = first ? Math.min(end - min, Math.max(room === undefined ? -Infinity : 0, start + by)) : start;
    return [at, end - at];
  };
  const [x, width] = pulled(from.x, from.width, edge.includes("w"), edge.includes("e"), dx, MIN_SHEET.width, paper.edges?.width);
  const [y, height] = pulled(from.y, from.height, edge.includes("n"), edge.includes("s"), dy, MIN_SHEET.height, paper.edges?.height);
  return { x, y, width, height };
}

/** Whether the sheet is out on a note, and where a part of it lies there. A note whose tab comes back has it as it was. */
export interface NoteSheet { out: boolean; rect?: SheetRect }
const AWAY: NoteSheet = { out: false };

let preferences: SheetPreferences | undefined;
let notes: ReadonlyMap<string, NoteSheet> = new Map();
const listeners = new Set<() => void>();
const subscribe = (changed: () => void) => { listeners.add(changed); return () => { listeners.delete(changed); }; };
const tell = () => { for (const changed of listeners) changed(); };
function current(): SheetPreferences {
  if (preferences) return preferences;
  try { preferences = readSheetPreferences(localStorage.getItem(STORAGE_KEY)); } catch { preferences = DEFAULT_SHEET; }
  return preferences;
}

export const useSheetPreferences = () => useSyncExternalStore(subscribe, current, () => DEFAULT_SHEET);
export function changeSheet(next: Partial<SheetPreferences>) {
  preferences = { ...current(), ...next };
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences)); } catch { /* It still applies now. */ }
  tell();
}

export const noteSheet = (note: string) => notes.get(note) ?? AWAY;
export const useNoteSheet = (note: string) => useSyncExternalStore(subscribe, () => noteSheet(note), () => AWAY);
/** Whether it is out there. Where only the whole sheet was out, a part of it has no place yet. */
const isOut = ({ out, rect }: NoteSheet) => out && (current().mode === "full" || !!rect);
export const useSheetOut = (note: string) => useSyncExternalStore(subscribe, () => isOut(noteSheet(note)), () => false);
/** The whole sheet is out there, which covers the screen. */
export const useWholeSheet = (note: string) => useSyncExternalStore(subscribe, () => noteSheet(note).out && current().mode === "full", () => false);
const keep = (note: string, change: Partial<NoteSheet>) => { notes = new Map(notes).set(note, { ...noteSheet(note), ...change }); };
export function putAwaySheet(note: string) {
  keep(note, { out: false });
  tell();
}
/** The part sheet lies here on the note from now on. */
export function leaveSheet(note: string, { x, y, width, height }: SheetRect) {
  const rect = { x, y, width, height };
  keep(note, { rect });
  changeSheet({ left: { note, ...rect } });
}
/** Takes the sheet out on a note, of which `sight` is seen. A part of it is where it can be seen (`bringSheet`). */
export function takeOutSheet(note: string, sight: SheetRect, paper: SheetPaper) {
  const { mode, left } = current(), { rect } = noteSheet(note);
  keep(note, { out: true });
  if (mode === "part") leaveSheet(note, bringSheet({ left: rect ?? (left?.note === note ? left : undefined), size: left, sight, paper }));
  else tell();
}
