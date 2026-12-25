import { describe, expect, it } from "vitest";

import { FINGER_SLACK_PX, FingerPull } from "./finger-pull";

const from = { x: 100, y: 200 };
const finger = () => new FingerPull(from, 1000);
/** Where it pulls to when it has gone `gone` to the right, `ms` after it has landed. */
const right = (pull: FingerPull, gone: number, ms?: number) => {
  const to = pull.to({ x: from.x + gone, y: from.y }, ms === undefined ? undefined : 1000 + ms);
  return to && to.x - from.x;
};

describe("FingerPull", () => {
  it("pulls nothing with the first of two fingers which come to zoom the paper", () => {
    // Nearly every second finger is there within 0.1 s. The first goes up to 16 px by then.
    const pull = finger();
    for (const [gone, ms] of [[2, 8], [6, 30], [11, 60], [16, 100]]) expect(right(pull, gone, ms), `${gone} px`).toBeUndefined();
  });

  it("takes a finger which rolls for a tap, however long it stays, and also when it leaves", () => {
    const pull = finger();
    expect(right(pull, FINGER_SLACK_PX, 5000)).toBeUndefined();
    expect(right(pull, 3)).toBeUndefined();
  });

  it("sets off from where it lies and catches up with the finger without a jump", () => {
    const pull = finger();
    let last = 0;
    for (let gone = 10; gone <= 40; gone += .5) {
      const now = right(pull, gone, 300) ?? 0;
      expect(now).toBeGreaterThanOrEqual(last);
      expect(now - last, `${gone} px`).toBeLessThanOrEqual(1);
      expect(now).toBeLessThanOrEqual(gone);
      last = now;
    }
    expect(last).toBe(40);
    expect(right(finger(), 2 * FINGER_SLACK_PX, 300)).toBe(20);
  });

  it("is through at once for a finger which means to pull", () => {
    // No time is waited for: a fast one is exactly there after 0.05 s.
    expect(right(finger(), 60, 50)).toBe(60);
    // A short, quick one moves nothing on its way, but it has pulled when it leaves.
    const quick = finger();
    expect(right(quick, 15, 60)).toBeUndefined();
    expect(right(quick, 15)).toBeCloseTo(10);
  });

  it("stays under the finger once it was there, also on the way back", () => {
    const pull = finger();
    right(pull, 60, 300);
    for (const gone of [30, 5, 0, -8]) expect(right(pull, gone, 400), `${gone} px`).toBe(gone);
  });

  it("never pulls the other way when the finger turns back before that", () => {
    const pull = finger();
    expect(right(pull, 15, 300)).toBeCloseTo(10);
    expect(right(pull, 6, 320)).toBeCloseTo(4);
    expect(right(pull, 0, 340)).toBe(0);
  });

  it("goes in every direction the same", () => {
    const to = finger().to({ x: from.x - 30, y: from.y + 40 }, 1300);
    expect(to).toEqual({ x: 70, y: 240 });
  });
});
