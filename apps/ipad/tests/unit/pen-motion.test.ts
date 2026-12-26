import { describe, expect, it } from "vitest";
import { Sigma, TIP } from "../../NoteMark";
import { penMotion } from "../../pen-motion";

type Look = { ms: number; css: string };
type Place = [x: number, y: number];

/** The motions as WebKit is told of them: how long each one takes, and its looks at their times. */
function motions(beginMs: number) {
  const { css, ...parts } = penMotion(beginMs);
  const read = (animation: string) => {
    const [, name, duration] = animation.match(/^(\S+) (\d+)ms linear$/)!;
    const [, frames] = css.split("\n").map(rule => rule.match(/^@keyframes (\S+) \{ (.*) \}$/)!.slice(1)).find(([of]) => of === name)!;
    const looks = [...frames.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, times, look]) =>
      times.split(",").map((at): Look => ({ ms: Number.parseFloat(at) / 100 * Number(duration), css: look.trim() })));
    return { duration: Number(duration), looks };
  };
  const windows = [...parts.strokes, parts.line].map(({ edge, there, back }) => ({ edge, there: read(there), back: read(back) }));
  return { windows, pen: read(parts.pen), reveal: read(parts.reveal), logo: read(parts.logo) };
}
/** In the units of the logo. */
const moved = (css: string): Place => { const [, x, y] = css.match(/translate\((-?[\d.]+)%, (-?[\d.]+)%\)/)!; return [Number(x) * 10.24, Number(y) * 10.24]; };
/** Where something is between two of its looks. */
function at(looks: Look[], ms: number): Place {
  const next = Math.max(1, looks.findIndex(look => look.ms >= ms - 1e-6)), [a, b] = [looks[next - 1], looks[next]], u = (ms - a.ms) / (b.ms - a.ms || 1);
  const [from, to] = [moved(a.css), moved(b.css)];
  return [from[0] + (to[0] - from[0]) * u, from[1] + (to[1] - from[1]) * u];
}
/** How far a place is within an edge (negative: outside of it). */
function within(edge: string, [x, y]: Place) {
  const corners = [...edge.matchAll(/(-?[\d.]+)% (-?[\d.]+)%/g)].map(([, x, y]): Place => [Number(x) * 10.24, Number(y) * 10.24]);
  let inside = false, nearest = Infinity;
  corners.forEach(([bx, by], i) => {
    const [ax, ay] = corners.at(i - 1)!, [dx, dy] = [bx - ax, by - ay], u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    nearest = Math.min(nearest, Math.hypot(x - ax - dx * u, y - ay - dy * u));
    if (ay > y !== by > y && x < ax + dx * (y - ay) / dy) inside = !inside;
  });
  return inside ? nearest : -nearest;
}
/** When the tip comes to the paper, to the three corners, to the end of the Σ and to its place. */
const [PAPER, LEFT, MIDDLE, HEEL, WRITTEN, REST] = [105, 290, 408, 538, 710, 860];

describe("the pen of the logo", () => {
  it.each([0, 1000])("needs nothing of a busy page if it comes after %i ms: all begins at once, ends together, and only moves or fades", beginMs => {
    const { windows, ...rest } = motions(beginMs), all = [...windows.flatMap(({ there, back }) => [there, back]), ...Object.values(rest)];
    expect(all).toHaveLength(15);
    for (const { duration, looks } of all) {
      expect(duration).toBe(beginMs + 930);
      expect([looks[0].ms, looks.at(-1)!.ms]).toEqual([0, duration]);
      expect(looks.every((look, i) => !i || look.ms >= looks[i - 1].ms)).toBe(true);
      expect(new Set(looks.flatMap(({ css }) => css.split(";").map(part => part.split(":")[0].trim())))).toSatisfy((moving: Set<string>) =>
        [...moving].every(property => ["transform", "opacity", "animation-timing-function"].includes(property)));
    }
    // Nothing is quite transparent before: WebKit would not have drawn it when its turn comes.
    for (const { looks } of [rest.pen, rest.logo, rest.reveal]) expect(looks[0].css).not.toMatch(/opacity: 0(;|$)/);
    // It has not begun yet.
    expect(rest.pen.looks.filter(({ ms }) => ms <= beginMs).every(({ css }) => css === rest.pen.looks[0].css)).toBe(true);
  });

  it("writes with its tip: the ink reaches just as far, and does not move itself", () => {
    const { windows, pen } = motions(0);
    for (const { there, back } of windows) {
      expect(back.looks.map(({ ms }) => ms)).toEqual(there.looks.map(({ ms }) => ms));
      for (const [i, look] of there.looks.entries()) moved(look.css).forEach((by, axis) => expect(by + moved(back.looks[i].css)[axis]).toBeCloseTo(0, 6));
    }
    const strokes = windows.slice(0, -1).map(({ edge, there: { looks } }) => ({ edge, looks, from: looks[2].ms, to: looks.at(-3)!.ms, out: looks.at(-2)!.ms }));
    for (let ms = PAPER; ms <= WRITTEN; ms += 5) {
      const tip = at(pen.looks, ms), reach = (some: typeof strokes) => Math.max(...some.map(({ edge, looks }) => {
        const [x, y] = at(looks, ms);
        return within(edge, [tip[0] + TIP[0] - x, tip[1] + TIP[1] - y]);
      }));
      const written = strokes.filter(({ from, to }) => ms >= from && ms <= to);
      if (written.length) expect(Math.abs(reach(written)), `${ms} ms`).toBeLessThan(1);
      // In a corner the ink of the stroke before fills it, until the next one begins.
      else expect(reach(strokes.filter(({ to, out }) => ms > to && ms < out)), `${ms} ms`).toBeGreaterThan(-2);
    }
  });

  it("writes all of the Σ, and shows nothing of a stroke before its turn", () => {
    const { strokes } = penMotion(0), { windows } = motions(0), { d: whole, transform } = Sigma({}).props as Record<string, string>;
    const [left, top, wide, high] = transform.match(/-?[\d.]+/g)!.map(Number);
    const seen = (outline: string, i: number, look: number) => [...outline.matchAll(/([\d.]+) ([\d.]+)/g)].map(([, x, y]) => {
      const { edge, there: { looks } } = windows[i], at = moved(looks.at(look)!.css);
      return within(edge, [Number(x) * wide + left - at[0], Number(y) * high + top - at[1]]) > 0;
    });
    // If the Σ gets another shape, its strokes need that too: in the end each curve of its outline is seen in one of them.
    const curves = whole.match(/[CQ][\d. ]*\d/g)!;
    expect(curves).toHaveLength(16);
    for (const curve of curves) expect(strokes.some(({ d }, i) => d.includes(curve) && seen(curve, i, -1).every(Boolean)), curve).toBe(true);
    strokes.forEach(({ d }, i) => expect(seen(d, i, 0), d).not.toContain(true));
  });

  it("eases into each corner and out of it, dashes in between, and ends as it stands in the logo", () => {
    const { pen } = motions(0), speed = (ms: number) => { const [a, b] = [at(pen.looks, ms - 5), at(pen.looks, ms + 5)]; return Math.hypot(b[0] - a[0], b[1] - a[1]) / 10; };
    for (const [from, to] of [[PAPER, LEFT], [LEFT, MIDDLE], [MIDDLE, HEEL], [HEEL, WRITTEN]]) {
      const speeds = Array.from({ length: 11 }, (_, i) => speed(from + (to - from) * i / 10));
      expect(speeds[5]).toBeGreaterThan(5);
      for (const corner of [speeds[0], speeds[10]]) expect(corner).toBeLessThan(1.6);
      expect(speeds.every((now, i) => !i || (i <= 5) === (now > speeds[i - 1])), speeds.join()).toBe(true);
    }
    for (const { css } of pen.looks.filter(({ ms }) => ms >= REST)) expect(css).toBe("transform: translate(0%, 0%) rotate(0deg)");
  });
});
