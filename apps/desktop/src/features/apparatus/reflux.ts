import type { Drawing } from "./drawing";
import { bath } from "./equipment";
import { round } from "./glassware";
import { condenser } from "./parts";
import type { Place } from "./setups";

function reflux(d: Drawing, place: Place, ester: boolean) {
  place("bath",0,254, p => bath(p, false));
  d.formula(-20, 240, "H2O");
  d.line([[-20, 252],[-20, 307],[17, 307]]);
  place("roundFlask",31,166,p=>round(p,false,4,true));
  d.rect(76, 162, 28, 7);
  place("condenser", 90, 0, p => { condenser(p, Math.PI / 2); });
  d.formula(158,84,"H2O");
  d.line([[139,84],[107,84]]);
  if (ester) {
    d.line([[90, 299], [208, 299], [208, 312], [247, 312]]);
    d.line([[221, 312], [221, 289], [244, 289]]);
    d.line([[221, 312], [221, 335], [251, 335]]);
    d.formula(283,289,"CH3COOH");
    d.formula(283,312,"C2H5OH");
    d.formula(283,335,"H2SO4");
  }
}

export const organic = {
  reflux: (d: Drawing, place: Place) => reflux(d,place,false),
  ester: (d: Drawing, place: Place) => reflux(d,place,true),
};
