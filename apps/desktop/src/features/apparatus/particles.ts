import type { Drawing, Point } from "./drawing";

function lattice(d: Drawing, faces: boolean) {
  const project = (x: number, y: number, z: number): Point => [x * 128 + z * 58, y * 128 - z * 46];
  for (const z of [1, 0]) {
    d.line([project(0, 0, z), project(1, 0, z), project(1, 1, z), project(0, 1, z)], { closed: true });
  }
  for (const x of [0, 1]) for (const y of [0, 1]) {
    d.line([project(x, y, 0), project(x, y, 1)]);
    for (const z of [0, 1]) d.circle(...project(x, y, z), 10);
  }
  if (faces) {
    for (const side of [0, 1]) {
      d.circle(...project(side, .5, .5), 10);
      d.circle(...project(.5, side, .5), 10);
      d.circle(...project(.5, .5, side), 10);
    }
  } else d.circle(...project(.5, .5, .5), 10);
}

export const particles = {
  bcc: (d: Drawing) => lattice(d, false),
  fcc: (d: Drawing) => lattice(d, true),
  ionic(d: Drawing) {
    for (let i = 0; i < 5; i++) for (let j = 0; j < 4; j++) {
      const positive = (i + j) % 2 === 0;
      d.circle(i * 40, j * 40, positive ? 14 : 23);
      d.formula(i * 40, j * 40, positive ? "Na+" : "Cl-", 11);
    }
  },
  reaction(d: Drawing) {
    for (const y of [0, 52]) {
      for (const x of [0, 16]) d.circle(x, y, 8);
      d.circle(211, y, 13);
      for (const x of [195, 227]) d.circle(x, y + 13, 8);
    }
    for (const x of [62, 88]) d.circle(x, 26, 13);
    d.line([[119, 26], [168, 26]], { arrowheadEnd: "openArrow" });
    d.formula(114, 99, "2H2 + O2 -> 2H2O");
  },
};
