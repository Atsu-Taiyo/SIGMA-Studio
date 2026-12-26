import { describe, expect, it } from "vitest";
import { placeBar, placeBeside, type Rect } from "./bar-place";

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

describe("where the island for the letters goes", () => {
  const island = { width: 668, height: 54 }, line = (top: number, left = 80): Rect => ({ left, top, width: 670, height: 24 });
  /** Undo and redo, and what is left of the settings of the text tool, below the bar. */
  const islands = [{ left: 8, top: 58, width: 92, height: 48 }, { left: 330, top: 58, width: 170, height: 48 }];
  const meets = (a: Rect, b: Rect) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

  it("is above what is written, and begins where that begins", () => {
    expect(placeBeside([line(600)], island, seen)).toEqual({ left: 80, top: 534, side: "top" });
    expect(placeBeside([line(600, 160)], island, seen), "inside the screen").toEqual({ left: 158, top: 534, side: "top" });
  });
  it("is below it where the bar or an island leaves no room above", () => {
    expect(placeBeside([line(100)], island, seen)).toEqual({ left: 80, top: 136, side: "bottom" });
    expect(placeBeside([line(170)], island, seen)).toMatchObject({ side: "top" });
    expect(placeBeside([line(170)], island, seen, islands)).toEqual({ left: 80, top: 206, side: "bottom" });
  });
  it("stays while a box grows to the right, and goes with its first line only when that is far away", () => {
    const of = (width: number, height = 24): Rect => ({ left: 160, top: 400, width, height });
    const places = [40, 120, 300, 600].map(width => placeBeside([of(width), of(width)], island, seen));
    expect(new Set(places.map(place => JSON.stringify(place))).size).toBe(1);
    // The sixth line is still near the island above the box. The tenth has it below the box, or above itself over the keyboard.
    expect(placeBeside([of(300, 144), { ...of(300), top: 520 }], island, seen)).toMatchObject({ top: 334, side: "top" });
    expect(placeBeside([of(300, 240), { ...of(300), top: 616 }], island, seen)).toMatchObject({ top: 652, side: "bottom" });
    expect(placeBeside([of(300, 240), { ...of(300), top: 616 }], island, { ...seen, height: 620 })).toMatchObject({ top: 550, side: "top" });
  });
  it("is beside the whole paragraph, so that all of it can be read, and beside the line only in a long one", () => {
    const paragraph = (height: number): Rect => ({ ...line(400), height });
    for (const at of [400, 424, 448]) expect(placeBeside([paragraph(72), line(at)], island, seen)).toEqual({ left: 80, top: 334, side: "top" });
    expect(placeBeside([{ ...line(100), height: 72 }, line(124)], island, seen, islands), "at the top of the page").toEqual({ left: 80, top: 184, side: "bottom" });
    expect(placeBeside([paragraph(480), line(640)], island, seen)).toEqual({ left: 80, top: 574, side: "top" });
  });
  it("hides no text around a box, such as the problem right above it, as long as there is another place near", () => {
    const box = { ...line(400), width: 300 }, above = line(370), below = line(440), keyboard = { ...seen, height: 430 };
    expect(placeBeside([box, box], island, seen, [], undefined, [box, above])).toEqual({ left: 80, top: 436, side: "bottom" });
    expect(placeBeside([box, box], island, seen, [], undefined, [box, below])).toEqual({ left: 80, top: 334, side: "top" });
    expect(placeBeside([box, box], island, seen, [], undefined, [box, { ...above, left: 760, width: 60 }]), "beside it").toEqual({ left: 80, top: 334, side: "top" });
    expect(placeBeside([box, box], island, seen, [], undefined, [box, above, below]), "text on both sides").toEqual({ left: 80, top: 334, side: "top" });
    expect(placeBeside([box, box], island, keyboard, [], undefined, [box, above]), "the keyboard below").toEqual({ left: 80, top: 334, side: "top" });
    // A line in a high box would be read as well: rather the island goes with the line there than over the text above the box.
    expect(placeBeside([{ ...box, height: 240 }, { ...box, top: 616 }], island, seen, [], undefined, [{ ...box, height: 240 }, above])).toEqual({ left: 80, top: 652, side: "bottom" });
  });
  it("keeps its place while that is as good, and never comes closer to the line than a finger sees", () => {
    const now = { left: 80, top: 534 };
    for (const moved of [-7, -3, 0, 3, 7]) expect(placeBeside([line(600 + moved)], island, seen, [], now)).toEqual({ ...now, side: "top" });
    for (const moved of [-24, -8]) expect(placeBeside([line(600 + moved)], island, seen, [], now)).toMatchObject({ top: 534 + moved });
    // As good is not where an island has come to lie meanwhile.
    expect(placeBeside([line(603)], island, seen, [{ left: 80, top: 520, width: 60, height: 15 }], now).top).not.toBe(534);
  });
  it("stays above the lines which follow, up to six, and then comes to the last one", () => {
    let now = placeBeside([line(300)], island, seen);
    const places = Array.from({ length: 14 }, (_, i) => { now = placeBeside([line(300 + 27 * i)], island, seen, [], now); return now; });
    expect(places.map(place => place.side)).toEqual(places.map(() => "top"));
    expect(places.map(place => place.top)).toEqual([234, 234, 234, 234, 234, 234, 396, 396, 396, 396, 396, 396, 558, 558]);
    // A paragraph which is set in a little, too. Another column is somewhere else.
    expect(placeBeside([line(327, 104)], island, seen, [], { left: 80, top: 234 })).toEqual({ left: 80, top: 234, side: "top" });
    expect(placeBeside([line(327, 480)], { width: 300, height: 54 }, seen, [], { left: 80, top: 234 })).toEqual({ left: 480, top: 261, side: "top" });
  });
  it("makes way for the lines which follow where it is below, and goes above as soon as there is room", () => {
    const first = placeBeside([line(160)], island, seen, islands);
    expect(first).toEqual({ left: 80, top: 196, side: "bottom" });
    expect(placeBeside([line(170)], island, seen, islands, first)).toEqual({ left: 80, top: 206, side: "bottom" });
    expect(placeBeside([line(187)], island, seen, islands, first)).toEqual({ left: 80, top: 121, side: "top" });
    // What was below the first line is above the seventh.
    expect(placeBeside([line(322)], island, seen, islands, first)).toEqual({ ...first, side: "top" });
  });
  /** Letters which are selected in a line. */
  const word = (top: number, middle = 300): Rect => ({ left: middle - 20, top, width: 40, height: 24 });
  it("has the letters which are selected below its middle, and goes on beside them, as on the PC", () => {
    const card = { width: 344, height: 148 }, letters = (middle: number, now?: { left: number; top: number }) => placeBeside([line(600)], card, seen, [], now, [], word(600, middle));
    expect(letters(560)).toEqual({ left: 388, top: 440, side: "top" });
    expect(letters(100), "at the left edge").toEqual({ left: 8, top: 440, side: "top" });
    expect(letters(780), "at the right edge").toEqual({ left: 482, top: 440, side: "top" });
    // A letter more or less does not move it.
    expect(letters(567, { left: 388, top: 440 })).toEqual({ left: 388, top: 440, side: "top" });
  });
  it("goes beside the islands on a low screen, where there is no room above and below the line", () => {
    const card = { width: 419, height: 101 }, low: Rect = { left: 0, top: 92, width: 1133, height: 250 }, arrows = { left: 8, top: 100, width: 92, height: 48 }, tools = { left: 480, top: 100, width: 170, height: 48 };
    const at = (middle: number) => placeBeside([line(230)], card, low, [arrows, tools], undefined, [], word(230, middle));
    // The nearer side of the tools of the text, which leave no room for it at their left. From some letters that is far to the side.
    expect(at(300)).toEqual({ left: 658, top: 117, side: "top", crowded: 1 });
    expect(at(400)).toEqual({ left: 658, top: 117, side: "top" });
    expect(at(900)).toEqual({ left: 690.5, top: 117, side: "top" });
    expect(placeBeside([line(230)], card, low, [tools], undefined, [], word(230)), "without the arrows at the left").toEqual({ left: 53, top: 117, side: "top" });
  });
  it("leaves room for the menu of iPadOS beside the letters which are selected", () => {
    const card = { width: 344, height: 148 }, at = (top: number, areas: Rect[] = [], now?: { left: number; top: number }, paper = seen) => {
      const place = placeBeside([...areas, line(top)], card, paper, islands, now, [], word(top));
      return { ...place, above: top - place.top - card.height, below: place.top - top - 24 };
    };
    // It goes below them where it finds something to press right above them, as the card is there, and else above.
    expect(at(600), "close above").toMatchObject({ side: "top", above: 12 });
    expect(at(200), "below, with the menu between").toMatchObject({ side: "bottom", below: 70 });
    // Above the paragraph, the card would be neither close to its second line nor clear of the menu. Above the third it is.
    const paragraph = (top: number): Rect => ({ ...line(top), height: 126 });
    expect(at(642, [paragraph(600)])).toMatchObject({ side: "top", above: 70 });
    expect(at(684, [paragraph(600)])).toMatchObject({ side: "top", above: 96 });
    // The island of the line above does not stay in the way.
    const now = { left: 128, top: 440 };
    expect(at(636, [], now), "still close").toMatchObject({ top: 440, above: 48 });
    expect(at(642, [], now)).toMatchObject({ above: 12 });
    expect(at(650, [], now), "the menu fits between").toMatchObject({ top: 440, above: 62 });
    // Over the keyboard there is no room for both: right above the last line the card is at the side of the menu, or further above.
    const low = { ...seen, width: 1194, height: 346 };
    expect(at(200, [], undefined, low), "just past the menu").toEqual({ left: 551, top: 236, side: "bottom", above: -184, below: 12 });
    expect(at(340, [], undefined, low), "no room for the menu below").toMatchObject({ left: 128, side: "top", above: 70 });
    expect(placeBeside([line(200)], card, seen, islands), "without a selection there is none").toMatchObject({ side: "bottom", top: 236 });
    expect(placeBeside([line(200)], card, seen, islands, undefined, [], word(200), false), "nor on a PC").toMatchObject({ side: "bottom", top: 236 });
  });
  /** The card for the letters which are selected (`TextIsland`): with its three rows, and with two where those have no place. */
  const cards = (width: number) => [{ width: 344, height: 148 }, { width: Math.min(width - 16, 419), height: 101 }];
  const arrowsAndTools = (width: number) => [{ left: 8, top: 100, width: 92, height: 48 }, { left: Math.max(108, width / 2 - 85), top: 100, width: 170, height: 48 }];
  it("has room for its three rows at most lines over the keyboard in landscape too", () => {
    const paper: Rect = { left: 0, top: 92, width: 1194, height: 322 }, tops = Array.from({ length: 280 }, (_, i) => paper.top + 2 + i);
    const without = tops.filter(top => placeBeside([{ left: 150, top, width: 110, height: 40 }], cards(1194)[0], paper, arrowsAndTools(1194), undefined, [], { left: 150, top, width: 110, height: 40 }).crowded);
    // Those in the middle, one after the other.
    expect([without[0], without.at(-1), without.length]).toEqual([221, 245, 25]);
  });
  /** Where iPadOS may show its menu for the letters: above or below them, and only below when the card is right above them and it fits there. */
  const menus = (own: Rect, { left, top, width, height }: Rect, paper: Rect): Rect[] => {
    const middle = left + width / 2, wide = Math.min(484, paper.width - 40), gap = top - own.top - own.height;
    const above = { left: Math.max(20, Math.min(paper.width - 20 - wide, middle - wide / 2)), top: top - 62, width: wide, height: 44 }, below = { ...above, top: top + height + 18 };
    return gap >= 0 && gap < 50 && own.left < middle && middle < own.left + own.width && below.top + below.height <= paper.top + paper.height ? [below] : [above, below];
  };
  it.each([[1144, 834, "with the keyboard put away"], [814, 834, "over the keyboard, upright"], [342, 1194, "over the keyboard, on its side"], [814, 507, "in half of a window"], [342, 375, "in a third of one"]])(
    "never lies on the line, the menu of iPadOS, the keyboard, the bar, an island or the edge of the screen (%i high, %i wide, %s)", (height, width) => {
      const paper: Rect = { left: 0, top: 92, width, height }, others = arrowsAndTools(width);
      for (let top = paper.top - 20; top < paper.top + height; top += 5) for (const tall of width < 400 ? [20, 48] : [20, 48, 90]) for (const letters of [undefined, .1, .5, .9]) {
        const written = { left: 20, top, width: width - 40, height: tall }, chosen = letters ? { left: width * letters - 20, top, width: 40, height: tall } : undefined;
        if (top + tall > paper.top + height - 24 || top < paper.top) continue;
        const [own] = cards(width).map(size => ({ ...placeBeside([written], size, paper, others, undefined, [], chosen), ...size })).sort((a, b) => (a.crowded ?? 0) - (b.crowded ?? 0));
        const what = `the line at ${top}, ${tall} high, letters at ${letters}`;
        // Low as it is, such a window has no room for all of them at some lines.
        if (own.crowded !== 2 || height > 400) expect(chosen && menus(own, chosen, paper).some(menu => meets(own, menu)), `the menu of iPadOS, ${what}`).toBeFalsy();
        expect(meets(own, written), what).toBe(false);
        expect(others.some(other => meets(own, other)), `an island, ${what}`).toBe(false);
        expect(own.left).toBeGreaterThanOrEqual(2); expect(own.left + own.width).toBeLessThanOrEqual(width - 2);
        expect(own.top).toBeGreaterThanOrEqual(paper.top + 2); expect(own.top + own.height).toBeLessThanOrEqual(paper.top + height - 2);
      }
    });
  it("lies on what is selected only when that fills the screen, below the islands", () => {
    expect(placeBeside([{ left: 80, top: 0, width: 670, height: 1300 }], island, seen, islands)).toEqual({ left: 80, top: 114, side: "top", crowded: 3 });
  });
});
