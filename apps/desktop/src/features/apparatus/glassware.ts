import type { Drawing, Pattern, Point } from "./drawing";

function graduations(d: Drawing, w: number, h: number, count: number, capacity = 0, downward = false) {
  for (let i = 0; i <= count; i++) {
    const y = h * (.04 + .92 * i / count);
    const major = i % 5 === 0;
    d.line([[w, y], [w - Math.min(major ? 10 : 5, w * .45), y]], { size: "xs" });
    if (capacity && major) d.label(w + 12, y, String(capacity * (downward ? i : count - i) / count), 10, String(capacity * (downward ? i : count - i) / count));
  }
}

export function tank(d: Drawing, w: number, h: number, level: number, pattern: Pattern, spout = false) {
  const top = h * (1 - level);
  d.liquid([[0, top], [0, h], [w, h], [w, top]], pattern);
  if (spout) d.line([[-6, 0], [0, 5], [0, h - 4], [1, h - 1], [4, h], [w - 4, h], [w - 1, h - 1], [w, h - 4], [w, 0]]);
  else d.line([[0, 0], [0, h], [w, h], [w, 0]]);
}

// The fill can be resized freely. Two ordinary white side pieces follow the
// glass outline and hide the parts of the horizontal fill outside tapered walls.
function tapered(d: Drawing, outline: Point[], width: number, height: number, level: number) {
  d.liquid([[0, level], [0, height], [width, height], [width, level]]);
  const middle = Math.floor(outline.length / 2);
  const left = outline.slice(0, Math.ceil(outline.length / 2));
  const right = outline.slice(middle);
  const mask = { closed: true, fill: "solid", fillColor: "#ffffff", strokeOpacity: 0, hitTestMode: "stroke" } as const;
  d.line([[-1, 0], ...left, [-1, height + 1]], mask);
  d.line([[width + 1, height + 1], ...right, [width + 1, 0]], mask);
  d.line(outline);
}

export function flask(d: Drawing, h = 128, level = .30) {
  const base: Point[] = [[1, h - 7], [1, h - 3], [2, h - 1], [6, h], [106, h], [110, h - 1], [111, h - 3], [111, h - 7]];
  const y = h * (1 - level);
  tapered(d, [[40, 0], [40, h * .32], ...base, [72, h * .32], [72, 0]], 112, h, y);
  d.line([[38, 0], [74, 0]]);
}

// Reuse one sampled semicircle for the neck, bowl and U-tube walls.
export function bowl(cx: number, cy: number, rx: number, ry: number, start = 0, steps = 24): Point[] {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const a = start + (Math.PI - 2 * start) * i / steps;
    return [cx - rx * Math.cos(a), cy + ry * Math.sin(a)];
  });
}

export function round(d: Drawing, side: boolean, chips: number, immersed = false) {
  const shoulder = Math.acos(14 / 59);
  const arc = bowl(59, 108, 59, 55, -shoulder, 48);
  const wall: Point[] = [[45, 0], ...arc, [73, 0]];
  if (immersed) {
    // A rectangular mask would erase the water bath beyond the glass.
    d.line(wall, { closed: true, fill: "solid", fillColor: "#ffffff", strokeOpacity: 0 });
    d.liquid(bowl(59, 108, 59, 55, 0, 48));
    d.line(wall);
  } else tapered(d, wall, 118, 163, 108);
  d.line([[43, 0], [75, 0]]);
  if (side) d.tube([[73, 30], [118, 46]]);
  for (let i = 0; i < chips; i++) d.rect(57 + (i - (chips - 1) / 2) * 11, 148, 4, 3);
}

export function burette(d: Drawing, h = 252) {
  const stop = .78 * h;
  tapered(d, [[0, 0], [0, stop], [8.5, .89 * h], [17, stop], [17, 0]], 17, .89 * h, .18 * stop);
  graduations(d, 17, stop - 11, 50, 50, true);
  d.rect(-2, stop - 2, 21, 6);
  d.line([[19, stop + 1], [26, stop + 1]]);
  d.line([[26, stop - 5], [26, stop + 7]]);
  d.line([[8.5, stop - 2], [8.5, stop + 4]]);
  const y = .92 * h;
  d.line([[8.5, y], [5, y + 6], [6, y + 9], [11, y + 9], [12, y + 6]], { closed: true });
}

export function jar(d: Drawing, inverted = false) {
  const w = inverted ? 100 : 80, h = inverted ? 193 : 130;
  const left: Point[] = [[.21 * w, 0], [.21 * w, 24], ...bowl(.21 * w, 40, .21 * w, -16).slice(0, 12).reverse(), [0, h]];
  const walls: Point[] = [...left, ...left.toReversed().map(([x,y]): Point => [w - x, y])];
  if (inverted) {
    d.liquid([[0, 112], [0, 153], [2, 161], [7, 166], [21, 169], [21, h],
      [79, h], [79, 169], [93, 166], [98, 161], [w, 153], [w, 112]], "dots");
    d.line(walls.map(([x,y]) => [x, h - y]));
  } else {
    d.liquid([[0, 91], [0, h], [w, h], [w, 91]], "dots");
    d.line(walls);
  }
}

export const glassware = {
  beaker(d: Drawing) {
    tank(d, 100, 108, .45, "diagonalHatch", true);
    graduations(d, 100, 108, 5);
  },
  erlenmeyer: (d: Drawing) => flask(d),
  testTube(d: Drawing) {
    const bottom = bowl(14, 116, 14, 14);
    tapered(d, [[0, 0], ...bottom, [28, 0]], 28, 130, 83);
    d.line([[-2, 0], [30, 0]]);
  },
  cylinder(d: Drawing) {
    const meniscus: Point[] = [[0, 82], [5, 85], [12, 86], [23, 86], [30, 85], [35, 82]];
    d.liquid([...meniscus, [35, 154], [0, 154]], "diagonalHatch", meniscus);
    d.line([[0, 0], [0, 150], [-7, 154], [42, 154], [35, 150], [35, 0]]);
    graduations(d, 35, 154, 20, 100);
  },
  burette: (d: Drawing) => burette(d),
  pipette(d: Drawing) {
    // Walk down the left wall and back up the reflected right wall.
    const left = [...bowl(12, 87, 12, -15).slice(0, 11).reverse(), ...bowl(12, 112, 12, 16).slice(0, 11)];
    const outline: Point[] = [...left, [12, 200], ...left.toReversed().map(([x,y]): Point => [24-x,y])];
    tapered(d, [[9, 0], ...outline, [15, 0]], 24, 200, 46);
    d.line([[6, 46], [18, 46]]);
    d.label(38, 46, "10 mL", 11, "10\\,\\mathrm{mL}");
  },
  volumetricFlask(d: Drawing) {
    const side = Array.from({ length: 33 }, (_, i): Point => {
      const t = i / 32;
      return [36 - 34 * (1 - Math.cos(Math.PI * t)) / 2, 72 + 56 * t];
    });
    const left: Point[] = [...side, ...bowl(20, 128, 18, 23).slice(1, 13)];
    const body: Point[] = [...left, ...left.toReversed().map(([x,y]): Point => [90-x,y])];
    tapered(d, [[36, 8], ...body, [54, 8]], 90, 151, 35);
    d.rect(36, 0, 18, 8, "#000000");
    d.line([[33, 35], [57, 35]]);
    d.label(83, 35, "100 mL", 11, "100\\,\\mathrm{mL}");
  },
  cell: (d: Drawing) => tank(d, 230, 136, .73, "diagonalHatch"),
  roundFlask: (d: Drawing) => round(d, false, 3),
  sideFlask: (d: Drawing) => round(d, true, 3),
  washBottle(d: Drawing) {
    jar(d);
    d.rect(15, 3, 50, 8, "#000000");
    d.tube([[0, 0], [28, 0], [28, 111]]);
    d.tube([[52, 36], [52, 0], [80, 0]]);
  },
  gasJar: (d: Drawing) => jar(d),
  trough: (d: Drawing) => tank(d, 210, 95, .76, "dots"),
  uTube(d: Drawing) {
    const outer = bowl(46, 94, 46, 46);
    const inner = bowl(46, 94, 26, 26).reverse();
    d.liquid([[0, 49], ...outer, [92, 49], [72, 49], ...inner, [20, 49]], "diagonalHatch", [[0, 49], [20, 49]], [[72, 49], [92, 49]]);
    d.line([[0, 0], ...outer, [92, 0], [72, 0], ...inner, [20, 0]], { closed: true, hitTestMode: "stroke" });
  },
};
