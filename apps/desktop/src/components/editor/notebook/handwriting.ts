import type { SigmaDocument } from "@/features/document";
import { compileTerms, firstTermMatch, normalizeSearchText, searchTerms } from "@/lib/workspace-body-search";
import { joinAreas, shapesArea, type Area } from "./figures";
import type { CanvasSpace } from "./ink-geometry";
import { pageViewOf } from "./page-view";

/** What is written by hand on one sheet of a note, in letters. */
export interface WrittenSheet {
  text: string;
  strokes: readonly string[];
  /** At which letter of the text each of the strokes stands; -1 at none. */
  at: readonly number[];
}
/**
 * Reads what is written by hand in a note, and tells what it knows, again each time that it knows more. `reading`: there is more to come.
 * It gives back how it is stopped.
 */
export type ReadHandwriting = (doc: SigmaDocument, tell: (sheets: readonly WrittenSheet[], reading: boolean) => void) => () => void;

/** What came of strokes which were to become a formula. */
export type FormulaRead =
  | { tex: string }
  /** They were looked at, and no formula was seen in them. */
  | { unreadable: true }
  | NotRead;
/** They could not be looked at now. */
export interface NotRead {
  /** Said as it is. Left out where there is nothing to say but that it did not work. */
  problem: string | undefined;
  /** What can be done about it. It gives back what is in the way after that, and where nothing is they are read again. Left out, only trying once more may help. */
  help?: { label: string; act(): Promise<NotRead | undefined> };
  /** Nothing helps now, not even trying once more. */
  final?: boolean;
}

/** Reads some strokes as one formula, in the TeX of the note. It may take seconds, and what is written may leave the device for it. */
export interface FormulaReader {
  /** Before the first time the app asks the person whether it may. Not so: nothing is read. */
  allowed(): Promise<boolean>;
  /** The strokes are given where they lie to each other, as data (docs/sigma-doc-schema.md 「筆跡のデータ」). Nothing comes back once it is stopped. */
  read(strokes: readonly { id: string; data: string }[], stop: AbortSignal): Promise<FormulaRead | undefined>;
}

/** The strokes of each letter of some words, in the order in which they are read. */
export type Letters = readonly (readonly string[])[];

function lettersOf({ strokes, at }: WrittenSheet) {
  const own = new Map<number, string[]>();
  at.forEach((letter, i) => { const some = own.get(letter); if (some) some.push(strokes[i]); else own.set(letter, [strokes[i]]); });
  return (from: number, length: number): Letters => Array.from({ length }, (_, i) => own.get(from + i) ?? []).filter(some => some.length);
}

/** All places on a sheet where these words are written. The letters have to be the same: how they are spaced is not seen well in handwriting. */
export function findWritten(sheet: WrittenSheet, query: string): Letters[] {
  const letters = Array.from(normalizeSearchText(query).replace(/\s/gu, ""), letter => letter.replace(/[.*+?^${}()|[\]\\]/u, "\\$&"));
  const found = letters.length ? [...sheet.text.matchAll(new RegExp(letters.join("\\s*"), "giu"))] : [];
  if (!found.length) return [];
  const strokes = lettersOf(sheet);
  return found.map(({ 0: words, index }) => strokes(index, words.length)).filter(some => some.length);
}

/** The place which the library shows of the handwriting (`firstTermMatch`): the first of the words, on the first sheet which has one. */
export function firstWritten(sheets: readonly WrittenSheet[], query: string): Letters | undefined {
  const terms = compileTerms(searchTerms(query));
  for (const sheet of sheets) {
    const match = firstTermMatch(sheet.text, terms), strokes = lettersOf(sheet);
    if (!match) continue;
    const own = strokes(match.index, match.length);
    if (own.length) return own;
    // None of its letters was told from the ones beside it.
    const beside = sheet.at.reduce((near, at) => at >= 0 && Math.abs(at - match.index) < Math.abs(near - match.index) ? at : near, Infinity);
    if (beside < Infinity) return strokes(beside, 1);
  }
}

/** Room around the letters, so that their mark does not touch them. */
const ROOM = 4;

/** Where some letters lie on the paper now, also where they are not drawn: an area for each line in which they were written. */
export function writtenLines(canvas: HTMLElement, letters: Letters): Area[] {
  const lines: Area[] = [], shapes = pageViewOf(canvas)?.shapeById;
  let last: Area | undefined;
  for (const strokes of letters) {
    // A stroke may have been erased since it was read.
    const letter = shapesArea(strokes.flatMap(id => shapes?.get(id) ?? []));
    if (!letter) continue;
    // Where the words go on in another line, they begin again further left.
    if (last && letter.left + letter.width / 2 > last.left) lines[lines.length - 1] = joinAreas([lines[lines.length - 1], letter])!;
    else lines.push(letter);
    last = letter;
  }
  return lines.map(({ left, top, width, height }) => ({ left: left - ROOM, top: top - ROOM, width: width + 2 * ROOM, height: height + 2 * ROOM }));
}

export function areaOnScreen({ screen, scale }: CanvasSpace, { left, top, width, height }: Area) {
  const at = screen({ x: left, y: top });
  return new DOMRect(at.x, at.y, width * scale, height * scale);
}
