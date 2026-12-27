import type { SigmaDocument } from "@/features/document";
import type { InkLine } from "@/features/drawing";
import { addInkStrokes, createInkLine, createInkStroke } from "@/lib/notebook-ink";

/**
 * Letters as a hand writes them: each a few strokes, in a square from the top of a high letter (0) to its foot (1). They
 * are read by nobody here. They only have to look like a formula, and to be as large as one.
 */
const LETTERS: Record<string, [number, number][][]> = {
  x: [[[.08, .42], [.3, .6], [.62, 1]], [[.62, .4], [.34, .7], [.06, .98]]],
  y: [[[.08, .42], [.12, .62], [.3, .74], [.52, .62], [.6, .42]], [[.62, .4], [.56, .86], [.4, 1.24], [.12, 1.22]]],
  a: [[[.56, .5], [.32, .4], [.1, .62], [.14, .9], [.36, .96], [.56, .72], [.58, .46], [.58, .82], [.72, .98]]],
  b: [[[.12, .02], [.1, .5], [.12, .98], [.4, .96], [.56, .74], [.4, .52], [.14, .62]]],
  c: [[[.54, .48], [.3, .42], [.1, .66], [.2, .94], [.56, .92]]],
  "0": [[[.32, .04], [.1, .34], [.12, .8], [.34, .98], [.56, .72], [.54, .24], [.3, .04]]],
  "1": [[[.18, .18], [.34, .02], [.34, .98]]],
  "2": [[[.1, .22], [.3, .02], [.54, .2], [.42, .52], [.08, .96], [.6, .96]]],
  "3": [[[.12, .1], [.4, .02], [.54, .22], [.26, .46], [.56, .66], [.42, .96], [.08, .9]]],
  "4": [[[.4, .02], [.06, .66], [.64, .66]], [[.44, .36], [.44, 1]]],
  "5": [[[.18, .06], [.14, .44], [.46, .42], [.56, .72], [.36, .98], [.08, .9]], [[.16, .06], [.56, .04]]],
  "6": [[[.48, .04], [.16, .42], [.12, .82], [.34, .98], [.56, .78], [.4, .54], [.14, .7]]],
  "=": [[[.06, .56], [.6, .54]], [[.06, .78], [.6, .76]]],
  "-": [[[.08, .68], [.56, .66]]],
  "+": [[[.08, .68], [.6, .66]], [[.34, .42], [.34, .94]]],
  "±": [[[.08, .5], [.6, .48]], [[.34, .26], [.34, .74]], [[.08, .92], [.6, .9]]],
  "(": [[[.4, -.04], [.16, .3], [.16, .76], [.4, 1.08]]],
  ")": [[[.16, -.04], [.4, .3], [.4, .76], [.16, 1.08]]],
};
type Line = [number, number][];
/** Some letters after each other, `size` high, which begin at a place. */
export function word(letters: string, x: number, y: number, size: number, step = .78): Line[] {
  return Array.from(letters).flatMap((letter, i) => (LETTERS[letter] ?? []).map(stroke => stroke.map(([a, b]): [number, number] => [x + (i * step + a) * size, y + b * size])));
}
/** x = (-b ± √(b² - 4ac)) / 2a */
export const quadratic = (x: number, y: number): Line[] => [
  ...word("x=", x, y + 26, 34), [[x + 66, y + 48], [x + 180, y + 46], [x + 300, y + 48]],
  ...word("-b±", x + 68, y, 32), [[x + 146, y + 22], [x + 154, y + 34], [x + 164, y - 8], [x + 230, y - 9], [x + 296, y - 8]],
  ...word("b", x + 168, y, 32), ...word("2", x + 189, y - 4, 15), ...word("-4ac", x + 198, y, 32), ...word("2a", x + 156, y + 58, 32),
];
/** Two equations, one below the other. */
export const twoRows = (x: number, y: number): Line[] => [...word("x+y=5", x, y, 32), ...word("2x-y=1", x, y + 56, 32)];

/** The pencil gives a point every few millimeters, and rounds the corners on its way. */
const asWritten = (line: Line) => line.flatMap(([x, y], i) => {
  const [nx, ny] = line[i + 1] ?? [x, y], count = i < line.length - 1 ? 5 : 1;
  return Array.from({ length: count }, (_, k) => ({ x: x + (nx - x) * k / count, y: y + (ny - y) * k / count }));
});
/** These lines as they lie on the paper. */
export const inked = (lines: readonly Line[]): InkLine[] => lines.map(line => createInkLine(asWritten(line), "pen", "#1e263b", 2.5));

/** The note with these lines in its handwriting, on one of its sheets or on the board. */
export function withLines(doc: SigmaDocument, lines: Line[], { color = "#1e263b", id = "hand", brush = "pen" as "pen" | "highlighter", sheet = 0 } = {}): SigmaDocument {
  const board = doc.pageLayout?.preset === "whiteboard", sheets = doc.content.filter(block => block.type === "pageSection");
  const base = board || sheets.length ? doc : { ...doc, content: [{ type: "pageSection", id: "sheet-hand" } as SigmaDocument["content"][number], ...doc.content] };
  const sectionId = sheets[sheet]?.id ?? "sheet-hand";
  return addInkStrokes(base, lines.map((line, n) => {
    const points = asWritten(line);
    return { ...createInkStroke(points, brush, color, brush === "pen" ? 2.5 : 21, board ? undefined : { type: "sheet", sectionId, leaf: 0, dx: points[0].x, dy: points[0].y }), id: `${id}-${n}` };
  }));
}
