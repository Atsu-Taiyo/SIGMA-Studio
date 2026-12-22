import { describe, expect, it } from "vitest";
import { strokeBounds, type InkPoint, type InkStroke } from "./ink";
import { readScratchOut, scratchOut } from "./scratch-out";
import { chance, inkOf, scribble, toErase, toStay, written, type ScratchCase } from "../../../tests/fixtures/scribbles";

const HANDS = 25;
let ids = 0;
const newId = () => "rest-" + ids++;
const taken = ({ line, under }: ScratchCase) => scratchOut(line, under, newId);
const tally = (cases: ScratchCase[]) => {
  const kinds = new Map<string, [taken: number, of: number]>();
  for (const one of cases) {
    const count = kinds.get(one.name) ?? [0, 0];
    kinds.set(one.name, [count[0] + (taken(one) ? 1 : 0), count[1] + 1]);
  }
  return kinds;
};
const word = (text: string, brush?: "highlighter" | "tape") => {
  const under = written(chance(1), text, 40, 40, 26);
  if (brush) under.push(inkOf([[36, 53], [40 + text.length * 25, 54]], brush, 21));
  return under;
};
const over = (width: number, passes = 14): InkPoint[] => scribble(chance(3), [36, 36, width, 32], { passes });

describe("scribbling over handwriting", () => {
  it("takes it away, whichever way it is scribbled", () => {
    const kinds = tally(toErase(HANDS));
    expect(kinds.size).toBeGreaterThanOrEqual(20);
    const all = [...kinds.values()], share = all.reduce((sum, [n]) => sum + n, 0) / (kinds.size * HANDS);
    expect(share).toBeGreaterThan(.97);
    for (const [name, [n]] of kinds) expect(n / HANDS, name).toBeGreaterThanOrEqual(.7);
  });

  it("never takes away anything under shading, waves, springs, letters written anew or crossed out by hand", () => {
    const kinds = tally(toStay(HANDS));
    expect(kinds.size).toBeGreaterThanOrEqual(20);
    expect([...kinds].filter(([, [n]]) => n > 0)).toEqual([]);
  });

  it("takes whole letters and only the hidden part of a long line", () => {
    const line = inkOf([[-100, 54], [400, 55]]), letters = word("73");
    const rest = scratchOut(over(56), [...letters, line], newId)!;
    for (const stroke of letters) expect(rest.get(stroke.id)).toEqual([]);
    const parts = rest.get(line.id)!;
    expect(parts).toHaveLength(2);
    const [left, right] = parts.map(part => strokeBounds([part])).sort((a, b) => a.left - b.left);
    expect(left.left + left.width).toBeGreaterThan(20);
    expect(left.left + left.width).toBeLessThan(50);
    expect(right.left).toBeGreaterThan(75);
    expect(right.left).toBeLessThan(110);
    for (const part of parts) expect(part.props.ink).toEqual(line.props.ink);
  });

  it("leaves what lies beside it, and a line which only its ends touch", () => {
    const beside = [...written(chance(2), "8", 130, 40, 26), inkOf([[-100, 70], [400, 71]])], letters = word("23");
    const rest = scratchOut(over(54), [...letters, ...beside], newId)!;
    expect([...rest.keys()].sort()).toEqual(letters.map(s => s.id).sort());
  });

  it.each(["highlighter", "tape"] as const)("takes a %s as well", brush => {
    const strokes = word("73", brush);
    const rest = scratchOut(over(64), strokes, newId)!;
    expect(rest.get(strokes[strokes.length - 1].id)).toEqual([]);
  });

  it("stays a stroke where nothing is written", () => {
    expect(scratchOut(over(56), [], newId)).toBeUndefined();
    expect(readScratchOut(over(56), []).no).toBe("blank");
  });

  it("means the same at every zoom", () => {
    const zoomed = <T extends { x: number; y: number }>(p: T, by: number) => ({ ...p, x: p.x * by, y: p.y * by });
    const strokes = word("73"), line = over(56);
    for (const scale of [.5, 2, 4]) {
      const small = strokes.map((s): InkStroke => ({ ...zoomed(s, 1 / scale), props: { ...s.props, points: s.props.points.map(p => zoomed(p, 1 / scale)) } }));
      expect(scratchOut(line.map(p => zoomed(p, 1 / scale)), small, newId, { scale })?.size, "zoom " + scale).toBe(strokes.length);
    }
  });

  it("does not mistake the side of a pencil for it", () => {
    const strokes = word("73"), held = (altitude: number) => over(56).map(p => ({ ...p, altitude }));
    expect(scratchOut(held(1.1), strokes, newId, { brush: "pencil" })?.size).toBe(strokes.length);
    expect(scratchOut(held(.4), strokes, newId, { brush: "pencil" })).toBeUndefined();
    expect(scratchOut(held(.4), strokes, newId, { brush: "pen" })?.size).toBe(strokes.length);
  });

  it("decides within a frame on a full page", () => {
    const next = chance(9), page = Array.from({ length: 500 }, (_, i) => {
      const x = 20 + i % 25 * 30, y = 20 + Math.floor(i / 25) * 45;
      return inkOf(Array.from({ length: 60 }, (_, k) => [x + 10 * Math.cos(k / 8) + next(), y + 14 * Math.sin(k / 8) + next()]));
    });
    const line = scribble(next, [20, 20, 700, 60], { passes: 60 });
    const times = Array.from({ length: 9 }, () => { const start = performance.now(); scratchOut(line, page, newId); return performance.now() - start; }).sort((a, b) => a - b);
    // It takes about a tenth of this. The limit only notices when the work grows with the page.
    expect(times[4]).toBeLessThan(60);
  });

  it("takes a letter scribbled over two and a half to three times, or in loops, but not a W or an m written over it", async () => {
    const { scratches, writing } = await import("../../../tests/fixtures/pen-cases");
    const rate = (name: string) => {
      const cases = scratches(7, 20).filter(c => c.name === name);
      return cases.filter(c => scratchOut(c.points, c.under!, newId, { scale: c.hand.zoom })).length / cases.length;
    };
    expect(rate("1文字を2往復半〜3往復")).toBeGreaterThanOrEqual(.7);
    expect(rate("2往復半〜3往復 横")).toBeGreaterThanOrEqual(.7);
    expect(rate("輪で3〜6周")).toBeGreaterThanOrEqual(.5);
    const kept = writing(7, 20).filter(c => !c.name.includes("参考") && scratchOut(c.points, c.under!, newId, { scale: c.hand.zoom }));
    expect(kept.map(c => c.name)).toEqual([]);
  });
});

