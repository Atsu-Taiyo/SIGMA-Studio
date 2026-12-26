import type { Drawing, Point } from "./drawing";
import { bowl, tank } from "./glassware";
import { electrode, meter, source } from "./parts";
import type { Place } from "./setups";

export const additional = {
  series(d: Drawing, place: Place) {
    place("source",148,0,p=>source(p));
    for (const x of [0,230]) {
      place("cell",x,116,p=>tank(p,190,137,.67,"diagonalHatch"));
      for (const dx of [31,131]) place("electrode",x+dx,99,p=>electrode(p,"Pt"));
      d.formula(x+95,274,"CuSO4 (aq)");
    }
    d.line([[148,20],[45,20],[45,99]]);
    d.line([[145,99],[145,71],[275,71],[275,99]]);
    d.line([[272,20],[375,20],[375,99]]);
  },
  fuel(d: Drawing, place: Place) {
    place("meter",129,0,p=>meter(p,"V"));
    d.rect(89,80,122,145);
    for (const x of [89,195]) d.rect(x,80,16,145,"#444444");
    d.line([[129,21],[97,21],[97,80]]);
    d.line([[171,21],[203,21],[203,80]]);
    d.formula(30,105,"H2");
    d.formula(270,105,"O2");
    d.arrow([0,128],[83,128]);
    d.arrow([300,128],[217,128]);
    d.formula(150,123,"H+");
    d.arrow([115,148],[185,148]);
    d.arrow([216,193],[300,193]);
    d.formula(265,174,"H2O");
    d.label(77,63,"−");
    d.label(223,63,"+");
  },
  sublimation(d: Drawing, place: Place) {
    place("beaker",0,24,p=>{
      p.line([[-5,0],[0,5],[0,146],[180,146],[180,0]]);
      p.line([[0,146],[180,146]],{size:"m"});
    });
    d.line([[-9,0],...bowl(90,0,96,39),[190,0]]);
    for (const x of [40,68,96,124]) d.rect(x,6,17,15,"#ffffff",3);
    for (let i=0;i<7;i++) {
      const x=57+i*11;
      d.circle(x,42-(i-3)**2*.27,3,"#222222");
      d.circle(x,165,3,"#222222");
    }
    d.formula(90,102,"I2 (g)");
    d.formula(246,30,"I2 (s)");
    d.line([[218,30],[201,30],[126,40]]);
  },
  ammonia(d: Drawing, place: Place) {
    // Tilt the mouth down so condensed water cannot run back to the heated end.
    const point = (x: number, y: number): Point => [x - .16*y, y + .16*x];
    const end = bowl(0,0,24,24).map(([x,y])=>point(24-y,x+24));
    d.line([point(216,0),...end,point(216,48)]);
    d.polygon([point(199,1),point(220,1),point(220,47),point(199,47)],"#222222");
    d.tube([point(190,24),point(254,24),[303,64],[303,-46]]);
    d.arrow([321,49],[321,-18]);
    d.formula(305,-65,"NH3");
    d.polygon([point(18,44),point(45,27),point(95,44),point(87,48),point(24,48)],"#bbbbbb");
    d.line([[52,40],[52,-16]]);
    d.formula(66,-33,"NH4Cl + Ca(OH)2");
    place("burner",26,57);
  },
};
