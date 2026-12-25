import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { passed, thrown, type Passed } from "./views";

/** What a finger leaves behind which goes `by` in each step of 8 ms, and lifts at the end of the last one. */
function trail(by: { x: number; y: number }, steps = 10): Passed[] {
  let all: Passed[] = passed([], { x: 100, y: 400, time: performance.now() });
  for (let i = 1; i <= steps; i++) {
    vi.advanceTimersByTime(8);
    all = passed(all, { x: 100 + by.x * i, y: 400 + by.y * i, time: performance.now() });
  }
  return all;
}
/** How far it goes on, seen every 16 ms. */
function glides(goesOn: NonNullable<ReturnType<typeof thrown>>) {
  const way = { x: 0, y: 0 }, steps: number[] = [];
  for (let rests = false; !rests && steps.length < 2000;) {
    vi.advanceTimersByTime(16);
    const step = goesOn();
    way.x += step.x; way.y += step.y; rests = step.rests;
    steps.push(Math.hypot(step.x, step.y));
  }
  return { way, steps, time: steps.length * 16 };
}

describe("what fingers throw", () => {
  let calm = false;
  beforeEach(() => { calm = false; vi.useFakeTimers({ toFake: ["performance"] }); vi.stubGlobal("window", { matchMedia: () => ({ matches: calm }) }); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("goes on in the direction and as fast as the fingers went, and slows down like the scroll views of iPadOS", () => {
    const { way, steps, time } = glides(thrown(trail({ x: 0, y: -8 }), performance.now())!);
    // One point each millisecond, of which .998 is left after the next: about 500 in all, in two seconds.
    expect(way.x).toBeCloseTo(0);
    expect(way.y).toBeGreaterThan(-500);
    expect(way.y).toBeLessThan(-480);
    expect(time).toBeGreaterThan(1800);
    expect(time).toBeLessThan(2100);
    expect(steps[0]).toBeCloseTo(16, 0);
    expect(steps.every((step, i) => !i || step < steps[i - 1])).toBe(true);
    const aside = glides(thrown(trail({ x: 16, y: 8 }), performance.now())!).way;
    expect(aside.x / aside.y).toBeCloseTo(2, 1);
    expect(aside.x).toBeGreaterThan(900);
  });

  it("goes as far however often the screen is drawn", () => {
    const seldom = thrown(trail({ x: 0, y: -8 }), performance.now())!;
    let way = 0;
    for (let rests = false; !rests;) { vi.advanceTimersByTime(120); const step = seldom(); way += step.y; rests = step.rests; }
    expect(way).toBeGreaterThan(-500);
    expect(way).toBeLessThan(-480);
  });

  it("follows how fast the fingers were at the end, not before", () => {
    let all = trail({ x: 0, y: -20 });
    for (let i = 1; i <= 12; i++) { vi.advanceTimersByTime(8); all = passed(all, { x: 100, y: 200 - i * 2, time: performance.now() }); }
    // The last 80 ms went a quarter of a point each millisecond.
    expect(glides(thrown(all, performance.now())!).way.y).toBeGreaterThan(-140);
  });

  it("goes as far when the page hears late that they have left", () => {
    const all = trail({ x: 0, y: -8 }), leftAt = performance.now();
    vi.advanceTimersByTime(130);
    const { way } = glides(thrown(all, leftAt)!);
    expect(way.y).toBeGreaterThan(-500);
    expect(way.y).toBeLessThan(-480);
  });

  it("is nothing when they rested before they left, went slowly, only tapped, or when motion is not wanted", () => {
    const rested = trail({ x: 0, y: -8 }), last = performance.now();
    expect(thrown(rested, last + 60)).toBeDefined();
    expect(thrown(rested, last + 61)).toBeUndefined();
    vi.advanceTimersByTime(70);
    expect(thrown(rested, performance.now())).toBeUndefined();
    expect(thrown(trail({ x: 0, y: -1 }), performance.now())).toBeUndefined();
    expect(thrown(trail({ x: 0, y: -8 }, 0), performance.now())).toBeUndefined();
    expect(thrown([], performance.now())).toBeUndefined();
    calm = true;
    expect(thrown(trail({ x: 0, y: -8 }), performance.now())).toBeUndefined();
  });
});
