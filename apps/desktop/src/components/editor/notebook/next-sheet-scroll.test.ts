import { describe, expect, it } from "vitest";
import { pagesAtRest, READY_PX } from "./next-sheet-scroll";

/** Where the paper ends in a view of 600, with a page every 1000. One page alone ends before the view does when it is `short`. */
const end = (pages: number) => pages * 1000 - 600;
const short = (pages: number) => pages * 1000 - 1300;

describe("how many pages there are once the paper rests", () => {
  it("adds one when a hand pulled the end far enough, and none before that", () => {
    const at = (over: number, pulled = true) => pagesAtRest({ own: 3, all: 3, top: end(3) + over, end, pulled });
    expect([0, READY_PX - 1, READY_PX, 900].map(over => at(over))).toEqual([3, 3, 4, 4]);
    // The paper was moved there by something else, or pinched.
    expect(at(900, false)).toBe(3);
  });

  it("adds one after the blank ones", () => {
    const at = (over: number) => pagesAtRest({ own: 3, all: 5, top: end(5) + over, end, pulled: true });
    expect([0, READY_PX - 1, READY_PX].map(at)).toEqual([5, 5, 6]);
  });

  it("keeps a blank one as long as enough of it is in sight", () => {
    const at = (top: number, all = 4) => pagesAtRest({ own: 3, all, top, end, pulled: false });
    expect(at(end(4))).toBe(4);
    expect(at(end(3) + READY_PX)).toBe(4);
    expect(at(end(3) + READY_PX - 1)).toBe(3);
    // Of several, those below go at once.
    expect(at(end(4), 6)).toBe(4);
    expect(at(0, 6)).toBe(3);
  });

  it("never takes away a page of the note", () => {
    expect(pagesAtRest({ own: 3, all: 3, top: 0, end, pulled: true })).toBe(3);
  });

  it("works where all pages are in sight at once", () => {
    const at = (top: number, all: number, pulled = true) => pagesAtRest({ own: 1, all, top, end: short, pulled });
    expect([0, READY_PX - 1, READY_PX].map(top => at(top, 1))).toEqual([1, 1, 2]);
    // 300 of the blank one can be seen without scrolling.
    expect(at(0, 2, false)).toBe(2);
  });
});
