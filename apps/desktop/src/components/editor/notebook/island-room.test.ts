import { describe, expect, it } from "vitest";
import { foldedGroups, inkSight, inTheWay, islandRoom, menuTextSight, textSight } from "./island-room";

/** What is left for the settings in a window: beside undo and redo, with the space around them. */
const roomIn = (window: number) => islandRoom(window - 116).room;
/** The windows of an iPad: landscape, portrait (13, 11, 10.9 inch and mini), Split View and Slide Over. */
const WINDOWS = [1366, 1194, 1180, 1024, 834, 820, 744, 694, 507, 375, 320];
/** With this many colors someone added. */
const pen = (added = 0) => ({ lead: 5, widths: 3, basic: 4, colors: 4 + added }), figures = (added = 0) => ({ ...pen(added), lead: 7 });
const tape = (added = 0) => ({ lead: 5, widths: 3, basic: 3, colors: 3 + added });

describe("the room of an island", () => {
  it.each(WINDOWS)("never lets an ink reach over the edge of a window %i wide", window => {
    const room = roomIn(window);
    for (const added of [0, 1, 2, 5, 12]) for (const all of [pen(added), figures(added), tape(added)]) for (const beside of [0, 1]) {
      const sight = inkSight(room, all, beside);
      expect(sight.width).toBeLessThanOrEqual(room);
      expect(sight.lead === all.lead || sight.lead === 1).toBe(true);
      // Only in the narrowest one a tape with its button for all tapes has no color beside "＋".
      if (window > 320 || !beside) expect(sight.colors).toBeGreaterThan(0);
    }
    expect(foldedGroups(room, [2, 3, 5]).reduce((sum, folded, i) => sum + (folded ? 1 : [2, 3, 5][i]) * 44, 18)).toBeLessThanOrEqual(room);
    const text = textSight(room, 10);
    expect((3 + (text.arrows ? 2 : 0) + (text.marks ? 3 : 0) + (text.math ? 1 : 0) + text.colors) * 44 + 18).toBeLessThanOrEqual(room);
  });

  it("shows all kinds, three widths and the basic colors in landscape and in portrait", () => {
    for (const window of [1366, 1194, 1180, 1024, 834, 820]) expect(inkSight(roomIn(window), pen()), String(window)).toMatchObject({ lead: 5, widths: 3, colors: 4 });
    expect(inkSight(roomIn(1194), pen(9))).toMatchObject({ lead: 5, widths: 3, colors: 13 });
    expect(inkSight(roomIn(744), pen())).toMatchObject({ lead: 5, widths: 1, colors: 4 });
  });

  it("gives added colors the place of the widths before that of the kinds", () => {
    expect(inkSight(roomIn(834), pen(1))).toMatchObject({ lead: 5, widths: 3, colors: 5 });
    expect(inkSight(roomIn(820), pen(1))).toMatchObject({ lead: 5, widths: 1, colors: 5 });
    expect(inkSight(roomIn(820), pen(8))).toMatchObject({ lead: 5, widths: 1, colors: 6 });
  });

  it("keeps what is in hand in sight in the narrowest windows", () => {
    expect(inkSight(roomIn(507), pen(3))).toMatchObject({ lead: 1, widths: 1, colors: 3 });
    expect(inkSight(roomIn(375), pen())).toMatchObject({ lead: 1, widths: 1, colors: 1 });
    expect(inkSight(roomIn(320), pen())).toMatchObject({ lead: 1, widths: 0, colors: 1 });
    expect(foldedGroups(roomIn(375), [2, 3, 5])).toEqual([false, true, true]);
    expect(foldedGroups(roomIn(320), [2, 3, 5])).toEqual([true, true, true]);
  });

  it("has the three sizes of the eraser beside the button of its settings, and folds them in the narrowest window only", () => {
    for (const window of WINDOWS) {
      const [sizes] = foldedGroups(roomIn(window), [3, 1]);
      expect(sizes, String(window)).toBe(window === 320);
      expect((sizes ? 2 : 4) * 44 + 9).toBeLessThanOrEqual(roomIn(window));
    }
  });

  it("gives every kind of the same tool as many kinds and widths", () => {
    for (const window of WINDOWS) for (const added of [0, 2, 6]) {
      // The tape has a button more: every kind leaves its place free.
      for (const tapes of [0, 1]) {
        const most = inkSight(roomIn(window), pen(added), tapes);
        for (const [all, beside] of [[pen(added), 0], [tape(), tapes], [tape(added), tapes]] as const) {
          const own = inkSight(most.width, all, beside, most);
          expect([own.lead, own.widths]).toEqual([most.lead, most.widths]);
          expect(own.width).toBeLessThanOrEqual(most.width);
        }
      }
    }
  });

  it("takes from the text what is in its panel as well, one after the other", () => {
    expect(textSight(roomIn(1194), 10)).toEqual({ arrows: true, colors: 10, marks: true, math: true });
    expect(textSight(roomIn(834), 10)).toEqual({ arrows: true, colors: 5, marks: true, math: true });
    expect(textSight(roomIn(744), 10)).toEqual({ arrows: true, colors: 6, marks: false, math: true });
    expect(textSight(roomIn(375), 10)).toEqual({ arrows: false, colors: 0, marks: false, math: true });
    expect(textSight(roomIn(320), 10)).toEqual({ arrows: false, colors: 0, marks: false, math: false });
  });

  it("shows as many colors of a text as the bar of the PC has room for, and never less than the one in hand", () => {
    for (const room of [900, 700, 500, 320, 282]) {
      const width = (5 + menuTextSight(room)) * 44 + 18;
      expect(width).toBeLessThanOrEqual(room);
      expect(width + 44).toBeGreaterThan(room);
    }
    expect(menuTextSight(100)).toBe(1);
  });

  it("has a grip only where there is room for it", () => {
    expect(islandRoom(1078).grip).toBe(true);
    expect(islandRoom(259).grip).toBe(false);
  });
});

describe("an island in the way of the pencil", () => {
  const above = { left: 200, top: 100, right: 900, bottom: 148 };
  it("is one close to the tip", () => {
    expect(inTheWay(above, { x: 500, y: 190 }, false)).toBe(true);
    expect(inTheWay(above, { x: 500, y: 240 }, false)).toBe(false);
    expect(inTheWay(above, { x: 980, y: 120 }, false)).toBe(false);
  });
  it("is one under the hand, on the side it writes with", () => {
    const beside = { left: 600, top: 500, right: 700, bottom: 548 };
    expect(inTheWay(beside, { x: 500, y: 400 }, false)).toBe(true);
    expect(inTheWay(beside, { x: 500, y: 400 }, true)).toBe(false);
    expect(inTheWay(beside, { x: 800, y: 400 }, true)).toBe(true);
    expect(inTheWay(beside, { x: 500, y: 700 }, false)).toBe(false);
  });
});
