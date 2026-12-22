import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InkStroke } from "@/features/drawing";
import { PendingInk, SETTLE_MS, type PendingStroke } from "./pending-ink";

const stroke = (id: string) => ({ id }) as InkStroke;
const ids = (batches: PendingStroke[][]) => batches.map(b => b.map(p => p.stroke.id));

describe("PendingInk", () => {
  let batches: PendingStroke[][];
  let pending: PendingInk;
  beforeEach(() => {
    vi.useFakeTimers();
    batches = [];
    pending = new PendingInk(strokes => batches.push(strokes));
  });
  afterEach(() => vi.useRealTimers());

  it("takes the strokes in together, in the order they were written, once the hand rests", () => {
    for (const id of ["a", "b", "c"]) { pending.add(stroke(id)); vi.advanceTimersByTime(60); }
    expect(batches).toEqual([]);
    vi.advanceTimersByTime(SETTLE_MS);
    expect(ids(batches)).toEqual([["a", "b", "c"]]);
    expect(pending.size).toBe(0);
  });

  it("waits while the pencil is on the glass, however long it stays", () => {
    pending.add(stroke("a"));
    pending.writing(true);
    vi.advanceTimersByTime(SETTLE_MS * 10);
    expect(batches).toEqual([]);
    pending.writing(false);
    vi.advanceTimersByTime(SETTLE_MS);
    expect(ids(batches)).toEqual([["a"]]);
  });

  it("gives everything at once when asked, and nothing twice", () => {
    pending.add(stroke("a"));
    pending.add(stroke("b"));
    pending.flush();
    pending.flush();
    vi.advanceTimersByTime(SETTLE_MS * 2);
    expect(ids(batches)).toEqual([["a", "b"]]);
  });

  it("takes in a long run of writing without a rest before it grows without end", () => {
    for (let i = 0; i < 400; i++) pending.add(stroke(String(i)));
    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(400);
  });

  it("shows the strokes not yet taken in", () => {
    pending.add(stroke("a"));
    expect(pending.strokes.map(s => s.id)).toEqual(["a"]);
  });
});
