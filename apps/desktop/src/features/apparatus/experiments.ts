import type { Drawing } from "./drawing";
import { flask, round, tank } from "./glassware";
import { condenser, stopper, thermometer } from "./parts";
import { funnel, separator } from "./separation";
import type { Place } from "./setups";

// Both heads feed the same downward-sloping condenser and unsealed receiver.
export function receiver(d: Drawing, place: Place, inletY: number) {
  place("erlenmeyer", 375, inletY + 92, p => flask(p, 114, .17));
  d.tube([[176, inletY - 7], [208, inletY]]);
  place("condenser", 208, inletY, p => {
    const end = condenser(p, 19 * Math.PI / 180);
    p.tube([end, [223, 76], [223, 103]]);
  });
  d.formula(259, inletY - 35, "H2O");
}

function air(d: Drawing, inverted: boolean) {
  d.line(inverted ? [[125, 164], [125, 10], [223, 10], [223, 164]]
    : [[125, 10], [125, 164], [223, 164], [223, 10]]);
  const y = inverted ? 188 : -14;
  d.tube([[0, y], [157, y], [157, inverted ? 30 : 144]]);
  d.line([[30, y - 12], [80, y - 12]], { arrowheadEnd: "openArrow" });
  d.formula(194, 90, inverted ? "NH3" : "CO2");
}

export const experiments = {
  filtration(d: Drawing, place: Place) {
    place("beaker", 100, 148, p => {
      // The lip flares away from the straight stem down to its bevel.
      p.liquid([[0,65],[0,99],[108,99],[108,65]]);
      p.line([[-12,0],[-6,5],[0,32],[0,96],[4,100],[104,100],[108,96],[108,0]]);
    });
    place("funnel", 57, 68, p => funnel(p, true));
    place("glassRod", 0, 0, p => p.tube([[18, 1], [83, 96]]));
    place("stand", 14, 36, p => {
      p.rect(0, 0, 5, 205);
      p.rect(-12, 205, 83, 7);
      p.rect(2, 80, 130, 4);
    });
  },
  extraction(d: Drawing, place: Place) {
    place("separator", 56, 10, p => separator(p, false));
    place("erlenmeyer", 41, 180, p => flask(p, 115, .18));
    d.formula(185, 56, "C6H14");
    d.formula(185, 97, "H2O");
    d.line([[123, 56], [150, 56]]);
    d.line([[119, 97], [150, 97]]);
  },
  recrystallization(d: Drawing, place: Place) {
    for (const x of [0, 184]) place("beaker", x, 32, p => tank(p, 106, 118, .63, "diagonalHatch", true));
    d.formula(53, 12, "KNO3 (aq)");
    d.formula(237, 12, "KNO3 (s)");
    d.line([[119, 90], [163, 90]], { arrowheadEnd: "openArrow" });
    for (let i = 0; i < 5; i++) {
      const x = 190 + i * 19;
      d.polygon([[x, 148], [x + 6, 134 - i % 2 * 7], [x + 15, 139], [x + 11, 148]]);
    }
  },
  fractionation(d: Drawing, place: Place) {
    place("roundFlask", 58, 174, p => round(p, false, 5));
    place("column", 103, 54);
    place("stopper", 99, 48, stopper);
    place("thermometer", 111, -39, p => thermometer(p, 78));
    receiver(d, place, 89);
    place("heater", 52, 309);
  },
  neutralizationHeat(d: Drawing, place: Place) {
    d.line([[17, 102], [17, 249], [185, 249], [185, 102]], { size: "l" });
    place("beaker", 26, 100, p => tank(p, 150, 140, .62, "diagonalHatch"));
    place("thermometer", 59, 78, p => thermometer(p, 25, false));
    place("glassRod", 139, 63);
    d.formula(101, 274, "HCl (aq) + NaOH (aq)");
  },
  gasVolume(d: Drawing, place: Place) {
    place("trough", 0, 102, p => tank(p, 214, 118, .68, "dots"));
    place("cylinder", 82, 0, p => {
      p.line([[0, 190], [0, 0], [50, 0], [50, 190]]);
      for (let i = 1; i <= 30; i++) p.line([[50, i * 5], [i % 5 ? 44 : 38, i * 5]], { size: "xs" });
      p.formula(22, 65, "O2");
    });
    d.formula(37, 118, "H2O");
    d.line([[37, 130], [37, 169]]);
  },
  upward: (d: Drawing) => air(d, true),
  downward: (d: Drawing) => air(d, false),
  fountain(d: Drawing, place: Place) {
    d.circle(103, 72, 70);
    d.rect(85, 137, 36, 32);
    d.rect(85, 156, 36, 13, "#000000");
    place("beaker", 40, 220, p => tank(p, 126, 100, .72, "diagonalHatch", true));
    d.tube([[98, 295], [98, 99]]);
    d.tube([[112, 139], [112, 181]]);
    d.rect(104, 180, 16, 29, "#ffffff", 7);
    for (const sign of [-1, 1]) {
      d.curve(Array.from({ length: 25 }, (_, i) => [98 + sign * i, 57 + 42 * ((i - 17) / 17) ** 2]));
      d.circle(98 + sign * 29, 71, 2);
      d.circle(98 + sign * 32, 84, 2);
    }
    d.formula(103, 32, "NH3");
    d.formula(202, 269, "H2O");
    d.line([[184,269],[146,269]]);
  },
};
