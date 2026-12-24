import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdsHandle, isShiftFinger, PULLED_MS, PULLED_PX, SecondFinger } from "./second-finger";

describe("another finger beside the one which pulls a handle", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["performance"] }); });
  afterEach(() => { holdsHandle(undefined); vi.useRealTimers(); });
  const held = (from = { x: 100, y: 100 }) => { const finger = new SecondFinger(from); holdsHandle(finger); return finger; };

  it("zooms the page until the first one has pulled for a moment, and is the Shift key from then on", () => {
    const finger = held();
    expect(isShiftFinger()).toBe(false);
    // Two fingers which come down one shortly after the other move a little and are soon there.
    vi.advanceTimersByTime(PULLED_MS + 200); finger.pulls({ x: 100 + PULLED_PX, y: 100 });
    expect(isShiftFinger()).toBe(false);
    finger.pulls({ x: 100, y: 101 + PULLED_PX });
    expect(isShiftFinger()).toBe(true);
    // It has pulled, also when it comes back to where it was.
    finger.pulls({ x: 100, y: 100 });
    expect(isShiftFinger()).toBe(true);
    const fast = held(); fast.pulls({ x: 300, y: 100 });
    expect(isShiftFinger()).toBe(false);
    vi.advanceTimersByTime(PULLED_MS);
    expect(isShiftFinger()).toBe(true);
  });
  it("is nothing where no handle is held, or none whose pull a key changes", () => {
    expect(isShiftFinger()).toBe(false);
    const finger = held(); finger.pulls({ x: 300, y: 100 }); vi.advanceTimersByTime(PULLED_MS);
    expect(isShiftFinger()).toBe(true);
    holdsHandle(undefined);
    expect(isShiftFinger()).toBe(false);
  });
  it("holds as long as it stays, and what it made is kept when both leave one after the other", () => {
    const finger = held(); finger.pulls({ x: 150, y: 100 });
    expect(finger.shift).toBe(false);
    finger.comes(); finger.pulls({ x: 200, y: 100 });
    expect(finger.shift).toBe(true);
    // The other one leaves first. The hand trembles while it does.
    finger.goes(); finger.pulls({ x: 203, y: 102 });
    expect(finger.shift).toBe(true);
    finger.pulls({ x: 210, y: 100 });
    expect(finger.shift).toBe(false);
    finger.comes(); finger.goes(); finger.comes(); finger.pulls({ x: 260, y: 100 });
    expect(finger.shift).toBe(true);
  });
});
