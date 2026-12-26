import type { Drawing, Point } from "./drawing";

type Site = [number, number, number];
type Crystal = "bcc" | "fcc" | "cscl" | "rockSalt" | "diamond" | "zincBlende";
const dark = "#222222";
const grey = "#aaaaaa";

function lattice(d: Drawing, structure: Crystal) {
  const tetra = structure === "diamond" || structure === "zincBlende";
  const project = ([x, y, z]: Site): Point => [176 * x + (tetra ? 82 : 62) * z, 176 * y - (tetra ? 32 : 51) * z];
  const corners: Site[] = [], faces: Site[] = [], edges: Site[] = [];
  for (const a of [0, 1]) {
    faces.push([a, .5, .5], [.5, a, .5], [.5, .5, a]);
    for (const b of [0, 1]) {
      for (const c of [0, 1]) corners.push([a, b, c]);
      for (const mid of [[.5, a, b], [a, .5, b], [a, b, .5]] as Site[]) {
        edges.push(mid);
        const axis = mid.indexOf(.5);
        const end = (value: number) => {
          const site: Site = [...mid];
          site[axis] = value;
          return project(site);
        };
        const hidden = mid.every((v, i) => v === .5 || v === [0, 1, 1][i]);
        d.line([end(0), end(1)], { dash: hidden ? "dashed" : "solid" });
      }
    }
  }
  const binary = structure === "rockSalt" || structure === "zincBlende";
  const body = structure === "bcc" || structure === "cscl";
  const inner: Site[] = tetra ? [[.25,.25,.25],[.75,.75,.25],[.25,.75,.75],[.75,.25,.75]]
    : structure === "rockSalt" ? [...edges, [.5,.5,.5]] : body ? [[.5,.5,.5]] : [];
  if (tetra) for (const site of inner) for (const other of [...corners, ...faces]) {
    if (site.every((v,i) => Math.abs(v - other[i]) === .25)) d.line([project(site), project(other)]);
  }
  const r = binary || tetra ? 6 : 10;
  for (const p of corners) d.circle(...project(p), r);
  if (!body) for (const p of faces) d.circle(...project(p), r, binary || tetra ? "#ffffff" : grey);
  for (const p of inner) d.circle(...project(p), r, tetra && !binary ? "#ffffff" : dark);
  const ions = { cscl: ["Cl-", "Cs+"], rockSalt: ["Cl-", "Na+"], zincBlende: ["S^2-", "Zn^2+"] };
  if (structure === "cscl" || structure === "rockSalt" || structure === "zincBlende") {
    ions[structure].forEach((ion, i) => {
      d.circle(54 + i * 96, 206, r, i ? dark : "#ffffff");
      d.formula(86 + i * 96, 206, ion);
    });
  }
}

export const particles = {
  graphite(d: Drawing) {
    for (const y of [0,82]) {
      const sites = new Map<string,Point>();
      for (const [cx,cy] of [[0,0],[45,26],[90,0],[0,52],[90,52]]) {
        const ring = Array.from({ length: 6 }, (_,i): Point => {
          const angle = i*Math.PI/3;
          const x = cx + 30*Math.cos(angle), z = cy + 30*Math.sin(angle);
          const p: Point = [x + z*.4 + (y ? 30 : 0), y + z*.5];
          sites.set(p.map(Math.round).join(","),p);
          return p;
        });
        d.line(ring,{closed:true});
      }
      for (const p of sites.values()) d.circle(...p,5,dark);
    }
  },
  bcc: (d: Drawing) => lattice(d, "bcc"),
  fcc: (d: Drawing) => lattice(d, "fcc"),
  cscl: (d: Drawing) => lattice(d, "cscl"),
  rockSalt: (d: Drawing) => lattice(d, "rockSalt"),
  diamond: (d: Drawing) => lattice(d, "diamond"),
  zincBlende: (d: Drawing) => lattice(d, "zincBlende"),
  hcp(d: Drawing) {
    const ring = (y: number, r: number, phase = 0, count = 6) =>
      Array.from({ length: count }, (_, i): Point => {
        const a = Math.PI / 14 + phase + 2 * Math.PI * i / count;
        return [r * Math.cos(a), y + .45 * r * Math.sin(a)];
      });
    const bottom = ring(165, 100), top = ring(0, 100);
    bottom.forEach((p, i) => {
      const dash = i >= 3 ? "dashed" : "solid";
      d.line([p, bottom[(i + 1) % 6]], { dash });
      d.line([p, top[i]], { dash: i > 3 ? "dashed" : "solid" });
    });
    d.line(top, { closed: true });
    for (const p of [...bottom, ...top]) d.circle(...p, 9);
    for (const y of [0, 165]) d.circle(0, y, 9, grey);
    for (const p of ring(82.5, 100 / Math.sqrt(3), Math.PI / 6, 3)) d.circle(...p, 9, dark);
  },
  faceSection(d: Drawing) {
    const r = 40, a = Math.sqrt(8) * r;
    for (const x of [0, a]) for (const y of [0, a]) d.circle(x, y, r);
    d.circle(a / 2, a / 2, r, grey);
    d.line([[0,0],[a,0],[a,a],[0,a]], { closed: true });
    d.line([[0,0],[a,a]], { dash: "dashed" });
    d.label(a / 2, -15, "a", 15, "a");
    d.arrow([0,0],[0,-r]);
    d.label(12, -20, "r", 15, "r");
    d.label(a / 2, a + 58, "√2 a = 4r", 16, "\\sqrt{2}a=4r");
  },
  states(d: Drawing) {
    const gas: Point[] = [
      [14,15], [48,22], [76,11], [99,30], [23,44],
      [65,44], [43,62], [91,61], [13,73], [69,79],
      [28,99], [52,105], [98,96], [79,108], [39,83],
    ];
    for (let i = 0; i < 3; i++) {
      const x = i * 155;
      d.rect(x, 0, 112, 120);
      for (let j = 0; j < 15; j++) {
        const row = Math.floor(j / 5), col = j % 5;
        const [px, py] = i === 2 ? gas[j] : [
          14 + 20 * col + (i ? row % 2 * 7 : 0), 109 - row * 20 - (i ? j * 3 % 5 : 0),
        ];
        d.circle(x + px, py, 8, grey);
      }
      if (i < 2) d.arrow([x + 119, 60], [x + 148, 60]);
    }
  },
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
