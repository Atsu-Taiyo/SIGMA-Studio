import type { ApparatusConnection, ApparatusEndpoint, ApparatusPart, ApparatusPoint } from "@/features/document";

export function apparatusAnchor(p: ApparatusPart, at: ApparatusEndpoint): ApparatusPoint {
  const angle = (p.angle ?? 0) * Math.PI / 180;
  const dx = (at.u - .5) * p.width, dy = (at.v - .5) * p.height;
  return {
    x: p.x + p.width / 2 + dx * Math.cos(angle) - dy * Math.sin(angle),
    y: p.y + p.height / 2 + dx * Math.sin(angle) + dy * Math.cos(angle),
  };
}

export function apparatusRoute(parts: ReadonlyMap<string, ApparatusPart>, link: ApparatusConnection) {
  const a = parts.get(link.from.part), b = parts.get(link.to.part);
  if (!a || !b) return [];
  const start = apparatusAnchor(a, link.from);
  const end = apparatusAnchor(b, link.to);
  const via = link.via ?? (link.kind === "wire" ? [{ x: end.x, y: start.y }] : []);
  return [start, ...via, end];
}

/** Vertical half extent of the rotated box. The fluid surface is horizontal in diagram space. */
export function liquidSurface(p: ApparatusPart, percent: number) {
  const rad = (p.angle ?? 0) * Math.PI / 180;
  const height = p.height * Math.abs(Math.cos(rad)) + p.width * Math.abs(Math.sin(rad));
  return p.height / 2 + (.5 - percent / 100) * height;
}
