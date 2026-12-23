/**
 * The arc of tools which opens beside the tip of the pencil when it is squeezed (or double-tapped, if chosen).
 * What it shows follows from the tool in hand (`tool-state.ts`) and the inks (`ink-preferences.ts`); it keeps
 * nothing of its own except whether it is open. Everything here is plain geometry, without React or the page.
 */
import { barOf, isWriteKind, type BarTool, type Hand } from "./tool-state";

export interface Point { x: number; y: number }
export interface Bounds { left: number; top: number; right: number; bottom: number }

/** "Write" (with the kind in hand, or the last one), the eraser and the lasso. Figures and text stay on the bar. */
const CORE_TOOLS = ["write", "eraser", "lasso"] as const satisfies readonly BarTool[];
export type PaletteItem = "undo" | "redo" | BarTool | "width" | "color";
/** The items with a second arc outside of them, which holds what can be chosen for them. */
export type OuterArc = Exclude<PaletteItem, "undo" | "redo" | "text">;
export const opens = (item: PaletteItem): item is OuterArc => item !== "undo" && item !== "redo" && item !== "text";

/**
 * From the end near the hand to the far end: undo and redo, the tools, then the width and the color of the tool in
 * hand. A tool in hand which is not one of the three takes the place after them, so the tool in hand is always on
 * the arc.
 */
export function paletteItems(hand: Hand): PaletteItem[] {
  const tools: BarTool[] = [...CORE_TOOLS];
  if (!tools.includes(barOf(hand))) tools.push(barOf(hand));
  const ink = isWriteKind(hand) || hand === "shape";
  return ["undo", "redo", ...tools, ...(ink ? ["width", "color"] as const : [])];
}

export const ARC = {
  /** From the tip to the middle of the buttons. The tip stays free, and every button is a short move away. */
  radius: 124,
  /** Between the middles of two buttons along the arc. A button is 44 wide. */
  step: 48,
  /** The second arc, for colors and widths. */
  outer: 56,
  /** Half of a button and a little room, kept inside the screen. */
  margin: 30,
  /** A hovering tip this close to a button makes it larger. */
  near: 30,
} as const;

export interface ArcLayout {
  center: Point;
  /** Of each item, in radians. The y axis points down, so angles turn clockwise. */
  angles: number[];
  /** +1 when the items follow each other clockwise. */
  turn: 1 | -1;
  radius: number;
}

const at = (center: Point, radius: number, angle: number): Point =>
  ({ x: center.x + radius * Math.cos(angle), y: center.y + radius * Math.sin(angle) });
const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

/** Where each item of the arc and of an outer arc lies. */
export function itemPoints(layout: ArcLayout): Point[] {
  return layout.angles.map(angle => at(layout.center, layout.radius, angle));
}
/** How far a point is outside of the screen, with the room of a button around it. */
const outside = (p: Point, b: Bounds) => Math.max(0, b.left + ARC.margin - p.x, p.x - b.right + ARC.margin) + Math.max(0, b.top + ARC.margin - p.y, p.y - b.bottom + ARC.margin);
/** The outer arc turns by steps of this size to stay on the screen. */
const SLIDE = Math.PI / 60;
/**
 * The outer arc opens around the angle of its item, `count` places along the same turn. Where that would leave the
 * screen (`bounds`) it slides along its circle, no further than it has to, toward the middle of the arc if it can.
 */
export function outerAngles(layout: ArcLayout, index: number, count: number, bounds?: Bounds): number[] {
  const { angles, center, turn } = layout, radius = layout.radius + ARC.outer, step = ARC.step / radius;
  const around = (middle: number) => Array.from({ length: count }, (_, i) => middle + turn * step * (i - (count - 1) / 2));
  const natural = around(angles[index]);
  if (!bounds) return natural;
  const out = (list: number[]) => list.reduce((sum, angle) => sum + outside(at(center, radius, angle), bounds), 0);
  let best = natural, least = out(natural);
  const inward = index > (angles.length - 1) / 2 ? -turn : turn;
  for (let k = 1; least > 1e-6 && k * SLIDE <= Math.PI; k++) for (const sign of [inward, -inward]) {
    const next = around(angles[index] + sign * k * SLIDE), left = out(next);
    if (left < least - 1e-6) { best = next; least = left; }
  }
  return best;
}
export function outerPoints(layout: ArcLayout, index: number, count: number, bounds?: Bounds): Point[] {
  return outerAngles(layout, index, count, bounds).map(angle => at(layout.center, layout.radius + ARC.outer, angle));
}

/**
 * The direction from the tip to the hand. The cap of the pencil points toward the hand (UIKit and Pointer Events
 * both give 0 for a cap to the right, turning clockwise). Without it, the hand is taken to be below and to the
 * side the person writes with.
 */
export function handDirection(azimuth: number | undefined, leftHanded = false): Point {
  if (azimuth !== undefined && Number.isFinite(azimuth)) return { x: Math.cos(azimuth), y: Math.sin(azimuth) };
  const side = leftHanded ? -1 : 1;
  return { x: side * Math.SQRT1_2, y: Math.SQRT1_2 };
}

/**
 * Puts the arc around the tip, opening away from the hand. Near an edge or a corner it turns, and only moves
 * away from the tip when turning is not enough: every button, and the outer arcs, stay on the screen.
 * `outer` lists the items which open a second arc, with how many entries.
 */
export function placeArc(options: { tip: Point; hand: Point; count: number; bounds: Bounds; outer?: { index: number; count: number }[] }): ArcLayout {
  const { tip, hand, count, bounds, outer = [] } = options;
  const handAngle = Math.atan2(hand.y, hand.x);
  // The items run from the side of the hand around the far side. A left hand mirrors the order.
  const turn: 1 | -1 = hand.x < 0 ? -1 : 1;
  const span = ARC.step * (count - 1) / ARC.radius;
  const inner = { left: bounds.left + ARC.margin, top: bounds.top + ARC.margin, right: bounds.right - ARC.margin, bottom: bounds.bottom - ARC.margin };
  let best: { layout: ArcLayout; score: number } | undefined;
  for (let k = 0; k <= 12; k++) for (const sign of k ? [1, -1] : [1]) {
    const offset = sign * k * Math.PI / 12;
    const middle = handAngle + Math.PI + offset;
    const angles = Array.from({ length: count }, (_, i) => middle + turn * (i * span / Math.max(1, count - 1) - span / 2));
    const relative = { center: { x: 0, y: 0 }, angles, turn, radius: ARC.radius };
    const points = [...itemPoints(relative), ...outer.flatMap(o => outerPoints(relative, o.index, o.count))];
    // The smallest move of the middle which brings every point inside.
    const shift = (low: number, high: number, min: number, max: number) =>
      high - low > max - min ? (min + max) / 2 - (low + high) / 2 : low < min ? min - low : high > max ? max - high : 0;
    const xs = points.map(p => p.x + tip.x), ys = points.map(p => p.y + tip.y);
    const dx = shift(Math.min(...xs), Math.max(...xs), inner.left, inner.right);
    const dy = shift(Math.min(...ys), Math.max(...ys), inner.top, inner.bottom);
    // A turned arc is better than one away from the tip, but a button may not come under the hand or the tip.
    const covered = angles.filter(a => Math.abs(wrap(a - handAngle)) < Math.PI / 6).length;
    const onTip = points.filter(p => Math.hypot(p.x + dx, p.y + dy) < ARC.step).length;
    const score = Math.hypot(dx, dy) * 2 + Math.abs(offset) * 60 + covered * 250 + onTip * 1000;
    if (!best || score < best.score - 1e-6)
      best = { score, layout: { center: { x: tip.x + dx, y: tip.y + dy }, angles, turn, radius: ARC.radius } };
  }
  return best!.layout;
}

/** The button the hovering tip is over, if any. Hovering never chooses. */
export function nearestItem(points: readonly Point[], tip: Point | undefined): number {
  if (!tip) return -1;
  let found = -1, closest: number = ARC.near;
  points.forEach((p, i) => {
    const distance = Math.hypot(p.x - tip.x, p.y - tip.y);
    if (distance < closest) { closest = distance; found = i; }
  });
  return found;
}

/** The tip has to rest this long on a button before it opens. From then on the next button opens at once. */
export const DWELL_MS = 250;
/** The way of the tip is read again each time it has gone this far. */
const WAY_PX = 4;
/** The share of a way which has to lead outward before it is taken to lead to the outer arc. */
const OUTWARD = .3;
/** The hovering tip. `on` is the button in effect: its name is shown, and what it opens is open. */
export interface HoverState {
  on?: PaletteItem;
  /** The button under the tip, and since when. */
  rest?: { item: PaletteItem; since: number };
  from?: Point;
  outward?: boolean;
}
/**
 * What the hovering tip opens. `item` is the item of the arc under the tip, unless an entry of the outer arc is nearer;
 * without `tip` the pencil is on the glass or has gone. What is open stays open until the tip is on another button: the
 * way to an entry at the side of the outer arc crosses the button beside its own, so a tip which moves outward there is
 * on its way, however slowly it goes, and opens that button only when it stops on it.
 */
export function hoverStep(state: HoverState, { tip, item, center, time }: { tip?: Point; item?: PaletteItem; center: Point; time: number }): HoverState {
  const { on } = state;
  if (!tip) return { on };
  const away = (p: Point) => Math.hypot(p.x - center.x, p.y - center.y);
  let from = state.from ?? tip, outward = state.outward ?? false;
  const way = Math.hypot(tip.x - from.x, tip.y - from.y), goes = way >= WAY_PX;
  if (goes) { outward = away(tip) - away(from) > OUTWARD * way; from = tip; }
  if (!item) return { on, from, outward };
  // The way outward begins on a button. A tip which comes from the middle is not on it.
  const leaves = on !== undefined && outward && away(tip) > ARC.radius - ARC.step / 4;
  const rest = state.rest?.item === item && !(leaves && goes) ? state.rest : { item, since: time };
  const opened = item !== on && (time - rest.since >= DWELL_MS || (on !== undefined && !leaves));
  return { on: opened ? item : on, rest, from, outward };
}

/** An SVG path along the arc from the first item to the last. Its round ends hold the buttons at the ends. */
export function arcPath(center: Point, radius: number, angles: readonly number[], turn: 1 | -1): string {
  const start = angles[0], end = angles[angles.length - 1];
  const a = at(center, radius, start), b = at(center, radius, end);
  const large = Math.abs(end - start) > Math.PI ? 1 : 0;
  const r = (n: number) => Math.round(n * 10) / 10;
  return `M${r(a.x)},${r(a.y)} A${radius},${radius} 0 ${large} ${turn > 0 ? 1 : 0} ${r(b.x)},${r(b.y)}`;
}

/**
 * What a squeeze does to the palette. It opens as the squeeze begins, so that it is there at once, and the end of
 * the same squeeze leaves it. A squeeze is one quick gesture (Human Interface Guidelines, Squeeze): holding it to
 * choose would tire the hand, so nothing is chosen by letting go. A second squeeze closes it. A squeeze whose
 * beginning never came acts at its end, and one which the system cancelled takes back what it opened.
 */
export interface SqueezeState { open: boolean; held?: "opened" | "closed" }
export type SqueezePhase = "began" | "changed" | "ended" | "cancelled";
export function squeezeStep(state: SqueezeState, phase: SqueezePhase | undefined): SqueezeState {
  switch (phase) {
    case "began": return state.open ? { open: false, held: "closed" } : { open: true, held: "opened" };
    case "changed": return state;
    case "cancelled": return state.held === "opened" ? { open: false } : { open: state.open };
    case "ended": return state.held ? { open: state.open } : { open: !state.open };
    // A double tap has no phases.
    default: return { open: !state.open };
  }
}
