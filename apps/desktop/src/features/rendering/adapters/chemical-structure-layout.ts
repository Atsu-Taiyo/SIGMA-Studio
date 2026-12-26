import type { ChemicalNode, ChemicalStructureSpec } from "@/features/document";
import { uprightMathWidthEm } from "./math-metrics";

// Model pixels, before the SVG viewport scales the entire drawing.
const FONT = 24;
const SMALL = 16;
const DOT_RADIUS = 2.2;
const GAP = 3;

interface Box { left: number; top: number; right: number; bottom: number }
interface Label { x: number; y: number; text: string; size: number; width: number; italic?: boolean }
interface Stroke { strokeWidth?: number; x1: number; y1: number; x2: number; y2: number }

export function chargeText(value: number) {
  return (Math.abs(value) === 1 ? "" : Math.abs(value)) + (value < 0 ? "−" : "+");
}

export function atomLabel(node: ChemicalNode) {
  const runs = (node.label.match(/\d+|\D+/gu) ?? []).map(text => {
    const sub = /\d/u.test(text);
    const size = sub ? SMALL : FONT;
    return { text, size, width: size * uprightMathWidthEm(text), y: node.y + (sub ? 13 : 8) };
  });
  // Place the attachment element, not the centre of the entire group, on the bond axis.
  const elements = Array.from(node.label.matchAll(/[A-Z][a-z]?/gu));
  // The trailing H₂ in HOCH₂ belongs to C; its hydrogens are not the anchor.
  const element = node.attachment === "last" ? elements.at(node.label === "HOCH2" ? -2 : -1) : elements[0];
  const prefix = node.label.slice(0, element?.index ?? 0);
  const offset = prefix.split(/(\d+)/u).reduce((sum, text, i) =>
    sum + uprightMathWidthEm(text) * (i % 2 ? SMALL : FONT), 0);
  const left = node.x - offset - uprightMathWidthEm(element?.[0] ?? node.label) * FONT / 2;
  let right = left;
  const labels = runs.map(run => {
    const x = right;
    right += run.width;
    return { ...run, x };
  });
  const box = { left, top: node.y - 9, right, bottom: node.y + (runs.some(run => run.size === SMALL) ? 14 : 9) };
  return { labels, box };
}

// Exit distance from the padded label rectangle along the bond. Include the
// actual parallel stroke offset so even oblique triple bonds clear both letters.
function trim(box: Box | undefined, x: number, y: number, dx: number, dy: number) {
  if (!box) return 0;
  const tx = dx === 0 ? Infinity : ((dx > 0 ? box.right + GAP : box.left - GAP) - x) / dx;
  const ty = dy === 0 ? Infinity : ((dy > 0 ? box.bottom + GAP : box.top - GAP) - y) / dy;
  return Math.max(0, Math.min(tx, ty));
}

/** The selection targets and the rendered dots must follow the same label edges. */
export function electronPosition(node: ChemicalNode, box: Box, side: keyof NonNullable<ChemicalNode["electrons"]>) {
  const horizontal = side === "left" || side === "right";
  const x = horizontal ? (side === "left" ? box.left - 8 : box.right + 8) : (box.left + box.right) / 2;
  const y = horizontal ? node.y : (side === "top" ? box.top - 7 : box.bottom + 7);
  return { horizontal, x, y };
}

export function chemicalStructureLayout(spec: ChemicalStructureSpec) {
  const labels: Label[] = [];
  const charges: (Label & { key: string })[] = [];
  const bondTargets = new Map<string, { start: number; width: number }>();
  const wedges: string[] = [];
  const lines: Stroke[] = [];
  const dots: { x: number; y: number; r: number }[] = [];
  const nodes = new Map<string, { node: ChemicalNode; box?: Box }>();
  const bounds = { left: 0, top: 0, right: spec.width, bottom: spec.height };
  function include(x: number, y: number, pad = 2) {
    bounds.left = Math.min(bounds.left, x - pad);
    bounds.top = Math.min(bounds.top, y - pad);
    bounds.right = Math.max(bounds.right, x + pad);
    bounds.bottom = Math.max(bounds.bottom, y + pad);
  }
  function line(x1: number, y1: number, x2: number, y2: number) {
    lines.push({ x1, y1, x2, y2 });
    include(x1, y1);
    include(x2, y2);
  }
  function label(text: string, x: number, y: number, centered = false, size = SMALL, italic = false) {
    const width = uprightMathWidthEm(text) * size;
    const run = { text, x: centered ? x - width / 2 : x, y, size, width, italic };
    labels.push(run);
    return run;
  }

  for (const node of spec.nodes) {
    const { box, labels: runs } = atomLabel(node);
    labels.push(...runs);
    nodes.set(node.key, { node, box: node.label ? box : undefined });
    // Keep the superscript tucked against the last glyph. Only a pair on the
    // right puts an upper dot in that space. A single dot is on the midline.
    if (node.charge) charges.push({ key: node.key, ...label(chargeText(node.charge), box.right, node.y - (node.electrons?.right === 2 ? 10 : 5)) });
    if (!node.electrons) continue;
    for (const side of ["left", "right", "top", "bottom"] as const) {
      const count = node.electrons[side];
      if (!count) continue;
      const { horizontal, x, y } = electronPosition(node, box, side);
      for (const delta of count === 1 ? [0] : [-4, 4]) {
        const dot = { x: x + (horizontal ? 0 : delta), y: y + (horizontal ? delta : 0), r: DOT_RADIUS };
        dots.push(dot);
        include(dot.x, dot.y, dot.r + 1);
      }
    }
  }

  for (const bond of spec.bonds) {
    const a = nodes.get(bond.from)!;
    const b = nodes.get(bond.to)!;
    const distance = Math.hypot(b.node.x - a.node.x, b.node.y - a.node.y);
    if (!distance) continue;
    const dx = (b.node.x - a.node.x) / distance;
    const dy = (b.node.y - a.node.y) / distance;
    // Hit the visible segment, even when a long group covers the centre of the bond.
    const startTrim = trim(a.box, a.node.x, a.node.y, dx, dy);
    const endTrim = trim(b.box, b.node.x, b.node.y, -dx, -dy);
    if (distance > startTrim + endTrim) bondTargets.set(bond.key, { start: startTrim, width: distance - startTrim - endTrim });
    // In screen coordinates (-dy, dx) points right when looking along the bond.
    const offsets = bond.inset ? [0, bond.inset === "right" ? 7 : -7]
      : bond.order === 3 ? [-5, 0, 5] : bond.order === 2 ? [-3, 3] : [0];
    for (const offset of offsets) {
      const x = a.node.x - dy * offset;
      const y = a.node.y + dx * offset;
      const endX = b.node.x - dy * offset;
      const endY = b.node.y + dx * offset;
      const inset = bond.inset && offset ? 6 : 0;
      const start = Math.max(inset, trim(a.box, x, y, dx, dy));
      const end = Math.max(inset, trim(b.box, endX, endY, -dx, -dy));
      const span = distance - start - end;
      if (span <= 0) continue;
      const x1 = x + dx * start, y1 = y + dy * start;
      const x2 = endX - dx * end, y2 = endY - dy * end;
      if (bond.order !== 1 || !bond.style) {
        line(x1, y1, x2, y2);
        continue;
      }
      include(x1, y1, 3);
      include(x2, y2, 6);
      if (bond.style === "bold") {
        lines.push({ x1, y1, x2, y2, strokeWidth: 5 });
      } else if (bond.style === "wedge") {
        wedges.push([x1, y1, x2 - dy * 5, y2 + dx * 5, x2 + dy * 5, y2 - dx * 5].join(" "));
      } else {
        const count = Math.max(2, Math.min(80, Math.round(span / 5)));
        for (let i = 0; i <= count; i++) {
          const t = i / count, radius = 0.4 + 4 * t;
          const cx = x1 + dx * span * t, cy = y1 + dy * span * t;
          line(cx - dy * radius, cy + dx * radius, cx + dy * radius, cy - dx * radius);
        }
      }
    }
  }

  for (const bracket of spec.brackets ?? []) {
    const { x, y, width, height } = bracket;
    const hook = Math.min(9, width / 4);
    for (const side of [x, x + width]) {
      line(side, y, side, y + height);
      const tip = side === x ? side + hook : side - hook;
      line(side, y, tip, y);
      line(side, y + height, tip, y + height);
    }
    if (bracket.kind === "ion") charges.push({ key: bracket.key, ...label(chargeText(bracket.charge), x + width + 4, y + 8) });
    else label(bracket.repeat, x + width + 4, y + height + 12, false, SMALL, true);
  }
  for (const plus of spec.pluses ?? []) label("+", plus.x, plus.y + 6, true, FONT);
  for (const { x, y, endX, kind, above, below } of spec.arrows ?? []) {
    const head = Math.sign(endX - x) * Math.min(10, Math.abs(endX - x) / 3);
    if (kind === "equilibrium") {
      line(x, y - 4, endX, y - 4);
      line(endX, y - 4, endX - head, y - 11);
      line(endX, y + 4, x, y + 4);
      line(x, y + 4, x + head, y + 11);
    } else {
      line(x, y, endX, y);
      line(endX, y, endX - head, y - 6);
      line(endX, y, endX - head, y + 6);
    }
    if (above) label(above, (x + endX) / 2, y - 16, true);
    if (below) label(below, (x + endX) / 2, y + 29, true);
  }
  // A label or outside charge can extend beyond the nominal canvas.
  for (const run of labels) {
    include(run.x, run.y - run.size);
    include(run.x + run.width, run.y + run.size * 0.3);
  }
  const viewBox = [bounds.left, bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top].join(" ");
  return { viewBox, labels, lines, dots, wedges, charges, bondTargets };
}
