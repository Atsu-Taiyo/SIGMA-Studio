import type { InkStroke, OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";
import type { Translate } from "@/lib/i18n";
import { inkStrokePoints } from "@/lib/notebook-ink";
import { bookmarksOf } from "@/lib/page-bookmarks";

type Did = "added" | "removed" | "moved" | "sized" | "changed" | "converted";
type Thing = "line" | "tape" | "figure" | "photo" | "graph" | "table" | "text" | "page" | "bookmark" | "mixed";
/** What was done to what. */
export interface Step { did: Did; what: Thing }
export type Direction = "undo" | "redo";

/** Strokes before and after a step. The ones it left alone need not be in it. */
export interface StrokeChange {
  added: readonly InkStroke[];
  removed: readonly InkStroke[];
  changed: readonly { before: InkStroke; after: InkStroke }[];
}

const NAMED: Partial<Record<OverlayShape["type"], Thing>> = { image: "photo", graph2dShape: "graph", graph3dShape: "graph", chartShape: "graph", tableShape: "table", text: "text" };
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
/** Of all of them, or the word for things of several kinds. */
const common = <T extends string>(all: readonly T[], several: T): T => all.every(one => one === all[0]) ? all[0] ?? several : several;

/** What is in only one of two lists, and what has the same name and is not the same. The editor shares what it leaves alone. */
function compare<T extends { id: string }>(before: readonly T[], after: readonly T[]) {
  if (before === after) return { added: [], removed: [], changed: [] };
  const kept = new Set(before), added: T[] = [], changed: { before: T; after: T }[] = [];
  const old = new Map<string, T>(), fresh = after.filter(one => !kept.delete(one));
  for (const one of kept) old.set(one.id, one);
  for (const one of fresh) {
    const was = old.get(one.id);
    old.delete(one.id);
    if (!was) added.push(one); else if (!same(was, one)) changed.push({ before: was, after: one });
  }
  return { added, removed: [...old.values()], changed };
}

function ofStrokes({ added, removed, changed }: StrokeChange): Step | undefined {
  const all = [...added, ...removed, ...changed.map(c => c.after)];
  if (!all.length) return undefined;
  const what = all.every(stroke => stroke.brush === "tape") ? "tape" : "line";
  // What the eraser leaves of a stroke is the stroke itself, shorter, and new ones for its other pieces.
  const cut = changed.some(({ before: a, after: b }) => a.data !== b.data && inkStrokePoints(b).length < inkStrokePoints(a).length);
  if (removed.length || cut || (added.length && changed.length)) return { did: "removed", what };
  if (added.length) return { did: "added", what };
  const moved = changed.every(({ before: a, after: b }) => a.color === b.color && a.width === b.width && a.brush === b.brush && (a.data === b.data || b.pin.type === "free"));
  return { did: moved ? "moved" : "changed", what };
}
/** Of a step which changes nothing but handwriting, as a shared note knows it. */
export const stepOfInk = (change: StrokeChange, direction: Direction) =>
  // What was taken back is known as its opposite.
  ofStrokes(direction === "undo" ? change : { added: change.removed, removed: change.added, changed: change.changed });

const textOf = (node: unknown): string => {
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (!node || typeof node !== "object") return "";
  const { text, tex, children, blocks } = node as Record<string, unknown>;
  return (typeof text === "string" ? text : "") + (typeof tex === "string" ? tex : "") + textOf(children) + textOf(blocks);
};
function ofText(before: string, after: string): Step {
  return { did: after.length > before.length ? "added" : after.length < before.length ? "removed" : "changed", what: "text" };
}

function ofFigures(before: readonly OverlayShape[], after: readonly OverlayShape[]): Step | undefined {
  // The layers of the handwriting are told by their strokes.
  const figures = (shapes: readonly OverlayShape[]) => shapes.filter(shape => shape.type !== "inkLayer" && shape.type !== "group");
  const { added, removed, changed } = compare(figures(before), figures(after));
  const nameOf = (shapes: readonly OverlayShape[]) => {
    // What hangs on another one of them goes with it, such as the names of the axes with their graph.
    const ids = new Set(shapes.map(shape => shape.id)), own = shapes.filter(({ anchor }) => anchor?.type !== "shape" || !ids.has(anchor.shapeId));
    return common(own.map(shape => NAMED[shape.type] ?? "figure"), "figure");
  };
  if (added.length || removed.length) {
    return { did: !removed.length ? "added" : !added.length ? "removed" : "changed", what: nameOf([...added, ...removed]) };
  }
  if (changed.length) {
    const [{ before: a, after: b }] = changed, texts = [textOf(a.props), textOf(b.props)];
    if (changed.length === 1 && texts[0] !== texts[1]) return ofText(texts[0], texts[1]);
    const did = changed.map(({ before: { x, y, ...a }, after: { x: x2, y: y2, ...b } }): Did => {
      const [size, size2] = [a.props, b.props] as { w?: number; h?: number }[];
      if (size.w !== size2.w || size.h !== size2.h) return "sized";
      // What it is held by goes with it.
      return (x !== x2 || y !== y2) && same({ ...a, anchor: 0 }, { ...b, anchor: 0 }) ? "moved" : "changed";
    });
    return { did: did.includes("sized") ? "sized" : common(did, "changed"), what: nameOf(changed.map(c => c.after)) };
  }
  // Put together, taken apart, brought to the front.
  const order = (shapes: readonly OverlayShape[]) => shapes.map(shape => shape.id);
  return same(order(before.filter(shape => shape.type !== "inkLayer")), order(after.filter(shape => shape.type !== "inkLayer"))) ? undefined : { did: "changed", what: "figure" };
}

function ofPages(before: SigmaDocument, after: SigmaDocument): Step | undefined {
  const sheets = (doc: SigmaDocument) => doc.content.filter(block => block.type === "pageSection");
  const old = sheets(before), now = sheets(after), { added, removed, changed } = compare<SigmaBlock>(old, now);
  // A sheet gets a name with the first thing on it. It was there before.
  if (added.length && !(old.length === 0 && added.length === 1 && after.content[0] === added[0])) return { did: removed.length ? "changed" : "added", what: "page" };
  if (removed.length && now.length) return { did: "removed", what: "page" };
  if (changed.length) return { did: "changed", what: "page" };
  return !added.length && !removed.length && old.some((sheet, i) => sheet.id !== now[i].id) ? { did: "moved", what: "page" } : undefined;
}

/** What was done between two states of a note, or nothing when there is no plain word for it. */
export function stepBetween(before: SigmaDocument, after: SigmaDocument): Step | undefined {
  const pages = ofPages(before, after);
  if (pages) return pages;
  const shapes = (doc: SigmaDocument) => doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
  const figures = ofFigures(shapes(before), shapes(after));
  const chunks = compare(before.ink?.chunks ?? [], after.ink?.chunks ?? []);
  const ink = ofStrokes(compare(
    [...chunks.removed, ...chunks.changed.map(c => c.before)].flatMap(chunk => chunk.strokes),
    [...chunks.added, ...chunks.changed.map(c => c.after)].flatMap(chunk => chunk.strokes)));
  const body = compare(before.content.filter(block => block.type !== "pageSection"), after.content.filter(block => block.type !== "pageSection"));
  const moves = (step: Step | undefined) => !step || step.did === "moved";
  // Letters push what stands on them.
  if ((body.added.length || body.removed.length || body.changed.length) && moves(figures) && moves(ink)) {
    const text = (blocks: readonly SigmaBlock[]) => blocks.map(textOf).join("\n");
    return ofText(text([...body.removed, ...body.changed.map(c => c.before)]), text([...body.added, ...body.changed.map(c => c.after)]));
  }
  if (!figures || !ink) {
    if (figures || ink) return figures ?? ink;
    const paper = (doc: SigmaDocument) => ({ ...doc.pageLayout, overlay: undefined });
    if (!same(paper(before), paper(after))) return { did: "changed", what: "page" };
    const more = bookmarksOf(after).length - bookmarksOf(before).length;
    return more ? { did: more > 0 ? "added" : "removed", what: "bookmark" } : undefined;
  }
  // Handwriting becomes a formula, and a held stroke becomes a figure.
  if (ink.did === "removed" && figures.did === "added") return { did: figures.what === "text" ? "converted" : "changed", what: ink.what };
  // What is written on a figure is held by the paper when the figure goes.
  if (ink.did === "moved" && figures.did !== "moved") return figures;
  return { did: ink.did === figures.did ? ink.did : "changed", what: "mixed" };
}

/** Said by the arrows: what comes back, or what is done once more. */
export function stepName(t: Translate<"editor">, direction: Direction, step: Step | undefined): string {
  if (!step) return t(`notebook.steps.${direction}.unknown`);
  const { did, what } = step;
  if (did === "added" && (what === "line" || what === "tape" || what === "text")) return t(`notebook.steps.${direction}.${what}`);
  return t(`notebook.steps.${direction}.${did}`, { what: t(`notebook.steps.things.${what}`) });
}
