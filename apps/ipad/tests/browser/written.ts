import { expect, type Page } from "@playwright/test";
import type { SigmaDocument } from "../../../desktop/src/features/document";
import { addInkStrokes, createInkStroke } from "../../../desktop/src/lib/notebook-ink";
import type { Handwriting } from "../../handwriting";
import type { ReadInk } from "../../read-handwriting";

/** Words written by hand at a place on a sheet, counted from 0. */
export interface Written { words: string; x: number; y: number; sheet?: number }
/** How far apart the letters stand, and how large they are. */
const STEP = 26, SIZE = 20;

/** The name of the stroke of a letter. It says which letter it is, and of which words. */
const nameOf = (place: string, at: number, letter: string) => `letter-${place}-${at}-${letter.codePointAt(0)!.toString(16)}`;
export const lettersOf = ({ words, x, y, sheet = 0 }: Written) => Array.from(words, (letter, at) => nameOf(`${sheet}.${x}.${y}`, at, letter));

/** A note with these words, one stroke for each letter, and as many sheets as they need. On a board they lie where they are. */
export function withWriting(doc: SigmaDocument, ...all: Written[]): SigmaDocument {
  const board = doc.pageLayout?.preset === "whiteboard", sheets = Array.from({ length: Math.max(...all.map(({ sheet = 0 }) => sheet)) + 1 }, (_, i) => ({ type: "pageSection", id: `sheet-${i}` }) as SigmaDocument["content"][number]);
  return addInkStrokes(board ? doc : { ...doc, content: [sheets[0], ...doc.content, ...sheets.slice(1)] }, all.flatMap(one => Array.from(one.words, (_, at) => {
    const points = Array.from({ length: 12 }, (_, i) => ({ x: one.x + at * STEP + i / 11 * SIZE, y: one.y + (Math.sin(i * 1.4 + at) + 1) / 2 * SIZE }));
    return { ...createInkStroke(points, "pen", "#1e263b", 2.5,
      board ? undefined : { type: "sheet", sectionId: `sheet-${one.sheet ?? 0}`, leaf: 0, dx: points[0].x, dy: points[0].y }), id: lettersOf(one)[at] };
  })));
}

/** Reads such strokes in the place of Vision (`Handwriting.swift`), always in the same way. Others are no letters. */
export const readInk = (sheets: Handwriting[]): ReadInk[] => sheets.map(({ strokes }) => {
  let text = "", last = "";
  return { at: strokes.map(({ id }) => {
    const [kind, place, , letter] = id.split("-");
    if (kind !== "letter") return -1;
    if (last && place !== last) text += " ";
    last = place;
    text += String.fromCodePoint(parseInt(letter, 16));
    return text.length - 1;
  }), text };
});

/** The one place which is marked now is that of these letters, close around their lines, and nothing lies over it. */
export async function expectMark(page: Page, letters: string[]) {
  await expect.poll(() => page.evaluate(ids => {
    const box = (at: string) => document.querySelector(at)?.getBoundingClientRect();
    const mark = box(".page-canvas .notebook-found[data-now]"), lines = ids.flatMap(id => box(`.page-canvas [data-overlay-shape-id="${id}"] path`) ?? []);
    if (!mark || lines.length < ids.length) return `${mark ? "a" : "no"} mark, ${lines.length} letters`;
    const room = [Math.min(...lines.map(line => line.left)) - mark.left, Math.min(...lines.map(line => line.top)) - mark.top,
      mark.right - Math.max(...lines.map(line => line.right)), mark.bottom - Math.max(...lines.map(line => line.bottom))];
    if (room.some(side => side < 0 || side > 10)) return `room ${room.map(Math.round)}`;
    const over = [mark.left + 1, mark.right - 1].flatMap(x => [mark.top + 1, mark.bottom - 1].map(y => document.elementFromPoint(x, y))).find(el => !el?.closest(".page-canvas"));
    return over === undefined ? "in sight" : `under ${over?.className ?? "the edge"}`;
  }, letters)).toBe("in sight");
}
