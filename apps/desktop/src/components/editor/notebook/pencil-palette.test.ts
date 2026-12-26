import { describe, expect, it } from "vitest";
import { pencilAction, type PencilChoice } from "./ink-preferences";
import {
  ARC, DWELL_MS, handDirection, hoverStep, itemPoints, nearestItem, opens, outerPoints, paletteItems, placeArc, squeezeStep,
  type Bounds, type HoverState, type Point, type SqueezePhase, type SqueezeState,
} from "./pencil-palette";
import { barOf, WRITE_KINDS, type Hand, type PencilAction } from "./tool-state";

/** The screens of an iPad: 11 and 13 inch both ways, and the narrow sides of Split View and Slide Over. */
const SCREENS: Record<string, Bounds> = {
  "11 portrait": { left: 0, top: 108, right: 834, bottom: 1194 },
  "11 landscape": { left: 0, top: 108, right: 1194, bottom: 834 },
  "13 portrait": { left: 0, top: 108, right: 1032, bottom: 1376 },
  "13 landscape": { left: 0, top: 108, right: 1376, bottom: 1032 },
  "split third": { left: 0, top: 108, right: 375, bottom: 834 },
  "split half": { left: 0, top: 108, right: 590, bottom: 1032 },
};
const RIGHT = handDirection(Math.PI / 4), LEFT = handDirection(3 * Math.PI / 4);
const inside = (p: Point, b: Bounds) =>
  p.x >= b.left + ARC.margin - 0.01 && p.x <= b.right - ARC.margin + 0.01 && p.y >= b.top + ARC.margin - 0.01 && p.y <= b.bottom - ARC.margin + 0.01;
const angleTo = (from: Point, to: Point) => Math.atan2(to.y - from.y, to.x - from.x);
const apart = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

function place(tip: Point, bounds: Bounds, hand = RIGHT, tool: Hand = "ballpoint") {
  const items = paletteItems(tool);
  const outer = (["color", "width"] as const).map(name => ({ index: items.indexOf(name), count: 3 }));
  const layout = placeArc({ tip, hand, count: items.length, bounds, outer });
  return { items, layout, points: itemPoints(layout), outer: outer.flatMap(o => outerPoints(layout, o.index, o.count)) };
}

describe("what the arc shows", () => {
  it("undo, redo, “write” with the kind in hand, the eraser, the lasso, the width and the color", () => {
    for (const kind of WRITE_KINDS) expect(paletteItems(kind)).toEqual(["undo", "redo", "write", "eraser", "lasso", "width", "color"]);
  });
  it("no color or width for the eraser and the lasso", () => {
    expect(paletteItems("eraser")).toEqual(["undo", "redo", "write", "eraser", "lasso"]);
    expect(paletteItems("lasso")).not.toContain("color");
  });
  it("always has the tool in hand, and never more than eight buttons", () => {
    for (const hand of [...WRITE_KINDS, "shape", "eraser", "lasso", "text", "pointer"] as Hand[]) {
      const items = paletteItems(hand);
      expect(items).toContain(barOf(hand));
      expect(items.length).toBeLessThanOrEqual(8);
      expect(new Set(items).size).toBe(items.length);
    }
    expect(paletteItems("shape")).toEqual(["undo", "redo", "write", "eraser", "lasso", "shape", "width", "color"]);
    expect(paletteItems("pointer")).toEqual(["undo", "redo", "write", "eraser", "lasso", "pointer"]);
  });
});

describe("where the arc opens", () => {
  for (const [name, bounds] of Object.entries(SCREENS)) {
    const w = bounds.right - bounds.left, h = bounds.bottom - bounds.top;
    const tips: Record<string, Point> = {
      middle: { x: bounds.left + w / 2, y: bounds.top + h / 2 },
      "upper left": { x: bounds.left + 10, y: bounds.top + 10 },
      "upper right": { x: bounds.right - 10, y: bounds.top + 10 },
      "lower left": { x: bounds.left + 10, y: bounds.bottom - 10 },
      "lower right": { x: bounds.right - 10, y: bounds.bottom - 10 },
      "right edge": { x: bounds.right - 5, y: bounds.top + h / 2 },
      "left edge": { x: bounds.left + 5, y: bounds.top + h / 2 },
    };
    for (const [where, tip] of Object.entries(tips)) for (const [handName, hand] of [["right", RIGHT], ["left", LEFT]] as const) {
      it(`${name}, ${where}, ${handName} hand: every button and both outer arcs are on the screen`, () => {
        const { points, outer } = place(tip, bounds, hand);
        for (const p of [...points, ...outer]) expect(inside(p, bounds)).toBe(true);
      });
    }
  }

  it("in the middle, it surrounds the tip on the side away from the hand", () => {
    const bounds = SCREENS["11 portrait"], tip = { x: 417, y: 650 };
    for (const hand of [RIGHT, LEFT]) {
      const { layout, points } = place(tip, bounds, hand);
      expect(layout.center).toEqual(tip);
      const handAngle = Math.atan2(hand.y, hand.x);
      for (const p of points) {
        expect(Math.hypot(p.x - tip.x, p.y - tip.y)).toBeCloseTo(ARC.radius);
        // Nothing within 60 degrees of the hand.
        expect(apart(angleTo(tip, p), handAngle)).toBeGreaterThan(Math.PI / 3);
      }
    }
  });

  it("a left hand mirrors the right one", () => {
    const tip = { x: 417, y: 650 }, bounds = SCREENS["11 portrait"];
    const right = place(tip, bounds, RIGHT).points, left = place(tip, bounds, LEFT).points;
    right.forEach((p, i) => {
      expect(left[i].x - tip.x).toBeCloseTo(-(p.x - tip.x));
      expect(left[i].y).toBeCloseTo(p.y);
    });
  });

  it("at an edge it turns, and the tip is never under a button", () => {
    const bounds = SCREENS["11 landscape"];
    for (const [tip, hand] of [[{ x: 40, y: 470 }, RIGHT], [{ x: 1150, y: 470 }, LEFT], [{ x: 600, y: 130 }, RIGHT], [{ x: 600, y: 820 }, LEFT]] as const) {
      const { layout, points } = place(tip, bounds, hand);
      for (const p of points) expect(Math.hypot(p.x - tip.x, p.y - tip.y)).toBeGreaterThanOrEqual(ARC.step);
      const middle = layout.angles[Math.floor(layout.angles.length / 2)];
      if (tip.y > 200 && tip.y < 800) expect(apart(middle, Math.atan2(hand.y, hand.x) + Math.PI)).toBeGreaterThan(Math.PI / 6);
    }
  });

  it("follows the pencil: the arc opens away from where the cap points", () => {
    const tip = { x: 600, y: 600 }, bounds = SCREENS["13 landscape"];
    for (let a = -Math.PI; a < Math.PI; a += Math.PI / 6) {
      const hand = handDirection(a);
      const { points } = place(tip, bounds, hand);
      const middle = points.reduce((s, p) => ({ x: s.x + p.x / points.length, y: s.y + p.y / points.length }), { x: 0, y: 0 });
      expect(apart(angleTo(tip, middle), a)).toBeGreaterThan(Math.PI * 0.75);
    }
  });

  it("buttons never overlap", () => {
    for (const bounds of Object.values(SCREENS)) for (const tip of [{ x: 20, y: 130 }, { x: bounds.right - 20, y: bounds.bottom - 20 }]) {
      const { items, layout, points } = place(tip, bounds);
      // One outer arc is open at a time.
      for (const name of ["color", "width"] as const) {
        const all = [...points, ...outerPoints(layout, items.indexOf(name), 3)];
        for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++)
          expect(Math.hypot(all[i].x - all[j].x, all[i].y - all[j].y)).toBeGreaterThanOrEqual(44);
      }
    }
  });

  it("without the slant of the pencil, the hand is below on the side the person writes with", () => {
    expect(handDirection(undefined).x).toBeGreaterThan(0);
    expect(handDirection(undefined, true).x).toBeLessThan(0);
    expect(handDirection(undefined).y).toBeGreaterThan(0);
  });

  it("a hovering tip finds the button under it, and nothing between them", () => {
    const { points } = place({ x: 417, y: 650 }, SCREENS["11 portrait"]);
    expect(nearestItem(points, { x: points[3].x + 5, y: points[3].y - 4 })).toBe(3);
    expect(nearestItem(points, { x: 417, y: 650 })).toBe(-1);
    expect(nearestItem(points, undefined)).toBe(-1);
  });
});

describe("what an item opens", () => {
  it("is on the screen as a whole, wherever the arc is, and as near to its item as the edge lets it", () => {
    for (const bounds of Object.values(SCREENS)) for (const hand of [RIGHT, LEFT])
      for (const x of [bounds.left + 5, (bounds.left + bounds.right) / 2, bounds.right - 5]) for (const y of [bounds.top + 5, (bounds.top + bounds.bottom) / 2, bounds.bottom - 5]) {
        const { items, layout, points } = place({ x, y }, bounds, hand, "shape");
        items.forEach((item, i) => {
          if (!opens(item)) return;
          for (const count of [2, 5, 6]) {
            const outer = outerPoints(layout, i, count, bounds);
            for (const p of outer) {
              expect(inside(p, bounds)).toBe(true);
              for (const q of points) expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThanOrEqual(44);
            }
            const natural = outerPoints(layout, i, count);
            if (natural.every(p => inside(p, bounds))) expect(outer).toEqual(natural);
          }
        });
      }
  });
  it("nothing for undo, redo and the text", () => {
    expect((["undo", "redo", "write", "eraser", "lasso", "shape", "text", "pointer", "width", "color"] as const).filter(opens)).toEqual(["write", "eraser", "lasso", "shape", "pointer", "width", "color"]);
  });
});

describe("hovering over the arc", () => {
  const { items, layout, points } = place({ x: 600, y: 600 }, SCREENS["13 landscape"]);
  const at = (name: string) => points[items.indexOf(name as never)];
  const entries = (name: string, count = 5) => outerPoints(layout, items.indexOf(name as never), count);
  const mix = (a: Point, b: Point, k: number): Point => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });
  /** Moves the tip along the places, 8 ms and at most `pace` points a step (5: a hand which knows where it goes), with the entries of what is open on the screen. */
  function hover(places: Point[], from: { state?: HoverState; time?: number } = {}, pace = 5) {
    let state = from.state ?? {}, time = from.time ?? 0;
    const seen: HoverState["on"][] = [];
    const step = (tip: Point) => {
      const open = state.on && opens(state.on) ? entries(state.on) : [];
      const near = nearestItem([...points, ...open], tip);
      state = hoverStep(state, { tip, item: items[near], center: layout.center, time });
      if (seen.at(-1) !== state.on) seen.push(state.on);
      time += 8;
    };
    places.forEach((to, i) => {
      const start = places[i - 1] ?? to, steps = Math.max(1, Math.ceil(Math.hypot(to.x - start.x, to.y - start.y) / pace));
      for (let k = 1; k <= steps; k++) step(mix(start, to, k / steps));
    });
    return {
      get state() { return state; }, get time() { return time; }, get seen() { return seen.filter(Boolean); },
      rest: (ms: number) => { const until = time + ms; while (time < until) step(places[places.length - 1]); return state.on; },
    };
  }

  it("a button opens after the tip has rested on it, not before", () => {
    const tip = hover([layout.center, at("write")]);
    expect(tip.seen).toEqual([]);
    // It was under the tip for the last 30 points already.
    expect(tip.rest(DWELL_MS - 80)).toBeUndefined();
    expect(tip.rest(80)).toBe("write");
  });
  it("crossing the arc opens nothing", () => {
    expect(hover([layout.center, mix(layout.center, at("eraser"), 2.4)]).seen).toEqual([]);
  });
  it("sliding on to the next button opens that one at once, one after the other", () => {
    const first = hover([at("write")]);
    first.rest(DWELL_MS + 20);
    const next = hover([at("write"), at("eraser"), at("lasso"), at("width")], first);
    expect(next.seen).toEqual(["write", "eraser", "lasso", "width"]);
    // Back again, to a button which opens nothing.
    expect(hover([at("width"), at("lasso"), at("eraser"), at("write"), at("redo")], next).state.on).toBe("redo");
  });
  it("on the way to what is open nothing else opens, not even to the last entry", () => {
    for (const name of ["write", "eraser", "lasso", "width", "color"]) {
      const first = hover([at(name)]);
      expect(first.rest(DWELL_MS + 20)).toBe(name);
      for (const [i, entry] of entries(name).entries()) {
        // Straight, and in a curve which leaves the button sideways.
        for (const way of [[at(name), entry], [at(name), mix(at(name), entry, .5), entry]]) for (const pace of [5, 1, .3]) {
          const there = hover(way, first, pace);
          expect([name, i, pace, there.state.on]).toEqual([name, i, pace, name]);
          expect(there.rest(600)).toBe(name);
        }
      }
    }
  });
  it("a tip which stops on the way opens the button it has stopped on", () => {
    const first = hover([at("width")]);
    first.rest(DWELL_MS + 20);
    const beside = hover([at("width"), mix(at("lasso"), layout.center, -.1)], first);
    expect(beside.rest(DWELL_MS + 20)).toBe("lasso");
  });
  it("what is open stays when the tip leaves the arc, and while the pencil is on the glass", () => {
    const first = hover([at("eraser")]);
    first.rest(DWELL_MS + 20);
    const away = hover([at("eraser"), layout.center], first);
    expect(away.rest(1000)).toBe("eraser");
    expect(hoverStep(away.state, { center: layout.center, time: away.time }).on).toBe("eraser");
  });
});

describe("squeezing", () => {
  const run = (phases: (SqueezePhase | undefined)[], from: SqueezeState = { open: false }) =>
    phases.reduce<SqueezeState>(squeezeStep, from).open;
  it("opens as the squeeze begins and stays open when it ends", () => {
    expect(run(["began"])).toBe(true);
    expect(run(["began", "changed", "ended"])).toBe(true);
  });
  it("a second squeeze closes it, at its beginning", () => {
    expect(run(["began", "ended", "began"])).toBe(false);
    expect(run(["began", "ended", "began", "ended"])).toBe(false);
  });
  it("a cancelled squeeze takes back only what it opened", () => {
    expect(run(["began", "cancelled"])).toBe(false);
    expect(run(["began", "ended", "began", "cancelled"])).toBe(false);
    expect(run(["cancelled"], { open: true })).toBe(true);
  });
  it("an end without a beginning, and a double tap, toggle it", () => {
    expect(run(["ended"])).toBe(true);
    expect(run(["ended", "ended"])).toBe(false);
    expect(run([undefined])).toBe(true);
    expect(run([undefined, undefined])).toBe(false);
  });
});

describe("what the side of the pencil does", () => {
  const systems: PencilAction[] = ["eraser", "previous", "options", "palette", "nothing"];
  it("the squeeze shows the arc by default, unless the iPad gives it to something else", () => {
    expect(pencilAction("palette", "palette", "squeeze")).toBe("palette");
    expect(pencilAction("palette", "options", "squeeze")).toBe("palette");
    for (const system of ["nothing", "eraser", "previous"] as const) expect(pencilAction("palette", system, "squeeze")).toBe(system);
  });
  it("a double tap shows it when chosen in the app", () => {
    for (const system of systems) expect(pencilAction("palette", system, "tap")).toBe("palette");
  });
  it("following the iPad, and the other choices, are as they were", () => {
    for (const system of systems) {
      expect(pencilAction("system", system, "squeeze")).toBe(system);
      for (const choice of ["eraser", "previous", "options", "nothing"] as PencilChoice[]) expect(pencilAction(choice, system, "tap")).toBe(choice);
    }
  });
});
