// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PointerMode } from "./ink-preferences";
import { pointerOn, STAY_MS, type RedPointer } from "./red-pointer";

const at = (...places: number[]) => places.map(x => ({ x, y: 10 }));
let pointer: RedPointer, paper: HTMLElement, leave: () => void, note = 0;
beforeEach(() => {
  vi.useFakeTimers();
  pointer = pointerOn("note-" + ++note);
  paper = document.createElement("div");
  leave = pointer.attach(paper);
});
afterEach(() => { vi.runAllTimers(); vi.useRealTimers(); });

/** The light at the tip, and where it is. */
const light = (on = paper) => {
  const el = on.querySelector<HTMLElement>(".notebook-light")!;
  return el.hasAttribute("data-lit") ? el.style.transform.replace(/ scale.*/, "") : "out";
};
/** The trails which are seen, each group of them by its lines, and those which fade. */
const trails = (on = paper) => Array.from(on.querySelectorAll(".notebook-trails:not([data-gone])"), group => group.querySelectorAll("g:last-child > path").length);
const fades = () => paper.querySelectorAll(".notebook-trails[data-gone]").length;
const lines = (on = paper) => Array.from(on.querySelectorAll(".notebook-trails:not([data-gone]) > g:last-child > path"), path => path.getAttribute("d"));
function stroke(mode: PointerMode, ...places: number[]) {
  pointer.point(at(places[0]), "drawn", mode);
  pointer.point(at(...places.slice(1)), "drawn", mode);
  pointer.point([], "lifted", mode);
}

describe("the light of the red pointer", () => {
  it("is where the tip is, for as long as it is on the glass or above it, however the trail stays", () => {
    for (const mode of ["dot", "fading", "lasting"] as const) {
      pointer.point(at(20), "drawn", mode);
      expect(light()).toBe("translate(20px, 10px)");
      pointer.point(at(30, 45), "drawn", mode);
      expect(light()).toBe("translate(45px, 10px)");
      pointer.point([], "lifted", mode);
      expect(light()).toBe("out");
    }
    pointer.shine({ x: 5, y: 6 });
    expect(light()).toBe("translate(5px, 6px)");
    pointer.shine();
    expect(light()).toBe("out");
  });

  it("“点” leaves nothing", () => {
    pointer.point(at(20), "drawn", "dot");
    pointer.point(at(30, 40), "drawn", "dot");
    expect(trails()).toEqual([]);
    pointer.point([], "lifted", "dot");
    expect([trails(), pointer.lasts()]).toEqual([[], false]);
  });

  it("“消える軌跡” stays while the hand goes on, and all of it fades a moment after the hand has stopped", () => {
    pointer.point(at(10), "drawn", "fading");
    vi.advanceTimersByTime(STAY_MS * 5);
    expect(trails()).toEqual([1]);
    pointer.point(at(60), "drawn", "fading");
    pointer.point([], "lifted", "fading");
    vi.advanceTimersByTime(STAY_MS - 100);
    // Another line of the same word keeps the ones before it.
    pointer.point(at(100), "drawn", "fading");
    vi.advanceTimersByTime(STAY_MS * 2);
    expect([trails(), fades()]).toEqual([[1, 1], 0]);
    pointer.point([], "lifted", "fading");
    expect(trails()).toEqual([2]);
    vi.advanceTimersByTime(STAY_MS - 1);
    expect([trails(), fades()]).toEqual([[2], 0]);
    vi.advanceTimersByTime(1);
    expect([trails(), fades()]).toEqual([[], 1]);
    vi.advanceTimersByTime(1000);
    expect(paper.querySelectorAll(".notebook-trails")).toHaveLength(0);
    // It was never one to be cleared.
    expect(pointer.lasts()).toBe(false);
  });

  it("“残る軌跡” stays until it is cleared, and says so to the button which clears it", () => {
    const told = vi.fn(() => pointer.lasts()), deaf = pointer.subscribe(told);
    stroke("lasting", 10, 40);
    stroke("lasting", 60, 90);
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect([trails(), pointer.lasts()]).toEqual([[2], true]);
    // One which fades goes alone.
    stroke("fading", 20, 30);
    vi.advanceTimersByTime(STAY_MS + 1000);
    expect(trails()).toEqual([2]);
    told.mockClear();
    pointer.clear();
    expect([trails(), fades(), pointer.lasts()]).toEqual([[], 1, false]);
    expect(told.mock.results.at(-1)?.value).toBe(false);
    deaf();
    vi.advanceTimersByTime(1000);
    expect(paper.querySelectorAll(".notebook-trails")).toHaveLength(0);
  });

  it("a tap leaves a point of light", () => {
    pointer.point(at(10), "drawn", "lasting");
    pointer.point([], "lifted", "lasting");
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).not.toMatch(/NaN|undefined/);
    // The line is as long as nothing: without a length it would not be drawn.
    expect(lines()[0]).toMatch(/^M ?10[ ,]10.*10\.01/);
  });

  it("a second finger, which zooms the page, takes only the trail away which had just begun", () => {
    stroke("lasting", 10, 40);
    pointer.point(at(50), "drawn", "lasting");
    pointer.point(at(60), "drawn", "lasting");
    pointer.point([], "off", "lasting");
    expect([trails(), light()]).toEqual([[1], "out"]);
    // What comes of that finger afterwards is no trail.
    pointer.point([], "lifted", "lasting");
    expect(trails()).toEqual([1]);
    // The ones before it still go when it is their time.
    pointer.clear();
    stroke("fading", 10, 40);
    pointer.point(at(50), "drawn", "fading");
    pointer.point([], "off", "fading");
    expect(trails()).toEqual([1]);
    vi.advanceTimersByTime(STAY_MS);
    expect(trails()).toEqual([]);
  });

  it("draws a long trail in pieces: only the last one changes while the hand goes on, and each begins where the one before it ends", () => {
    pointer.point(at(0), "drawn", "lasting");
    for (let x = 1; x < 120; x++) pointer.point(at(x), "drawn", "lasting");
    const before = lines();
    expect(before.length).toBeGreaterThan(2);
    pointer.point(at(120), "drawn", "lasting");
    const after = lines();
    expect(after.slice(0, before.length - 1)).toEqual(before.slice(0, -1));
    expect(after.at(-1)).not.toBe(before.at(-1));
    const end = (d: string) => d.match(/-?[\d.]+/g)!.slice(-2), begin = (d: string) => d.match(/-?[\d.]+/g)!.slice(0, 2);
    for (let i = 1; i < after.length; i++) expect(begin(after[i]!)).toEqual(end(after[i - 1]!));
  });

  it("goes on with the paper of the same note when that is made anew, also in the middle of a trail", () => {
    stroke("lasting", 10, 40);
    pointer.point(at(50, 60), "drawn", "lasting");
    leave();
    const next = document.createElement("div"), away = pointer.attach(next);
    expect(trails(next)).toEqual([1, 1]);
    pointer.point(at(70), "drawn", "lasting");
    pointer.point([], "lifted", "lasting");
    expect([trails(next), trails()]).toEqual([[2], []]);
    vi.advanceTimersByTime(60_000);
    expect(trails(next)).toEqual([2]);
    away();
  });

  it("is gone when the note is closed or its tools are, and no trail comes back with the note", () => {
    stroke("lasting", 10, 40);
    pointer.point(at(50, 60), "drawn", "lasting");
    leave();
    vi.advanceTimersByTime(1000);
    expect(pointer.lasts()).toBe(false);
    const again = document.createElement("div");
    pointer.attach(again);
    // The hand is lifted after all, where nobody sees it.
    pointer.point([], "lifted", "lasting");
    expect([trails(again), pointer.lasts(), light(again)]).toEqual([[], false, "out"]);
  });

  it("each note has a light of its own", () => {
    stroke("lasting", 10, 40);
    const other = pointerOn("other"), beside = document.createElement("div");
    other.attach(beside);
    expect([other.lasts(), trails(beside), pointerOn("note-" + note) === pointer]).toEqual([false, [], true]);
  });
});
