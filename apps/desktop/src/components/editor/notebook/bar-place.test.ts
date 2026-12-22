import { describe, expect, it } from "vitest";
import { placeBar, type Rect } from "./bar-place";

const seen: Rect = { left: 0, top: 50, width: 834, height: 1144 }, size = { width: 360, height: 60 };
const covers = (place: { left: number; top: number }, area: Rect) => place.left < area.left + area.width && area.left < place.left + size.width
  && place.top < area.top + area.height && area.top < place.top + size.height;

describe("where the actions for a selection go", () => {
  it.each<[string, Rect, { left: number; top: number }]>([
    ["above it", { left: 300, top: 400, width: 200, height: 100 }, { left: 220, top: 328 }],
    ["below it at the top of the page", { left: 300, top: 90, width: 200, height: 100 }, { left: 220, top: 202 }],
    ["inside the screen at the left edge", { left: 10, top: 400, width: 60, height: 100 }, { left: 8, top: 328 }],
    ["beside it when it is as high as the page", { left: 20, top: 60, width: 200, height: 1120 }, { left: 232, top: 590 }],
  ])("%s", (_, area, place) => {
    expect(placeBar(area, size, seen)).toEqual(place);
    expect(covers(place, area)).toBe(false);
  });
  it("keeps clear of what floats over the page", () => {
    const area = { left: 300, top: 180, width: 200, height: 100 }, palette = { left: 250, top: 60, width: 330, height: 50 };
    expect(placeBar(area, size, seen, [palette])).toEqual({ left: 220, top: 292 });
  });
  it("covers the end of a selection only when that fills the screen", () => {
    expect(placeBar({ left: 0, top: 50, width: 834, height: 1144 }, size, seen)).toEqual({ left: 237, top: 58 });
  });
});
