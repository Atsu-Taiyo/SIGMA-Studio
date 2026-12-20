import { bowl } from "./glassware";
import type { Drawing, Point } from "./drawing";

export function funnel(d: Drawing, paper = false) {
  // Angle the stem so only its longer tip touches the receiving beaker.
  const offset = paper ? 9 : 0;
  d.line([[0, 0], [43, 57], [43 - offset, 112], [49 - offset, 106], [49, 57], [92, 0]]);
  d.line([[-2, 0], [94, 0]]);
  if (paper) {
    d.line([[10, 7], [46, 54], [82, 7], [10, 7]]);
    d.liquid([[20, 20], [46, 54], [72, 20]]);
    for (const [x, y] of [[41, 38], [47, 37], [51, 40], [45, 43]]) d.circle(x, y, 2, "#444444");
  }
}

export function separator(d: Drawing, closed = true) {
  const shoulder = bowl(41, 60, 38, -40).slice(0, 11).reverse();
  const side = Array.from({ length: 25 }, (_, i): [number, number] =>
    [3 + 35 * (1 - Math.cos(Math.PI * i / 24)) / 2, 60 + 70 * i / 24]);
  const reflect = (points: [number, number][]) => points.toReversed().map(([x, y]): [number, number] => [82 - x, y]);
  const lower: [number, number][] = [...side, [38, 149], [44, 149], ...reflect(side)];
  d.liquid(lower);
  const upper = shoulder.slice(-6);
  d.liquid([...upper, ...reflect(upper)], "dots");
  const wall: [number, number][] = [[29, 0], [29, 21], ...shoulder, ...side.slice(1), [38, 184]];
  d.line(wall);
  d.line(reflect(wall));
  if (closed) d.polygon([[25, -6], [57, -6], [51, 9], [31, 9]]);
  d.rect(30, 149, 32, 7);
  d.rect(61, 144, 4, 17);
  if (!closed) d.line([[41, 149], [41, 156]]);
}

export function column(d: Drawing) {
  for (const x of [0, 28]) {
    const tip = x === 0 ? 10 : 18;
    d.line([[x, 0], [x, 120]]);
    for (let y = 16; y < 110; y += 22) d.line([[x, y], [tip, y + 8], [x, y + 5]]);
  }
  d.tube([[28, 12], [73, 28]]);
}

export const separation = {
  funnel: (d: Drawing) => funnel(d),
  separator: (d: Drawing) => separator(d),
  column,
  glassRod(d: Drawing) { d.rect(0, 0, 5, 146, "#ffffff", 2); d.line([[2, 4], [2, 142]], { size: "xs" }); },
  evaporatingDish(d: Drawing) {
    const rim = bowl(60, 0, 58, 32, 0, 40);
    d.liquid(rim.slice(6, -6));
    d.curve([[-5, 0], ...rim]);
  },
  dropper(d: Drawing) {
    const side = Array.from({ length: 33 }, (_, i): Point => [
      7 - 7 * Math.sin(Math.PI * i / 32) ** 2, 50 + i * 1.5,
    ]);
    const tip: Point[] = [[7, 120], [10, 141], [13, 120]];
    const right = side.toReversed().map(([x,y]): Point => [20 - x,y]);
    d.liquid([...side.slice(16), ...tip, ...right.slice(0, 17)]);
    d.line([[7, 38], ...side, ...tip, ...right, [13, 38]]);
    d.rect(0, 0, 20, 40, "#ffffff", 9);
  },
};
