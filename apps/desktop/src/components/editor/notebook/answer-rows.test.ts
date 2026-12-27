import { describe, expect, it } from "vitest";
import { inked, quadratic, twoRows, word } from "../../../../tests/helpers/hand";
import { answerRows } from "./answer-rows";

type Lines = ReturnType<typeof word>;
/** The rows as the numbers of what was written, in the order in which it was written: `[[0, 1], [2]]` where the third stands in a row of its own. */
const read = (...parts: Lines[]) => {
  const ink = parts.map(inked), of = new Map(ink.flatMap((lines, i) => lines.map(line => [line.id, i])));
  return answerRows(ink.flat()).map(row => [...new Set(row.map(({ id }) => of.get(id)!))].sort((a, b) => a - b));
};
const flat = (x1: number, x2: number, y: number): Lines => [[[x1, y], [(x1 + x2) / 2, y - 1], [x2, y]]];

describe("the rows of an answer", () => {
  it("are read from the top, and keep their strokes in the order in which they were written", () => {
    expect(read(word("x+y=5", 60, 100, 30), word("2x-y=1", 60, 152, 30), word("3x=6", 60, 204, 30))).toEqual([[0], [1], [2]]);
    // The second one was written first.
    const second = inked(word("b=2", 60, 152, 30)), first = inked(word("a=1", 60, 100, 30));
    expect(answerRows([...second, ...first])).toEqual([first, second]);
  });
  it("have none where nothing is written, and none of what is only a dot or a line between two parts", () => {
    expect(answerRows([])).toEqual([]);
    expect(read(word("x=1", 60, 100, 30), [[[400, 40], [400.4, 40.4]]], flat(40, 520, 158), word("y=2", 60, 178, 30))).toEqual([[0], [3]]);
  });

  it("run up or down across the paper as a hand writes them", () => {
    const slanted = (letters: string, y: number, rise: number) => Array.from(letters).flatMap((letter, i) => word(letter, 60 + i * 26, y + i * rise, 30));
    expect(read(slanted("2x+3y=12-4x+6", 100, 2.4), slanted("2x+4x+3y=12+6", 154, 2.4), slanted("6x+3y=1", 208, 2.4))).toEqual([[0], [1], [2]]);
    expect(read(slanted("2x+3y=12-4x+6", 140, -2.4), slanted("2x+4x+3y=12+6", 194, -2.4))).toEqual([[0], [1]]);
  });
  it("hold fractions, exponents and roots together", () => {
    expect(read(quadratic(60, 100))).toEqual([[0]]);
    expect(read(word("ax", 60, 100, 32), word("2", 112, 92, 15), word("+bx+c=0", 128, 100, 32), quadratic(60, 166), word("x=1", 60, 290, 32))).toEqual([[0, 1, 2], [3], [4]]);
    // The bar goes first, then what stands over it and under it.
    expect(read([...flat(100, 160, 120), ...word("1", 118, 82, 30), ...word("2", 118, 128, 30)], word("+3", 172, 104, 30))).toEqual([[0, 1]]);
  });
  it("end at the line under a result, and go on below it", () => {
    expect(read(word("x=2", 60, 100, 30), flat(56, 142, 138), word("y=5-2=3", 60, 156, 30))).toEqual([[0, 1], [2]]);
  });
  it("have what stands further to the right of them, as a condition or the number of an equation", () => {
    expect(read(word("x+y=5", 60, 100, 30), word("(1)", 400, 100, 30), word("2x-y=1", 60, 152, 30), word("(2)", 400, 152, 30))).toEqual([[0, 1], [2, 3]]);
  });
  it("are read down the left column first where there are two", () => {
    const left = ["x+y=5", "2x-y=1", "3x=6"].map((letters, i) => word(letters, 60, 100 + 52 * i, 30)), right = ["x=2", "y=5-2", "y=3"].map((letters, i) => word(letters, 460, 104 + 52 * i, 30));
    expect(read(...left, ...right)).toEqual([[0], [1], [2], [3], [4], [5]]);
  });
  it("keep a figure with its letters apart from the rows above and below it", () => {
    const triangle: Lines = [[[120, 300], [260, 180], [320, 300], [120, 300]]];
    expect(read(word("ab=4", 60, 60, 30), [...triangle, ...word("a", 250, 158, 20), ...word("b", 98, 296, 20), ...word("c", 326, 296, 20)], word("bc=5", 60, 372, 30))).toEqual([[0], [1], [2]]);
  });
  it("are one where it is not clear that they are two: a row torn apart could not be read", () => {
    // Without any room between them.
    const [a, b] = [word("x+y=5", 60, 100, 32), word("2x-y=1", 60, 118, 32)];
    expect(read(a, b)).toEqual([[0, 1]]);
    expect(read(twoRows(60, 100))).toEqual([[0], [0]]);
  });
});
