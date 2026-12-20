import type { ChemicalBond, ChemicalNode, ChemicalStructureSpec as Spec } from "@/features/document";
import { orientedGroup, orientGroups } from "@/features/chemistry/group-orientation";
import { addAtom, fitNodes, nextKey } from "./structure-edits";

export const seed: Spec = { version: 1, width: 80, height: 80, nodes: [{ key: "start", label: "C", x: 40, y: 40 }], bonds: [] };

export type Point = Pick<ChemicalNode, "x" | "y">;
export type Pen = "single" | "double" | "triple" | NonNullable<ChemicalBond["style"]>;
export type Action = "leftRight" | "upDown" | "rotate" | "tidy";
export type Ring = "benzene" | "five" | "six";

export function paint(b: ChemicalBond, pen: Pen): ChemicalBond {
  const next = { ...b };
  delete next.style;
  if (pen !== "double") delete next.inset;
  next.order = pen === "double" ? 2 : pen === "triple" ? 3 : 1;
  if (pen === "wedge" || pen === "hashed" || pen === "bold") next.style = pen;
  return next;
}

export function endpoint(a: Point, p: Point, free: boolean) {
  if (free) return p;
  const step = Math.PI / 12;
  const angle = Math.round(Math.atan2(p.y - a.y, p.x - a.x) / step) * step;
  const length = Math.max(54, Math.hypot(p.x - a.x, p.y - a.y));
  const dx = length * Math.cos(angle), dy = length * Math.sin(angle);
  // Preserve the 60° cutoff while keeping horizontal and vertical bonds exact.
  return Math.abs(dx) < 1e-6 || Math.abs(dy) < 1e-6
    ? { x: a.x + Math.round(dx), y: a.y + Math.round(dy) }
    : { x: a.x + dx, y: a.y + dy };
}

export function extend(spec: Spec, a: ChemicalNode, point: Point, label: string, pen: Pen, target?: string) {
  if (target) {
    if (target === a.key || spec.bonds.some(b => b.from === a.key && b.to === target || b.to === a.key && b.from === target)) return spec;
    const bond = paint({ key: nextKey(spec, "bond"), from: a.key, to: target, order: 1 }, pen);
    return { ...spec, bonds: [...spec.bonds, bond] };
  }
  const group = orientedGroup(label, a, point);
  const result = addAtom(spec, a, group.label, point);
  if (group.attachment) result.nodes.at(-1)!.attachment = group.attachment;
  result.bonds[result.bonds.length - 1] = paint(result.bonds.at(-1)!, pen);
  return orientGroups(fitNodes(result));
}

export function transform(spec: Spec, keys: string[], action: Action | Point): Spec {
  const nodes = spec.nodes.filter(n => keys.includes(n.key));
  if (!nodes.length) return spec;
  const x = nodes.reduce((s, n) => s + n.x, 0) / nodes.length;
  const y = nodes.reduce((s, n) => s + n.y, 0) / nodes.length;
  return orientGroups(fitNodes({ ...spec, nodes: spec.nodes.map(n => {
    if (!keys.includes(n.key)) return n;
    if (typeof action !== "string") return { ...n, x: n.x + action.x, y: n.y + action.y };
    if (action === "rotate") return { ...n, x: x - (n.y - y), y: y + n.x - x };
    if (action === "tidy") return { ...n, x: Math.round(n.x / 18) * 18, y: Math.round(n.y / 18) * 18 };
    return action === "leftRight" ? { ...n, x: 2 * x - n.x } : { ...n, y: 2 * y - n.y };
  }), bonds: spec.bonds.map(b => b.inset && (action === "leftRight" || action === "upDown") &&
    keys.includes(b.from) && keys.includes(b.to) ? { ...b, inset: b.inset === "left" ? "right" : "left" } : b) }));
}

export function paste(spec: Spec, fragment: Pick<Spec, "nodes" | "bonds">) {
  const result = { ...spec, nodes: [...spec.nodes], bonds: [...spec.bonds] };
  const map = new Map<string, string>();
  const dx = Math.max(...spec.nodes.map(n => n.x)) + 80 - Math.min(...fragment.nodes.map(n => n.x));
  for (const n of fragment.nodes) {
    const key = nextKey(result, "atom");
    map.set(n.key, key);
    result.nodes.push({ ...n, key, x: n.x + dx });
  }
  for (const b of fragment.bonds) {
    const from = map.get(b.from), to = map.get(b.to);
    if (from && to) result.bonds.push({ ...b, key: nextKey(result, "bond"), from, to });
  }
  return fitNodes(result);
}

export function ringAt(spec: Spec, selected: string | null, kind: Ring) {
  const edge = spec.bonds.find(b => b.key === selected);
  const anchor = spec.nodes.find(n => n.key === (edge?.from ?? selected));
  const second = spec.nodes.find(n => n.key === edge?.to);
  const result = { ...spec, nodes: [...spec.nodes], bonds: [...spec.bonds] };
  if (anchor && spec.nodes.length === 1 && anchor.label === "C") {
    result.nodes[0] = { ...anchor, label: kind === "benzene" ? "CH" : "CH2" };
  }
  const count = kind === "five" ? 5 : 6;
  const start = anchor ?? { x: Math.max(...spec.nodes.map(n => n.x)) + 80, y: 90 };
  // At 60px the CH₂ labels hide vertical OH branches on adjacent vertices.
  const length = second ? Math.hypot(second.x - start.x, second.y - start.y) : kind === "benzene" ? 60 : 104;
  const angle = second ? Math.atan2(second.y - start.y, second.x - start.x) : -Math.PI / 2 + Math.PI / count;
  const vertices: string[] = [];
  let { x, y } = start;
  for (let i = 0; i < count; i++) {
    const existing = i === 0 ? anchor : i === 1 ? second : undefined;
    const key = existing?.key ?? nextKey(result, "atom");
    if (!existing) result.nodes.push({ key, x, y, label: kind === "benzene" ? "CH" : "CH2" });
    vertices.push(key);
    x += length * Math.cos(angle + i * 2 * Math.PI / count);
    y += length * Math.sin(angle + i * 2 * Math.PI / count);
  }
  for (let i = edge ? 1 : 0; i < count; i++) {
    const double = kind === "benzene" && i % 2 === (edge?.order === 1 ? 1 : 0);
    result.bonds.push({ key: nextKey(result, "bond"), from: vertices[i], to: vertices[(i + 1) % count],
      order: double ? 2 : 1, ...(double && { inset: "right" as const }) });
  }
  return fitNodes(result);
}

export function nearSegment(p: Point, a: Point, b: Point, gap: number) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) < gap;
}
