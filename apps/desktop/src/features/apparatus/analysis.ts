import type { Drawing } from "./drawing";
import { bowl, flask, tank } from "./glassware";
import { stopper } from "./parts";
import type { Place } from "./setups";

function tube(d: Drawing, x: number) {
  d.line([[x,0],...bowl(x+20,132,20,20),[x+40,0]]);
  d.line([[x-2,0],[x+42,0]]);
}

export const analysis = {
  gasFlask(d: Drawing, place: Place) {
    place("erlenmeyer", 0, 157, p => flask(p));
    d.rect(39,155,34,13,"#222222");
    d.tube([[65,182],[65,124],[161,124],[161,186]]);
    d.tube([[48,220],[48,80]]);
    d.rect(38,110,22,6);
    d.line([[60,113],[72,113]]);
    d.circle(48,47,34);
    d.line([[37,0],[37,16]]);
    d.line([[59,0],[59,16]]);
    d.liquid(bowl(48,47,34,34));
    d.arrow([107,107],[148,107]);
  },
  paper(d: Drawing, place: Place) {
    place("beaker",0,0,p => tank(p,142,192,.16,"dots"));
    d.rect(-6,-6,154,6);
    d.rect(36,0,70,181);
    for (const y of [26,142]) d.line([[36,y],[106,y]], { dash: "dashed" });
    for (const [x,y] of [[56,51],[78,84],[66,108]]) d.circle(x,y,5,"#444444");
    d.arrow([119,135],[119,38]);
  },
  columnChrom(d: Drawing, place: Place) {
    d.line([[0,0],[0,176],[21,193],[21,236]]);
    d.line([[48,0],[48,176],[27,193],[27,236]]);
    d.liquid([[0,30],[0,176],[21,193],[27,193],[48,176],[48,30]],"dots");
    d.rect(0,60,48,116,"#eeeeee");
    for (const y of [81,129]) d.rect(0,y,48,11,y === 81 ? "#333333" : "#bbbbbb");
    d.rect(12,207,32,7);
    d.rect(44,202,4,17);
    place("beaker",-26,246,p=>tank(p,100,68,.32,"dots",true));
  },
  osmosis(d: Drawing) {
    const half = (x: number, height: number, solution: boolean) => {
      d.group(solution ? "C12H22O11" : "H2O",x,0,()=>{
        const sign = solution ? -1 : 1;
        const mid = sign * 75;
        const outer = bowl(mid,126,75,75).slice(solution ? 12 : 0, solution ? 25 : 13);
        const inner = bowl(mid,126,35,35).slice(solution ? 12 : 0, solution ? 25 : 13);
        if (solution) { outer.reverse(); inner.reverse(); }
        d.liquid([[0,height],...outer,...inner.toReversed(),[40*sign,height]],solution ? "diagonalHatch" : "dots");
        d.line([[0,0],...outer]);
        d.line([[40*sign,0],...inner]);
      });
    };
    half(0,95,false);
    half(150,36,true);
    d.rect(72,161,6,40,"#222222");
    d.formula(20,75,"H2O");
    d.line([[20,86],[20,110]]);
    d.formula(130,-19,"C12H22O11 (aq)");
    d.arrow([47,144],[103,144]);
  },
  dialysis(d: Drawing, place: Place) {
    place("beaker",0,65,p=>tank(p,214,156,.8,"dots",true));
    d.polygon([[78,0],[136,0],[122,31],[161,152],...bowl(107,152,54,43).reverse(),[92,31]]);
    d.rect(86,28,42,6);
    for (let i = 0; i < 9; i++) d.circle(79+i%3*26,111+Math.floor(i/3)*27,6,"#333333");
    for (const [x,y] of [[42,120],[67,178],[112,138],[133,122],[146,163],[30,185],[187,139],[178,190]]) d.circle(x,y,2);
    d.arrow([145,143],[178,143]);
  },
  tyndall(d: Drawing, place: Place) {
    for (const x of [0,160]) place("beaker",x,0,p=>tank(p,116,134,.8,"dots",true));
    d.rect(-78,62,48,32);
    for (const x of [-30,116,276]) d.line([[x,78],[x+ (x===116 ? 44 : 30),78]]);
    d.line([[160,78],[276,78]], { size: "m" });
    for (let i = 0; i < 4; i++) d.arrow([180+i*24,78],[168+i*24, i%2 ? 110 : 46]);
  },
  silver(d: Drawing) {
    tube(d,0);
    d.curve([[4,35],[4,132],...bowl(20,132,16,16).slice(1),[36,35]],{size:"l"});
    d.formula(20,178,"Ag");
  },
  iodoform(d: Drawing) {
    tube(d,0);
    d.liquid([[0,60],...bowl(20,132,20,20),[40,60]],"dots");
    for (let i = 0; i < 12; i++) d.circle(9+i%4*7,130+Math.floor(i/4)*7,2,"#222222");
    d.formula(20,178,"CHI3");
  },
  suction(d: Drawing, place: Place) {
    place("erlenmeyer",0,107,p=>flask(p,124,.22));
    place("stopper",38,102,stopper);
    d.tube([[72,129],[149,129],[149,102],[219,102],[219,140]]);
    d.tube([[56,135],[56,66]]);
    d.line([[11,0],[11,51],[53,72],[59,72],[101,51],[101,0]]);
    d.rect(11,43,90,7);
    for(let x=17;x<100;x+=10) d.circle(x,46.5,1.5,"#222222");
    d.rect(185,120,98,111,"#ffffff",9);
    d.rect(201,114,66,10,"#222222");
    d.tube([[219,140],[219,102]]);
    d.tube([[250,140],[250,85],[324,85]]);
    d.arrow([279,69],[324,69]);
  },
};
