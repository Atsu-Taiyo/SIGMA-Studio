import { describe, expect, it } from "vitest";
import { foldedGroups, inkSight, inTheWay, islandRoom, textSight } from "./island-room";

/** What is left for the settings in a window: beside undo and redo, with the space around them. */
const roomIn = (window: number) => islandRoom(window - 116).room;
/** The windows of an iPad: landscape, portrait (13, 11, 10.9 inch and mini), Split View and Slide Over. */
const WINDOWS = [1366, 1194, 1180, 1024, 834, 820, 744, 694, 507, 375, 320];
const pen = { lead: 5, widths: 5, colors: 10 }, figures = { lead: 7, widths: 5, colors: 10 };

describe("the room of an island", () => {
  it.each(WINDOWS)("never lets an ink reach over the edge of a window %i wide", window => {
    const room = roomIn(window);
    for (const all of [pen, figures, { ...pen, colors: 6 }, { ...pen, colors: 5 }]) {
      const sight = inkSight(room, all);
      expect(sight.width).toBeLessThanOrEqual(room);
      expect(sight.colors).toBeGreaterThan(0);
      expect(sight.lead === all.lead || sight.lead === 1).toBe(true);
      expect(sight.more).toBe(sight.colors < all.colors || sight.widths < all.widths);
    }
    expect(foldedGroups(room, [2, 3, 5]).reduce((sum, folded, i) => sum + (folded ? 1 : [2, 3, 5][i]) * 44, 18)).toBeLessThanOrEqual(room);
    const text = textSight(room, 10);
    expect((3 + (text.arrows ? 2 : 0) + (text.marks ? 3 : 0) + (text.math ? 1 : 0) + text.colors) * 44 + 18).toBeLessThanOrEqual(room);
  });

  it("shows everything in landscape, and in portrait the kinds with four colors at least", () => {
    expect(inkSight(roomIn(1194), pen)).toMatchObject({ lead: 5, widths: 5, colors: 10, more: false });
    expect(inkSight(roomIn(834), pen)).toMatchObject({ lead: 5, widths: 3, colors: 5, more: true });
    expect(inkSight(roomIn(820), pen)).toMatchObject({ lead: 5, widths: 3, colors: 4, more: true });
    expect(inkSight(roomIn(744), pen)).toMatchObject({ lead: 5, widths: 1, colors: 5, more: true });
  });

  it("keeps what is in hand in sight in the narrowest windows", () => {
    expect(inkSight(roomIn(375), pen)).toMatchObject({ lead: 1, widths: 1, colors: 1, more: true });
    expect(inkSight(roomIn(320), pen)).toMatchObject({ lead: 1, widths: 0, colors: 1, more: true });
    expect(foldedGroups(roomIn(375), [2, 3, 5])).toEqual([false, true, true]);
    expect(foldedGroups(roomIn(320), [2, 3, 5])).toEqual([true, true, true]);
  });

  it("gives every kind of the same tool as many kinds and widths", () => {
    for (const window of WINDOWS) {
      // The tape has a button more: every kind leaves its place free.
      for (const tapes of [0, 1]) {
        const most = inkSight(roomIn(window), pen, tapes);
        expect(most.width).toBeLessThanOrEqual(roomIn(window));
        for (const [colors, beside] of [[10, 0], [6, 0], [5, tapes]]) {
          const own = inkSight(most.width, { ...pen, colors }, beside, most);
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
