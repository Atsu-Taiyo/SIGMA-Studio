import type { ApparatusPart } from "@/features/document";
import { liquidSurface } from "../apparatus-geometry";

type Props = { p: ApparatusPart; prefix: string };

function glass(p: ApparatusPart) {
  const { width: w, height: h, kind } = p;
  const m = w / 2, neck = w * (p.neck ?? 30) / 200;
  const top = p.capped ? h * .06 : 0;
  const left = m - neck, right = m + neck;
  const stem = `M${left} ${top} V${h * .32}`;
  switch (kind) {
    case "erlenmeyer":
      return `${stem} L1 ${h - 7} Q-1 ${h} 6 ${h} H${w - 6} Q${w + 1} ${h} ${w - 1} ${h - 7} L${right} ${h * .32} V${top}`;
    case "volumetricFlask":
      return `M${left} ${top} V${h * .48} C${left} ${h * .58} ${-w * .28} ${h * .88} ${w * .19} ${h} H${w * .81} C${w * 1.28} ${h * .88} ${right} ${h * .58} ${right} ${h * .48} V${top}`;
    case "roundFlask": case "sideFlask": {
      const a = .34;
      return `M${left} ${top} V${a * h} C${-w * .22} ${h * (a + .13)} ${-w * .1} ${h} ${m} ${h} S${w * 1.22} ${h * (a + .13)} ${right} ${h * a} V${top}`;
    }
    case "testTube":
      return `M0 ${top} V${h - m} a${m} ${m} 0 0 0 ${w} 0 V${top}`;
    case "pipette":
      return `M${w * .37} 0 V${h * .36} Q0 ${h * .39} 0 ${h * .44} V${h * .56} Q0 ${h * .61} ${w * .37} ${h * .64} L${m} ${h} L${w * .63} ${h * .64} Q${w} ${h * .61} ${w} ${h * .56} V${h * .44} Q${w} ${h * .39} ${w * .63} ${h * .36} V0`;
    case "burette": return `M0 0 V${.78 * h} L${m} ${h * .89} L${w} ${.78 * h} V0`;
    case "washBottle": case "gasJar":
      return `M${w * .21} ${top} V${h * .14} Q0 ${h * .16} 0 ${h * .24} V${h} H${w} V${h * .24} Q${w} ${h * .16} ${w * .79} ${h * .14} V${top}`;
    case "uTube":
      return `M0 0 V${h - m} a${m} ${m} 0 0 0 ${w} 0 V0 H${w * .78} V${h - m} a${w * .28} ${w * .28} 0 0 1 ${-w * .56} 0 V0 Z`;
    case "beaker": {
      const inset = p.conical ? .16 * w : 0;
      return `M${p.spout === false ? inset : inset - 6} 0 L${inset} 5 L0 ${h - 5} Q0 ${h} 5 ${h} H${w - 5} Q${w} ${h} ${w} ${h - 5} L${w - inset} 0`;
    }
    default: return `M0 0 V${h} H${w} V0`;
  }
}

function Liquid({ p, prefix, level, color }: Props & { level: number; color?: string }) {
  if (!level) return null;
  const w = p.width, h = p.height, span = w + h;
  const y = liquidSurface(p, level);
  const curve = p.meniscus ? Math.min(w * .2, 4) : 0;
  const edge = `M${-span} ${y} H0 Q${w / 2} ${y + 2 * curve} ${w} ${y} h${span}`;
  const area = `${edge} v${span * 2} H${-span} Z`;
  return <g transform={`rotate(${-(p.angle ?? 0)} ${w / 2} ${h / 2})`}>
    {color && <path d={area} stroke="none" fill={color} fillOpacity=".28" />}
    {p.pattern !== "plain" && <path d={area} stroke="none" fill={`url(#${prefix}-${p.pattern ?? "hatch"})`} />}
    <path d={edge} strokeWidth="1.1" />
  </g>;
}

function Scale({ p }: { p: ApparatusPart }) {
  const count = p.ticks ?? 0, w = p.width;
  const h = p.height * (p.kind === "burette" ? .78 : 1);
  if (!count) return null;
  return <g strokeWidth=".8">{Array.from({ length: count + 1 }, (_, i) => {
    const y = h * (.04 + .92 * i / count);
    const x = w - (p.kind === "beaker" && p.conical ? .16 * w * (1 - y / h) : 0);
    const major = i % 5 === 0 || i === count;
    const value = (p.capacity ?? 0) * (p.kind === "burette" ? i : count - i) / count;
    return <g key={i}>
      <path d={`M${x} ${y} h-${Math.min(major ? 10 : 5, w * .45)}`} />
      {p.capacity && major && <text x={x + 3} y={y + 3} fill="black" stroke="none" fontSize="9">{Number(value.toFixed(2))}</text>}
    </g>;
  })}</g>;
}

export function ApparatusVessel({ p, prefix }: Props) {
  const { width: w, height: h, kind } = p;
  const m = w / 2, outline = glass(p), split = kind === "uTube" || (kind === "cell" && p.divider);
  const id = prefix + "-glass";
  const necked = ["roundFlask", "sideFlask", "erlenmeyer", "volumetricFlask"].includes(kind);
  const rim = necked ? (p.neck ?? 30) * w / 100 : kind === "pipette" ? .26 * w : w;
  const bottom = kind === "burette" ? .78 * h : h;
  const cut = kind === "burette" && p.level ? { ...p, height: bottom } : p;
  return <>
    <defs>
      <clipPath id={id}><path d={outline} /></clipPath>
      {split && <clipPath id={id + "-right"}><rect x={m} width={m} height={h} /></clipPath>}
      {split && <clipPath id={id + "-left"}><rect width={m} height={h} /></clipPath>}
    </defs>
    <g clipPath={`url(#${id})`}>
      <g clipPath={split ? `url(#${id}-left)` : undefined}>
        <Liquid p={cut} prefix={prefix} level={p.level ?? 0} color={p.color} />
      </g>
      {split && <g clipPath={`url(#${id}-right)`}>
        <Liquid p={p} prefix={prefix} level={p.rightLevel ?? p.level ?? 0} color={p.rightColor ?? p.color} />
      </g>}
      {p.sediment && <rect y={.89 * h} width={w} height={.11 * h} fill={`url(#${prefix}-dots)`} />}
      {Array.from({ length: p.chips ?? 0 }, (_, i) => <rect key={i} x={m - 2 + ((i % 5) - 2) * w / 10}
        y={h * .91 - 5 * Math.floor(i / 5)} width="4" height="3" fill="white" />)}
    </g>
    <path d={outline} />
    {kind === "uTube" && p.divider && <path d={`M${m} ${h - .22 * w} V${h}`} strokeDasharray="3 2" />}
    {kind === "cell" && p.divider && <path d={`M${m} 0 V${h}`} strokeDasharray="3 2" />}
    {kind === "cylinder" && <path d={`M0 ${h - 4} l-7 4 H${w + 7} l-7 -4`} />}
    {kind === "sideFlask" && <path d={`M${m + (p.reverse ? -rim : rim) / 2} ${.18 * h} L${p.reverse ? 0 : w} ${.28 * h}`} strokeWidth="4" />}
    {(necked || kind === "testTube") && <path d={`M${m - rim / 2 - 2} ${p.capped ? h * .06 : 0} h${rim + 4}`} />}
    {p.capped && <rect x={m - rim / 2} y="0" width={rim} height={.06 * h} fill="black" />}
    {p.marked && <g>
      <path d={`M${m - rim / 2 - 1} ${.23 * h} h${rim + 2}`} />
      {p.capacity && <text x={m + rim / 2 + 4} y={.23 * h + 3} fontSize="10" fill="black" stroke="none">{p.capacity} mL</text>}
    </g>}
    <Scale p={p} />
    {kind === "burette" && <g transform={`translate(${m} ${.79 * h})`}>
      <rect x={-m - 2} y="-3" width={w + 4} height="6" fill="white" />
      <path d={`M${m + 2} 0 h7 m0 -6 v12`} />
      <path d={p.open ? "M0 -3 V3" : "M-3 0 H3"} />
      {p.drop && <path d={`M0 ${.12 * h} q-6 9 0 9 q6 0 0 -9Z`} />}
    </g>}
    {kind === "washBottle" && <g transform={p.reverse ? `translate(${w} 0) scale(-1 1)` : undefined}>
      <path d={`M0 0 H${w * .36} V${h * (p.depth ?? 85) / 100} M${w * .64} ${.25 * h} V0 H${w}`} strokeWidth="3" />
      <rect x={.2 * w} y="3" width={.6 * w} height="6" fill="black" />
    </g>}
  </>;
}
