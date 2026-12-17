import type { Drawing } from "./drawing";
import { burette, flask, jar, round, tank } from "./glassware";
import { bridge, condenser, electrode, meter, parts, source, stand, stopper, thermometer, type PartName } from "./parts";

type Place = (part: PartName, x: number, y: number, draw?: (d: Drawing) => void) => void;

export const setups = {
  titration(d: Drawing, place: Place) {
    place("burette", 184, 20, p => burette(p, 269));
    place("stand", 48, 36, p => stand(p, true));
    place("erlenmeyer", 136, 290, p => flask(p, 118));
    d.label(263, 110, "NaOH");
    d.label(280, 385, "HCl");
  },
  electrolysis(d: Drawing, place: Place) {
    place("cell", 54, 128, p => tank(p, 292, 148, .73, "diagonalHatch"));
    place("source", 138, 26, p => source(p));
    place("electrode", 104, 107, p => electrode(p, "Pt", 4));
    place("electrode", 268, 107, p => electrode(p, "Pt", 8, true));
    d.line([[138, 46], [118, 46], [118, 107]]);
    d.line([[262, 46], [282, 46], [282, 107]]);
    d.label(76, 151, "O₂");
    d.label(324, 151, "H₂");
    d.label(200, 294, "H₂SO₄ (aq)");
  },
  daniell(d: Drawing, place: Place) {
    place("beaker", 32, 133, p => tank(p, 158, 138, .45, "diagonalHatch", true));
    place("beaker", 286, 133, p => tank(p, 158, 138, .45, "dots", true));
    place("electrode", 68, 108, p => electrode(p, "Zn"));
    place("electrode", 374, 108, p => electrode(p, "Cu"));
    place("saltBridge", 141, 103, p => bridge(p, 194, 132));
    place("meter", 217, 20, p => meter(p, "V"));
    d.line([[217, 41], [85, 41], [85, 108]]);
    d.line([[259, 41], [391, 41], [391, 108]]);
    d.label(238, 93, "KCl");
    d.label(111, 289, "ZnSO₄ (aq)");
    d.label(365, 289, "CuSO₄ (aq)");
  },
  distillation(d: Drawing, place: Place) {
    place("sideFlask", 58, 107, p => round(p, true, 5));
    place("stopper", 99, 105, stopper);
    place("thermometer", 111, 31, p => thermometer(p, 78));
    place("burner", 89, 270);
    place("erlenmeyer", 375, 252, p => flask(p, 114, .17));
    d.tube([[176, 153], [208, 160]]);
    place("condenser", 208, 160, p => {
      const outlet = condenser(p, 19 * Math.PI / 180);
      p.tube([outlet, [223, 76], [223, 103]]);
    });
    d.label(259, 125, "H₂O");
  },
  waterDisplacement(d: Drawing, place: Place) {
    place("roundFlask", 31, 98, p => round(p, false, 0));
    place("stopper", 72, 94, stopper);
    place("trough", 222, 185, p => tank(p, 260, 100, .76, "dots"));
    place("gasJar", 338, 54, p => jar(p, true));
    d.tube([[90, 109], [90, 41], [203, 41], [267, 258], [388, 258], [388, 224]]);
    d.label(90, 280, "H₂O₂ + MnO₂");
    d.label(352, 303, "H₂O");
    d.label(388, 107, "O₂");
  },
};

export function drawSetup(name: keyof typeof setups, drawing: Drawing, label: (id: PartName) => string) {
  setups[name](drawing, (kind, x, y, draw = parts[kind]) => {
    drawing.group(label(kind), x, y, () => draw(drawing));
  });
}
