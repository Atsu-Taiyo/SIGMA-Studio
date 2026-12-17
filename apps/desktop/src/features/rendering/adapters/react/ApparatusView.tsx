import { memo, useId } from "react";
import { TEX_BODY_FONT_FAMILY, type ApparatusPart, type ApparatusSpec } from "@/features/document";
import { apparatusRoute } from "../apparatus-geometry";
import { ApparatusVessel } from "./ApparatusVessels";

function SymbolText({ x, y, value }: { x: number; y: number; value: string }) {
  return <text x={x} y={y} textAnchor="middle" fontSize="13" stroke="none" fill="black">{value}</text>;
}

/** Show the band in front of the glass, with a pad gripping each side. */
function Grip({ part, x, y }: { part: ApparatusPart; x: number; y: number }) {
  const half = part.width / 2;
  return <g data-apparatus-grip={part.key} transform={`translate(${x} ${y}) rotate(${part.angle ?? 0})`} fill="white">
    <rect x={-half} y="-3" width={part.width} height="6" />
    <rect x={-half - 2} y="-5" width="3.5" height="10" rx="1" />
    <rect x={half - 2} y="-5" width="3.5" height="10" rx="1" />
  </g>;
}

function Instrument({ p, prefix, attached }: { p: ApparatusPart; prefix: string; attached: boolean }) {
  const { width: w, height: h } = p;
  const m = w / 2, mid = h / 2;
  const flip = p.reverse ? `translate(${w} 0) scale(-1 1)` : undefined;
  switch (p.kind) {
    case "stand": {
      const y = h * (p.clamp ?? 35) / 100;
      return <g transform={flip}>
        <rect x="9" width="5" height={h - 7} fill="white" />
        <rect y={h - 7} width={w} height="7" fill="white" />
        {/* A connected arm continues to the grip on the other instrument. */}
        <path d={`M12 ${y} H${attached ? w : w - 23}`} strokeWidth="6" />
        <path d={`M12 ${y} H${attached ? w : w - 23}`} stroke="white" strokeWidth="3" />
        {!attached && <g transform={`translate(${w - 23} ${y})`} fill="white">
          <path d="M0 -4 L8 -10 H21 a2 2 0 0 1 0 4 H9 L2 0 L9 6 H21 a2 2 0 0 1 0 4 H8 L0 4 Z" />
          <rect x="-5" y="-6" width="8" height="12" rx="1" />
        </g>}
        <rect x="5" y={y - 6} width="13" height="12" fill="white" />
        <circle cx="11.5" cy={y} r="2.5" />
      </g>;
    }
    case "electrode": return <>
      <rect width={w} height={h} fill={p.material ? "white" : "black"} />
      {p.material && <SymbolText x={m} y={17} value={p.material} />}
      {p.deposit && <rect y={h * .55} width={w} height={h * .45} fill={`url(#${prefix}-dots)`} />}
      {Array.from({ length: p.bubbles ?? 0 }, (_, i) =>
        <circle key={i} cx={p.reverse ? -6 - i % 2 * 4 : w + 6 + i % 2 * 4}
          cy={h * (.94 - .48 * i / (p.bubbles ?? 1))} r="2.2" fill="white" strokeWidth="1" />)}
    </>;
    case "source": return <>
      <rect width={w} height={h} fill="white" />
      <SymbolText x={12} y={mid + 4} value={p.reverse ? "−" : "+"} />
      <SymbolText x={w - 12} y={mid + 4} value={p.reverse ? "+" : "−"} />
      <SymbolText x={m} y={mid + 4} value={p.reading ?? "DC"} />
    </>;
    case "meter": return <>
      <ellipse cx={m} cy={mid} rx={m} ry={mid} fill="white" />
      <SymbolText x={m} y={mid + 4} value={p.voltmeter ? "V" : "A"} />
      {p.reading && <SymbolText x={m} y={-5} value={p.reading} />}
    </>;
    case "burner": {
      const y = h * .46;
      const f = (p.flame ?? 85) * y / 100;
      return <>
        <path d={`M0 ${h} l4 -6 H${w - 4} L${w} ${h} Z M${m - 5} ${h - 6} V${y} h10 V${h - 6} M${m + 5} ${h - 15} l12 -6`} fill="white" />
        <rect x={m - 7} y={h - 24} width="14" height="9" fill="white" />
        {f > 0 && <path d={`M${m} ${y} q${-m} ${-f * .15} 0 ${-f} q${m} ${f * .85} 0 ${f} Z m-4 -2 l4 ${-.4 * f} l4 ${.4 * f}`} />}
      </>;
    }
    case "thermometer": {
      const level = h * (.9 - .84 * ((p.temperature ?? 20) + 20) / 220);
      return <>
        <rect x={m - 3} width="6" height={h - 4} rx="3" fill="white" />
        <path d={`M${m} ${h - 4} V${level}`} strokeWidth="2" />
        <circle cx={m} cy={h - 5} r="4" fill="black" />
        {Array.from({ length: p.ticks ?? 10 }, (_, i) =>
          <path key={i} d={`M${m - 3} ${.06 * h + .84 * h * i / (p.ticks ?? 10)} h4`} strokeWidth=".8" />)}
        {p.temperature !== undefined && <SymbolText x={m + 26} y={level + 4} value={p.temperature + " °C"} />}
      </>;
    }
    case "condenser":
      return <>
        <rect x={w * .08} y={h * .2} width={w * .84} height={h * .6} rx="4" fill="white" />
        <path d={`M0 ${mid - 3} H${w} v6 H0 Z M${w * .17} ${h * .2} V0 h-6 V${h * .2} M${w * .83} ${h * .8} V${h} h6 V${h * .8}`} fill="white" />
        <g transform={flip}>
          <path d={`M${w * .73} ${h * .67} h${-w * .46} l6 -3 m-6 3 l6 3`} />
        </g>
      </>;
    case "stopper":
      return <>
        <path d={`M0 0 H${w} L${w * .84} ${h} H${w * .16}Z`} fill="black" />
        {Array.from({ length: p.holes ?? 1 }, (_, i) => <path key={i} stroke="white" strokeWidth="3"
          d={`M${w * (i + 1) / ((p.holes ?? 1) + 1)} 0 V${h}`} />)}
      </>;
    case "saltBridge": {
      const d = `M5 ${h} V10 Q5 5 10 5 H${w - 10} Q${w - 5} 5 ${w - 5} 10 V${h * (p.depth ?? 100) / 100}`;
      return <><path d={d} strokeWidth="9" /><path d={d} stroke="white" strokeWidth="6" /></>;
    }
    default: return <ApparatusVessel p={p} prefix={prefix} />;
  }
}

interface Props { spec: ApparatusSpec; width: number; height: number }

/** No editor dependencies or event handlers. Also used for PDF and the TeX artwork. */
export const ApparatusView = memo(function ApparatusView({ spec, width, height }: Props) {
  const instance = useId().replace(/[^a-z0-9_-]/giu, "");
  const parts = new Map(spec.parts.map(p => [p.key, p]));
  const attached = new Set(spec.connections.flatMap(c => c.kind === "clamp" ? [c.from.part, c.to.part] : []));
  return <svg className="apparatus-svg" width={width} height={height} style={{ width, height, display: "block" }}
    viewBox={`0 0 ${spec.width} ${spec.height}`} preserveAspectRatio="xMidYMid meet"
    fontFamily={TEX_BODY_FONT_FAMILY} fontWeight="normal" stroke="black" fill="none"
    strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round">
    {spec.parts.map((p, i) => {
      // Separately serialized SVGs may share a React root id. Only identical clips may share a reference.
      const prefix = ["app", instance, i, p.kind, p.width, p.height, p.neck ?? 30, +!!p.capped,
        +!!p.conical, +(p.spout !== false)].join("-").replaceAll(".", "_");
      return <g key={p.key} data-apparatus-part={p.key} transform={`translate(${p.x} ${p.y})`}>
        <defs>
          <pattern id={prefix + "-hatch"} width="8" height="8" patternUnits="userSpaceOnUse">
            <path d="M0 8 L8 0" strokeWidth=".65" />
          </pattern>
          <pattern id={prefix + "-dots"} width="6" height="6" patternUnits="userSpaceOnUse">
            <circle cx="3" cy="3" r=".9" fill="black" stroke="none" />
          </pattern>
        </defs>
        <g transform={`rotate(${p.angle ?? 0} ${p.width / 2} ${p.height / 2})`}>
          <Instrument p={p} prefix={prefix} attached={attached.has(p.key)} />
        </g>
      </g>;
    })}
    {spec.connections.map(link => {
      const route = apparatusRoute(parts, link);
      const points = route.map(p => `${p.x},${p.y}`).join(" ");
      const a = route[0], b = route.at(-1);
      const thick = link.kind !== "wire";
      const from = parts.get(link.from.part), to = parts.get(link.to.part);
      return <g key={link.key} data-apparatus-link={link.key}>
        <polyline points={points} strokeWidth={thick ? 6 : 1.8} strokeLinecap={link.kind === "clamp" ? "butt" : undefined} />
        {thick && <polyline points={points} stroke="white" strokeWidth="3" />}
        {link.kind === "clamp" && from?.kind === "stand" && to && to.kind !== "stand" && b && <Grip part={to} {...b} />}
        {link.kind === "clamp" && to?.kind === "stand" && from && from.kind !== "stand" && a && <Grip part={from} {...a} />}
        {link.label && a && b && <SymbolText x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 5} value={link.label} />}
      </g>;
    })}
    {spec.parts.map(p => p.label && <SymbolText key={p.key} x={p.x + p.width / 2 + (p.labelOffset?.x ?? 0)}
      y={p.y + p.height / 2 + (p.labelOffset?.y ?? (p.height / 2 + 17))} value={p.label} />)}
  </svg>;
});
