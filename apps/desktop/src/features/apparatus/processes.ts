import type { Drawing, Point } from "./drawing";
import { bowl, round, tank } from "./glassware";
import { source } from "./parts";
import type { Place } from "./setups";

export type Caption = (key: "concentrated" | "heat" | "collection" | "dry" | "sample" | "lime" | "absorb" | "open" | "closed" | "screen" | "hot") => string;

function chlorine(d: Drawing, place: Place, caption: Caption) {
  place("roundFlask", 0, 115, p => round(p, false, 0));
  d.rect(44, 112, 30, 12, "#333333");
  d.tube([[51, 237], [51, 65]]);
  d.circle(51, 36, 30);
  d.liquid(bowl(51, 36, 30, 30));
  d.line([[44, 7], [44, -7], [58, -7], [58, 7]]);
  d.rect(40, 84, 22, 6);
  d.line([[62, 87], [73, 87]]);
  d.label(104, 34, caption("concentrated"), 12);
  d.formula(128, 34, "HCl");
  d.line([[72, 43], [94, 34]]);
  for (let i = -3; i <= 3; i++) d.circle(59 + i*9, 272 - i*i*.85, 3, "#333333");
  d.formula(132, 188, "MnO2");
  d.line([[109, 192], [89, 203], [69, 267]]);
  d.label(59, 319, caption("heat"));
  for (const x of [39,59,79]) d.arrow([x,303], [x,285]);

  for (const x of [156, 270, 384]) {
    place(x === 384 ? "gasJar" : "washBottle", x, 132, p => {
      p.curve([[16,0],[16,20],[2,33],[0,48]]);
      p.curve([[64,0],[64,20],[78,33],[80,48]]);
      p.line([[0,48],[0,142],[4,146],[76,146],[80,142],[80,48]]);
      p.rect(15,-3,50,13,"#333333");
      if (x !== 384) p.liquid([[1,75],[1,141],[5,145],[75,145],[79,141],[79,75]], x === 156 ? "dots" : "diagonalHatch");
    });
  }
  for (const [start,end] of [[66,182],[210,296],[324,410],[438,538]]) {
    d.tube([[start,start === 66 ? 147 : 161],[start,99],[end,99],[end,end === 538 ? 206 : 260]]);
    d.arrow([start+15,83],[end-15,83]);
  }
  d.formula(196,299,"H2O");
  d.label(281,299,caption("concentrated"),12);
  d.formula(318,299,"H2SO4");
  d.formula(439,232,"Cl2");
  d.label(424,299,caption("collection"));
  place("beaker",488,165,p => tank(p,100,113,.48,"dots",true));
  d.line([[535,205],[510,225],[566,225],[541,205]]);
  d.formula(538,299,"NaOH (aq)");
}

function elemental(d: Drawing, place: Place, caption: Caption) {
  d.label(35, 12, caption("dry"));
  d.formula(35, 35, "O2");
  d.arrow([6,54],[64,54]);

  d.rect(75,50,224,48,"#ffffff",5);
  for (const x of [75,285]) d.rect(x,52,14,44,"#333333");
  d.tube([[0,74],[100,74]]);
  d.polygon([[110,79],[118,92],[158,92],[166,79]],"#bbbbbb");
  d.label(138,66,caption("sample"));
  d.formula(231,66,"CuO");
  for (let i=0;i<11;i++) d.circle(194+i*7,88-i%2*4,3,"#333333");
  for (const x of [138,205,245]) d.arrow([x,127],[x,104]);
  d.label(192,146,caption("heat"));
  for (const x of [352,493]) {
    place("dryingTube",x,55,p=>{
      p.line([[0,0],[0,86],...bowl(37,86,37,37),[74,0],[50,0],...bowl(37,86,13,13).reverse(),[24,0],[0,0]]);
      for (const dx of [0,50]) {
        p.rect(dx,0,24,10,"#333333");
        for (let i=0;i<5;i++) p.circle(dx+8+8*(i%2),36+i*10,4,"#aaaaaa");
      }
      for (let i=0;i<7;i++) p.circle(37-25*Math.cos(i*Math.PI/6),86+25*Math.sin(i*Math.PI/6),4,"#aaaaaa");
    });
  }
  d.tube([[277,74],[320,74],[320,30],[364,30],[364,78]]);
  d.tube([[414,78],[414,30],[505,30],[505,78]]);
  d.tube([[555,78],[555,30],[615,30]]);
  for (const x of [341,460,584]) d.arrow([x-15,13],[x+15,13]);
  d.formula(389,199,"CaCl2");
  d.label(530,199,caption("lime"));
  for (const [x,gas] of [[389,"H2O"],[530,"CO2"]] as const) {
    d.formula(x-18,222,gas);
    d.label(x+23,222,caption("absorb"),12);
  }
}

// A single continuous wall between the middle and lower chambers.
// Interpolate the liquid intersections on the same outline as the glass.
function bulb(d: Drawing, profile: Point[], level: number, halfNeck: number) {
  const i = profile.findIndex(([,y]) => y >= level);
  const [x1,y1] = profile[i-1], [x2,y2] = profile[i];
  const x = x1 + (x2-x1)*(level-y1)/(y2-y1);
  const mirror = (side: Point[]) => side.toReversed().map(([a,b]): Point => [-a,b]);
  const wet: Point[] = [[x,level], ...profile.slice(i)];
  d.liquid([...wet,...mirror(wet)],"dots");
  if (halfNeck) d.line([...profile,...mirror(profile)]);
  else { d.line(profile); d.line(mirror(profile)); }
  if (halfNeck) d.line([[-halfNeck,profile[0][1]],[halfNeck,profile[0][1]]]);
}

function kipp(d: Drawing, _place: Place, caption: Caption) {
  for (const open of [true,false]) {
    const state = open ? caption("open") : caption("closed");
    d.group(state,open ? 60 : 288,0,()=>{
      d.label(22,0,state);
      const arc = (y: number, r: number, neck: number) =>
        bowl(0,y,r,43,-Math.acos(neck/r),48).slice(0,25);
      const middle = arc(161,52,20).filter(([,y])=>y<=200);
      bulb(d,[[-20,112],...middle,[-20,211],...arc(251,52,20)],open ? 165 : 230,20);
      d.rect(-20,106,40,12,"#444444");
      const top = arc(60,52,9).filter(([,y])=>y<102);
      bulb(d,[[-9,13],...top,[-5,105],[-5,277]],open ? 85 : 36,0);
      for (const sign of [-1,1]) {
        d.line([[sign*6,195],[sign*31,195]],{dash:"dashed"});
        for (const [x,y] of [[13,188],[26,188],[20,176],[33,176]]) d.circle(sign*x,y,6,"#aaaaaa");
      }
      d.tube([[47,147],[137,147]]);
      d.rect(81,140,18,14);
      d.line(open ? [[81,147],[99,147]] : [[90,140],[90,154]],{size:"m"});
      if (open) {
        d.arrow([106,132],[137,132]);
        for (const y of [139,151,161]) d.circle(21+y%7,y,2);
      } else d.arrow([13,202],[13,224]);
    });
  }
}

function molten(d: Drawing, place: Place, caption: Caption) {
  place("source",90,0,p=>source(p));
  d.polygon([[0,119],[12,119],[12,265],[292,265],[292,119],[304,119],[304,277],[0,277]],"#aaaaaa");
  d.liquid([[12,161],[12,264],[292,264],[292,161]],"dots");
  d.rect(60,98,22,135,"#333333");
  d.rect(222,98,22,135,"#aaaaaa");
  d.line([[90,20],[71,20],[71,98]]);
  d.line([[214,20],[233,20],[233,98]]);
  d.formula(47,82,"C");
  d.formula(258,82,"Fe");
  d.line([[12,119],[12,100],[94,100],[94,68],[108,68],[108,100],[196,100],[196,68],[210,68],[210,100],[292,100],[292,119]]);
  d.arrow([101,65],[101,46]);
  d.arrow([203,65],[203,46]);
  d.formula(131,59,"Cl2");
  d.formula(177,59,"Na");
  d.line([[152,161],[152,265]],{dash:"dashed",size:"m"});
  d.line([[152,100],[152,161]]);
  d.label(177,134,caption("screen"));

  for (const y of [150,170,188,203,217]) d.circle(101+y%9,y,3);
  d.polygon([[153,161],[153,153],[221,153],[221,161]],"#aaaaaa");
  d.arrow([201,193],[201,168]);
  d.formula(152,301,"NaCl (l)");
  d.label(152,327,caption("hot"));
}

export const processes = { chlorine, elemental, kipp, molten };
