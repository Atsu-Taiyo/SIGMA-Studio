import { equipment } from "./equipment";
import { separation } from "./separation";
import type { Drawing, Point } from "./drawing";
import { bowl, glassware } from "./glassware";

export function stand(d: Drawing, attached = false) {
  const h = attached ? 372 : 260;
  const y = attached ? 104 : 88;
  d.rect(9, 0, 5, h - 7);
  d.rect(0, h - 7, attached ? 82 : 110, 7);
  d.rect(12, y - 2, attached ? 125 : 76, 4);
  d.rect(5, y - 6, 13, 12);
  d.circle(11.5, y, 2.5);
  if (attached) {
    // The burette spans [136, 153]. A band and two pads sit over the glass.
    d.rect(136, y - 3, 17, 6);
    d.rect(134, y - 5, 4, 10);
    d.rect(151, y - 5, 4, 10);
  } else {
    d.polygon([[87, y - 4], [95, y - 10], [109, y - 10], [109, y - 6], [96, y - 6], [90, y],
      [96, y + 6], [109, y + 6], [109, y + 10], [95, y + 10], [87, y + 4]]);
    d.rect(82, y - 6, 8, 12);
  }
}

export function electrode(d: Drawing, label = "Pt", bubbles = 0, reverse = false) {
  const w = label === "Pt" ? 28 : 34, h = bubbles ? 148 : label === "Pt" ? 120 : 145;
  d.rect(0, 0, w, h);
  d.formula(w / 2, 13, label, label === "PbO2" ? 11 : 14);
  for (let i = 0; i < bubbles; i++) {
    const gap = 6 + i % 2 * 4;
    d.circle(reverse ? -gap : w + gap, h * (.94 - .48 * i / bubbles), 2.2);
  }
}

export function source(d: Drawing, leads = false) {
  d.rect(0, 0, 124, 40);
  d.label(12, 20, "+");
  d.label(62, 20, "DC");
  d.label(112, 20, "−");
  if (leads) {
    d.line([[0, 20], [-20, 20], [-20, 70]]);
    d.line([[124, 20], [144, 20], [144, 70]]);
  }
}

export function meter(d: Drawing, symbol: "A" | "V") {
  d.circle(21, 21, 21);
  d.label(21, 21, symbol, 16);
}

export function bridge(d: Drawing, w = 144, h = 75) {
  d.tube([[5, h], [5, 10], [6, 7], [10, 5], [w - 10, 5], [w - 6, 7], [w - 5, 10], [w - 5, h]]);
}

export function thermometer(d: Drawing, temperature = 90, showReading = true) {
  const level = 99 - 92 * (temperature + 20) / 220;
  d.rect(3, 0, 6, 106, "#ffffff", 3);
  d.line([[6, 106], [6, level]], { size: "m" });
  d.circle(6, 105, 4, "#000000");
  for (let i = 0; i < 12; i++) d.line([[3, 7 + i * 8], [7, 7 + i * 8]], { size: "xs" });
  if (showReading) d.label(33, level, temperature + " °C", 12, temperature + "^{\\circ}\\mathrm{C}");
}

export function stopper(d: Drawing) {
  d.polygon([[0, 0], [36, 0], [30, 15], [6, 15]], "#000000");
  d.line([[18, 0], [18, 15]], { size: "l", color: "#ffffff" });
}

export function condenser(d: Drawing, angle = 0) {
  // Origin at the vapor inlet. Rotate the jacket, side arms and water arrow together.
  const point = (x: number, y: number): Point =>
    [x * Math.cos(angle) - y * Math.sin(angle), y * Math.cos(angle) + x * Math.sin(angle)];
  function box(x: number, y: number, w: number, h: number) {
    d.polygon([point(x, y), point(x + w, y), point(x + w, y + h), point(x, y + h)]);
  }
  box(24, -29, 6, 12);
  box(146, 17, 6, 12);
  box(14, -17, 148, 34);
  box(0, -3, 176, 6);
  d.line([point(128, 10), point(48, 10)], { arrowheadEnd: "openArrow" });
  return point(176, 0);
}

export const parts = {
  ...glassware,
  ...separation,
  ...equipment,
  stand: (d: Drawing) => stand(d),
  electrode: (d: Drawing) => electrode(d),
  source: (d: Drawing) => source(d, true),
  meter: (d: Drawing) => meter(d, "A"),
  heater(d: Drawing) {
    d.polygon([[0, 0], ...bowl(65, 0, 53, 28), [130, 0], [130, 44], [0, 44]]);
    d.circle(115, 33, 5);
  },
  burner(d: Drawing) {
    d.polygon([[0, 96], [4, 90], [52, 90], [56, 96]]);
    d.rect(23, 44, 10, 46);
    d.line([[33, 81], [45, 75]]);
    d.rect(21, 72, 14, 9);
    d.line([[28, 44], [21, 42], [16, 38], [14, 32], [16, 25], [21, 16], [28, 6],
      [35, 16], [40, 25], [42, 32], [40, 38], [35, 42], [28, 44]]);
    d.line([[24, 44], [28, 29], [32, 44]]);
  },
  thermometer: (d: Drawing) => thermometer(d),
  condenser: (d: Drawing) => condenser(d),
  stopper(d: Drawing) {
    stopper(d);
    d.tube([[18, 24], [18, -20], [80, -20], [80, 24]]);
  },
  saltBridge: (d: Drawing) => bridge(d),
};
export type PartName = keyof typeof parts;
