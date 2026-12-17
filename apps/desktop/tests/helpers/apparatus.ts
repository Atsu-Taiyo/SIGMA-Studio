import type { OverlayApparatusShape } from "@/features/document";

export const apparatusFixture: OverlayApparatusShape = {
  id: "source_apparatus", type: "apparatusShape", x: 20, y: 30,
  props: { w: 200, h: 160, spec: {
    version: 1, width: 200, height: 160,
    parts: [
      { key: "tank", kind: "cell", x: 15, y: 62, width: 170, height: 90, level: 70, pattern: "hatch" },
      { key: "dc", kind: "source", x: 58, y: 6, width: 84, height: 28, reading: "6 V" },
      { key: "left", kind: "electrode", x: 38, y: 58, width: 26, height: 74, material: "Pt", bubbles: 3 },
      { key: "right", kind: "electrode", x: 136, y: 58, width: 26, height: 74, material: "Pt", bubbles: 6, reverse: true },
    ],
    connections: [
      { key: "a", kind: "wire", from: { part: "dc", u: 0, v: .5 }, to: { part: "left", u: .5, v: 0 } },
      { key: "b", kind: "wire", from: { part: "dc", u: 1, v: .5 }, to: { part: "right", u: .5, v: 0 } },
    ],
  } },
};
