import type { Drawing } from "./drawing";
import { bowl, jar, tank } from "./glassware";

export const equipment = {
  syringe(d: Drawing) {
    d.rect(0, 17, 28, 6);
    d.rect(28, 0, 155, 40);
    for (let i = 0; i < 25; i++) d.line([[35 + i * 5, 0], [35 + i * 5, i % 5 ? 5 : 10]], { size: "xs" });
    d.rect(180, -8, 4, 56);
    d.rect(154, 0, 6, 40, "#222222");
    d.rect(160, 16, 94, 8);
    d.rect(254, -4, 5, 48);
  },
  cappedJar(d: Drawing) {
    jar(d);
    d.rect(10, -5, 60, 5);
  },
  dryingTube(d: Drawing) {
    d.tube([[0, 22], [196, 22]]);
    d.rect(25, 0, 146, 44, "#ffffff", 19);
    for (let i = 0; i < 24; i++) d.circle(46 + i % 8 * 15, 10 + Math.floor(i / 8) * 12, 4);
    for (const x of [34, 159]) d.rect(x, 7, 4, 30, "#aaaaaa");
  },
  forkTube(d: Drawing) {
    d.line([[0, 0], ...bowl(14, 130, 14, 14), [28, 61], [77, 110],
      ...Array.from({length: 23}, (_,i): [number,number] => [87 + 14 * Math.cos((.75 - i / 22) * Math.PI), 100 + 14 * Math.sin((.75 - i / 22) * Math.PI)]), [28,27], [28,0]]);
    d.line([[-2,0],[30,0]]);
  },
  tripod(d: Drawing) {
    for (const x of [15, 75, 135]) {
      const dx = (x - 75) / 4;
      d.polygon([[x, 23], [x + dx, 145], [x + dx + 5, 145], [x + 5, 23]]);
    }
    d.rect(7, 17, 142, 6);
    d.rect(0, 0, 155, 17);
    for (let i = 0; i < 28; i++) {
      const x = 2 + i * 5;
      d.line([[x,0],[x+13,17]], { size: "xs" });
      d.line([[x,17],[x+13,0]], { size: "xs" });
    }
  },
  crucible(d: Drawing) {
    d.line([[22,22], ...bowl(70, 57, 38, 33), [118,22]]);
    d.line([[19,22],[121,22]]);
    d.curve(bowl(70,22,49,-15));
    d.rect(62,0,16,7);
    d.line([[0,43],[70,62],[140,43],[0,43]], { dash: "dashed" });
    for (const x of [0,140]) d.line([[70,62],[x,43]], { size: "m" });
  },
  spatula(d: Drawing) {
    d.rect(32, 11, 155, 6, "#eeeeee", 3);
    d.rect(0, 0, 47, 28, "#ffffff", 14);
    d.rect(178, 5, 30, 18, "#ffffff", 9);
  },
  balance(d: Drawing) {
    d.rect(66, 7, 38, 10);
    d.rect(18, 0, 134, 7, "#ffffff", 3);
    d.rect(0, 17, 170, 60, "#ffffff", 8);
    d.rect(20, 31, 90, 29);
    d.label(65, 45, "0.00 g", 15, "0.00\\,\\mathrm{g}");
    d.circle(139, 46, 9);
  },
  pipetteAid(d: Drawing) {
    d.rect(34,0,12,157);
    d.circle(40,59,39);
    d.rect(46, 114, 37, 10);
    for (const [x,y,s] of [[40,9,"A"],[40,119,"S"],[83,119,"E"]] as const) {
      d.circle(x,y,11);
      d.label(x,y,s,12);
    }
  },
  conical(d: Drawing) {
    d.liquid([[14,68],[4,114],[108,114],[98,68]]);
    d.line([[16,0],[27,6],[4,114],[108,114],[85,6],[85,0]]);
    for (let i = 0; i < 5; i++) d.line([[88+i*4,20+i*18],[75+i*4,20+i*18]]);
  },
  watchGlass(d: Drawing) {
    d.curve(bowl(75,0,75,24));
    d.curve(bowl(75,0,75,6));
  },
  mortar(d: Drawing) {
    d.polygon([[65,44],[137,-37],[145,-35],[149,-28],[88,56]]);
    d.rect(45,55,60,12);
    d.polygon([[0,0],...bowl(75,0,74,60)]);
    d.curve(bowl(75,0,75,9));
  },
  rack(d: Drawing) {
    d.rect(0,0,9,113);
    d.rect(191,0,9,113);
    d.rect(0,113,200,10);
    for (let i = 0; i < 5; i++) {
      const x = 18 + 35 * i;
      d.line([[x,-32],...bowl(x+12,101,12,12),[x+24,-32]]);
      d.line([[x-2,-32],[x+26,-32]]);
    }
    d.rect(0,0,200,10);
  },
  bath: (d: Drawing) => bath(d),
  platinumWire(d: Drawing) {
    d.rect(0, 0, 116, 13, "#ffffff", 4);
    d.line([[116,6],[198,6]]);
    d.circle(204,6,6);
    d.formula(162,-11,"Pt");
  },
};

export function bath(d: Drawing, label = true) {
  tank(d, 180, 90, .68, "dots");
  d.rect(-4,90,188,23,"#ffffff",4);
  d.circle(158,101,6);
  if (label) {
    d.formula(90, 10, "H2O");
    d.line([[66,10],[44,10],[44,45]]);
  }
}
