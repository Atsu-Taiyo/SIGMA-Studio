import type { Drawing } from "./drawing";
import { tank } from "./glassware";
import { electrode, meter, source } from "./parts";
import type { Place } from "./setups";

type Cell = {
  left: string; right: string; solution: string; other?: string;
  products?: [string, string]; battery?: boolean; membrane?: boolean;
};

function cell({ left, right, solution, other, products, battery, membrane }: Cell) {
  return (d: Drawing, place: Place) => {
    place("cell", 0, 103, p => {
      if (other) {
        tank(p, 150, 146, .68, "diagonalHatch");
        p.group(other, 150, 0, () => tank(p, 150, 146, .68, "dots"));
        p.rect(146, 0, 8, 146, membrane ? "#222222" : "#bbbbbb");
      } else tank(p, 300, 146, .68, "diagonalHatch");
    });
    if (battery) place("meter", 129, 0, p => meter(p, "V"));
    else place("source", 88, 1, p => source(p));
    for (const [x, name, lead] of [[54, left, battery ? 129 : 88], [246, right, battery ? 171 : 212]] as const) {
      const width = name === "Pt" ? 28 : 34;
      place("electrode", x - width / 2, 88, p => electrode(p, name));
      d.line([[lead,21],[x,21],[x,88]]);
      if (battery) d.label(x + (x === 54 ? -17 : 17), 67, x === 54 ? "−" : "+");
    }
    d.formula(other ? 75 : 150, 268, solution);
    if (other) d.formula(225, 268, other);
    products?.forEach((product,i) => {
      const x = i ? 203 : 97;
      d.formula(x, 125, product);
      d.line([[x,138],[x,164],[i ? 225 : 75,180]]);
    });
    if (membrane) {
      d.rect(116, 182, 68, 46);
      d.formula(150,195,"Na+");
      d.arrow([125,216],[175,216]);
    }
  };
}

export const electric = {
  copperSolution: cell({ left: "Pt", right: "Pt", solution: "CuSO4 (aq)", products: ["O2","Cu"] }),
  brine: cell({ left: "C", right: "Fe", solution: "NaCl (aq)", other: "NaOH (aq)", products: ["Cl2","H2"], membrane: true }),
  refining(d: Drawing, place: Place) {
    cell({ left: "Cu", right: "Cu", solution: "CuSO4 (aq)" })(d, place);
    for (let i = 0; i < 10; i++) d.circle(34 + i * 5, 245 - i % 3, 2, "#333333");
    d.rect(98, 169, 104, 52);
    d.formula(149, 183, "Cu^2+");
    d.arrow([107, 207], [192, 207]);
  },
  volta: cell({ left: "Zn", right: "Cu", solution: "H2SO4 (aq)", battery: true }),
  porous: cell({ left: "Zn", right: "Cu", solution: "ZnSO4 (aq)", other: "CuSO4 (aq)", battery: true }),
  leadCell: cell({ left: "Pb", right: "PbO2", solution: "H2SO4 (aq)", battery: true }),
};
