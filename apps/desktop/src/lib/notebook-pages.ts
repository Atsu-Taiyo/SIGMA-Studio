import { createId } from "./id";
import type { InkPin, OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";
import { followIdReferences } from "@/features/document/model/id-references";
import { isPageSection, sectionsOf, type SectionRun } from "@/features/document/model/page-section";
import { requiredSigmaDocVersion } from "@/features/document/model/version";
import { getShapeBounds, isInk, moveShape, type InkLine } from "@/features/drawing";
import { addInkStrokes, allInkStrokes, inkOwners, inkShapes, mapInkStrokes, withBodyShapes, withInkShapes } from "@/lib/notebook-ink";
import { appendSheet, mergeSheet, notebookSections, removeSheet as removeSection, settleNotebookSections } from "@/lib/notebook";
import { renumberPages } from "@/lib/notebook-page-numbers";

/*
 * Pages as they lie on the screen. `lib/notebook.ts` changes the sections of a note without a layout. Figures and
 * strokes which hang on nothing know only where they lie, so what is done to a page also needs to be told where the
 * pages are (`SheetPlaces`).
 */

/** Text starts this far inside the margins, and from above as well at the start of each sheet. */
export const TEXT_INSET_PX = 2;

/** Where the sheets are drawn: the first page of each section, the number of pages, and the height from one page to the next. */
export interface SheetPlaces {
  pages: ReadonlyMap<string, number>; count: number; stride: number;
  /** Where a figure is drawn. One that hangs on text goes with it, and its own `x` and `y` are only written when it is edited. */
  drawn?: (shapeId: string) => { x: number; y: number } | undefined;
}

/** How many pages each sheet has. Nothing is known while the paper does not show all of them one after the other. */
export function sheetLengths(doc: SigmaDocument, { pages, count }: SheetPlaces): Map<string, number> | undefined {
  const starts = notebookSections(doc).map(({ id }) => [id, pages.get(id) ?? NaN] as const);
  const lengths = new Map(starts.map(([id, page], i) => [id, (starts[i + 1]?.[1] ?? count) - page]));
  return starts[0]?.[1] === 0 && [...lengths.values()].every(length => length > 0) ? lengths : undefined;
}

/**
 * How many pages there are when something ends at `bottom`. A picture as large as the paper can end a little below it,
 * as it hangs on the text. That takes no page of its own.
 */
export function pagesDownTo(bottom: number, { stride, height }: { stride: number; height: number }, spare = TEXT_INSET_PX): number {
  return Math.max(1, Math.ceil((bottom - height - spare) / stride) + 1);
}

/** The block without a page break of its own before it. The start of a sheet says that already. */
export function withoutBreak(block: SigmaBlock): SigmaBlock {
  if (isPageSection(block) || !block.pagination?.break) return block;
  const { pagination: { break: _break, ...pagination }, ...rest } = block;
  void _break;
  return (Object.keys(pagination).length ? { ...rest, pagination } : rest) as SigmaBlock;
}

function dropBreak(doc: SigmaDocument, blockId?: string): SigmaDocument {
  const content = doc.content.map(block => block.id === blockId ? withoutBreak(block) : block);
  return content.some((block, i) => block !== doc.content[i]) ? { ...doc, content } : doc;
}

/** Sheets made from version 2.0 keep the break they began with. On the first page it would only push the text down. */
function settleFirst(next: SigmaDocument, before: SigmaDocument): SigmaDocument {
  const [first, was] = [next, before].map(doc => notebookSections(doc)[0]?.firstBlockId);
  return first === was ? next : dropBreak(next, first);
}

function withRuns(doc: SigmaDocument, runs: readonly SectionRun[]): SigmaDocument {
  const next = { ...doc, content: runs.flatMap(run => [run.section, ...run.blocks]) };
  return settleFirst({ ...next, version: requiredSigmaDocVersion(next) }, doc);
}

/**
 * The sheets which `before` does not have begin with an empty paragraph. A figure hangs on the text above it: on a sheet
 * without any it would hang on the sheet before, and move and go with that one.
 */
function withParagraphs(next: SigmaDocument, before: SigmaDocument): SigmaDocument {
  const known = new Set(notebookSections(before).map(({ id }) => id));
  const bare = (run: SectionRun) => !run.blocks.length && !known.has(run.section.id), runs = sectionsOf(next.content);
  return runs.some(bare) ? { ...next, content: runs.flatMap(run => [run.section, ...bare(run) ? [{ type: "paragraph" as const, id: createId("p"), children: [] }] : run.blocks]) } : next;
}

/** A new sheet after `after`, or at the end. */
export function addSheet(doc: SigmaDocument, after?: string): SigmaDocument {
  return withParagraphs(appendSheet(doc, after), doc);
}

export function moveSheet(doc: SigmaDocument, sectionId: string, delta: number): SigmaDocument {
  const runs = sectionsOf(doc.content), from = runs.findIndex(run => run.section.id === sectionId);
  if (from < 0 || !delta || !runs[from + delta]) return doc;
  const [moved] = runs.splice(from, 1);
  runs.splice(from + delta, 0, moved);
  return withRuns(doc, runs);
}

/** Move sheets, in the order they have, in front of the sheet `before`, or to the end. */
export function moveSheets(doc: SigmaDocument, ids: ReadonlySet<string>, before?: string): SigmaDocument {
  const runs = sectionsOf(doc.content), moved = runs.filter(run => ids.has(run.section.id)), next = runs.filter(run => !ids.has(run.section.id));
  const at = before === undefined ? next.length : next.findIndex(run => run.section.id === before);
  if (at < 0) return doc;
  next.splice(at, 0, ...moved);
  return next.every((run, i) => run === runs[i]) ? doc : withRuns(doc, next);
}

/**
 * Join a sheet to the one before it, which has `pagesBefore` pages. The text goes on where that one ends, also when it
 * began with a page break of its own, so what is written on the joined sheet starts on the last of those pages.
 */
export function joinSheet(doc: SigmaDocument, sectionId: string, pagesBefore: number): SigmaDocument {
  const next = mergeSheet(doc, sectionId, pagesBefore - 1);
  return next === doc ? doc : dropBreak(next, notebookSections(doc).find(s => s.id === sectionId)!.firstBlockId);
}

/** What a pin names. */
function owner(pin?: InkPin): string | undefined {
  switch (pin?.type) {
    case "text": return pin.blockId;
    case "formula": return pin.mathInlineId;
    case "figure": return pin.shapeId;
    case "sheet": return pin.sectionId;
  }
}

/** What each figure and stroke belongs to. Shape chains need not be stored in parent-first order. */
function shapesByOwner(shapes: OverlayShape[]) {
  const owned = new Map<string, OverlayShape[]>();
  for (const shape of shapes) {
    const linked = (isInk(shape) ? owner(shape.props.ink.pin) : undefined)
      ?? (shape.anchor?.type === "block" ? shape.anchor.blockId : shape.anchor?.type === "shape" ? shape.anchor.shapeId : shape.parentId);
    if (linked) {
      if (!owned.has(linked)) owned.set(linked, []);
      owned.get(linked)!.push(shape);
    }
  }
  return owned;
}

/** Remove a sheet with everything on it. `drawnThere` names figures without an owner. The last sheet becomes blank. */
export function removeSheet(doc: SigmaDocument, sectionId: string, drawnThere: ReadonlySet<string> = new Set()): SigmaDocument {
  return removeSheets(doc, new Set([sectionId]), drawnThere);
}

function removeSheets(doc: SigmaDocument, selected: ReadonlySet<string>, drawnThere: ReadonlySet<string>): SigmaDocument {
  const removed = notebookSections(doc).filter(s => selected.has(s.id));
  if (!removed.length || removed.length !== selected.size) return doc;
  const gone = new Set(drawnThere), owned = shapesByOwner(inkShapes(doc));
  for (const id of gone) for (const shape of owned.get(id) ?? []) gone.add(shape.id);
  // From the last one back: when none is left, the blank sheet has the paper of the first.
  const rest = removed.reduceRight((next, { id }) => removeSection(next, id), doc);
  const shapes = inkShapes(rest), kept = shapes.filter(shape => !gone.has(shape.id));
  return withParagraphs(settleFirst(kept.length === shapes.length ? rest : withInkShapes(rest, kept), doc), doc);
}

/**
 * Renumber only copied entities, and only references internal to that selection. Assets remain shared.
 * `drawnThere` names figures without an owner. Their copies lie `below` them, on the new sheet.
 */
export function duplicateSheet(doc: SigmaDocument, sectionId: string, drawnThere: ReadonlySet<string> = new Set(), below = 0): SigmaDocument {
  return duplicateSheets(doc, new Set([sectionId]), new Map(Array.from(drawnThere, id => [id, below])));
}

const ID_PREFIXES: Readonly<Record<string, string>> = { paragraph: "p", pageSection: "page_section", line: "overlay_shape", image: "overlay_shape" };
const STROKE_PREFIXES: Readonly<Record<string, string>> = { highlighter: "highlight", tape: "tape" };

// Mint the whole selection before following references, including those between two copied pages.
function duplicateSheets(doc: SigmaDocument, selected: ReadonlySet<string>, shifts: ReadonlyMap<string, number>): SigmaDocument {
  const runs = sectionsOf(doc.content);
  const index = runs.findLastIndex(run => selected.has(run.section.id));
  const copiesOfSheets = structuredClone(runs.filter(run => selected.has(run.section.id)));
  if (index < 0 || copiesOfSheets.length !== selected.size) return doc;
  const ids = new Map<string, string>();
  const mint = (node: unknown, prefix?: string) => {
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (typeof record.id === "string") {
      const { type } = record;
      const fresh = createId(prefix ?? (typeof type === "string" ? ID_PREFIXES[type] ?? type : "node"));
      ids.set(record.id, fresh);
      record.id = fresh;
    }
    for (const [key, value] of Object.entries(record)) if (key !== "reference" && key !== "extensions") mint(value);
  };
  mint(copiesOfSheets);
  const originals = inkShapes(doc);
  const copies = new Map<string, OverlayShape>();
  const copy = (shape: OverlayShape) => {
    const next = structuredClone(shape);
    mint(next, isInk(shape) ? STROKE_PREFIXES[shape.props.ink.brush] ?? "stroke" : undefined);
    copies.set(shape.id, next);
  };
  for (const shape of originals) {
    const below = shifts.get(shape.id);
    if (below !== undefined) copy(moveShape(shape, 0, below));
  }
  const pending = shapesByOwner(originals);
  for (const id of ids.keys()) {
    for (const shape of pending.get(id) ?? []) if (!copies.has(shape.id)) copy(shape);
  }
  const remap = (id: string) => ids.get(id) ?? id;
  runs.splice(index + 1, 0, ...followIdReferences(copiesOfSheets, remap));
  const next = withRuns(doc, runs);
  return copies.size ? withInkShapes(next, [...originals, ...originals.flatMap(shape => {
    const copied = copies.get(shape.id);
    return copied ? [followIdReferences(copied, remap)] : [];
  })]) : next;
}

/** What lies on a sheet belongs to it, before the sheets are changed. */
export function ownSheets(doc: SigmaDocument, places: SheetPlaces): SigmaDocument {
  const starts = notebookSections(doc).flatMap(({ id }) => { const page = places.pages.get(id); return page === undefined ? [] : [{ id, page }]; });
  const seenOn = (page: number) => starts.findLast(s => s.page <= page);
  // Ink can be pinned beyond the end of its own sheet.
  return mapInkStrokes(ownFigures(doc, places, seenOn), stroke => {
    const { pin } = stroke;
    if (pin.type !== "sheet" || !places.pages.has(pin.sectionId)) return stroke;
    const page = places.pages.get(pin.sectionId)! + pin.leaf, seen = seenOn(page);
    return !seen || seen.id === pin.sectionId ? stroke : { ...stroke, pin: { ...pin, sectionId: seen.id, leaf: page - seen.page } };
  });
}

/**
 * A figure can hang on the text of the sheet before: one that lies above the first line of its sheet, or on a sheet without
 * text. It is fixed to the paper then, where it is drawn.
 */
function ownFigures(doc: SigmaDocument, { stride, drawn }: SheetPlaces, seenOn: (page: number) => { id: string } | undefined): SigmaDocument {
  const shapes = doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
  if (!drawn || !shapes.some(shape => shape.anchor?.type === "block")) return doc;
  const byId = new Map(shapes.map(shape => [shape.id, shape]));
  /** The highest figure of each group, or the figure itself, and how far it is drawn from the place in the file. */
  const tops = new Map<string, { y: number; dx: number; dy: number }>();
  for (const shape of shapes) {
    const at = drawn(shape.id), root = rootOf(shape, byId).id;
    if (!at || at.y >= (tops.get(root)?.y ?? Infinity)) continue;
    const { x, y } = getShapeBounds(shape);
    tops.set(root, { y: at.y, dx: at.x - x, dy: at.y - y });
  }
  const { sectionOfNode } = inkOwners(doc);
  for (const [id, { y }] of tops) {
    const { anchor } = byId.get(id)!, home = anchor?.type === "block" ? sectionOfNode.get(anchor.blockId) : undefined;
    // The picture of a whole page begins at its very top, or a rounding error above it.
    const seen = seenOn(Math.floor((y + .5) / stride));
    if (!home || !seen || seen.id === home) tops.delete(id);
  }
  return tops.size ? withBodyShapes(doc, shapes.map(shape => {
    const moved = tops.get(rootOf(shape, byId).id);
    return moved && shape.type !== "inkLayer" && shape.anchor?.type !== "shape" ? { ...moveShape(shape, moved.dx, moved.dy), anchor: { type: "page" } } : shape;
  })) : doc;
}

/** The outermost group a figure is in, or the figure itself. */
function rootOf(shape: OverlayShape, byId: ReadonlyMap<string, OverlayShape>): OverlayShape {
  let root = shape;
  for (let up = byId.get(root.parentId ?? ""); up && up !== shape; up = byId.get(root.parentId ?? "")) root = up;
  return root;
}

/** Figures and strokes which hang on no text, figure or section, with the page each lies on. A group goes as one. */
export function figuresOnPaper(doc: SigmaDocument, { count, stride }: Pick<SheetPlaces, "count" | "stride">): Map<string, number> {
  const shapes = inkShapes(doc), byId = new Map(shapes.map(s => [s.id, s]));
  const pages = new Map<string, number>();
  for (const shape of shapes) {
    const root = rootOf(shape, byId);
    if ((root.anchor && root.anchor.type !== "page") || (isInk(root) && root.props.ink.pin)) continue;
    pages.set(shape.id, Math.min(count - 1, Math.max(0, Math.floor(getShapeBounds(root).y / stride))));
  }
  return pages;
}

/**
 * What the note knows by its place goes with its sheet when sheets are added, removed, joined or moved: figures and
 * strokes fixed to the paper, comments on a part of it, and what is said of single pages by their number.
 */
export function carryFigures(
  next: SigmaDocument, before: SigmaDocument, places: SheetPlaces,
  { added = 1, joined }: { /** Pages of a new sheet, or of each of them. */ added?: number | readonly number[]; joined?: string } = {},
): SigmaDocument {
  const old = notebookSections(before).map(({ id }) => ({ id, page: places.pages.get(id) }));
  if (next === before || !old.length || old.some(s => s.page === undefined)) return next;
  const { count, stride } = places, sheets = notebookSections(next);
  const lengths = new Map(old.map((s, i) => [s.id, (old[i + 1]?.page ?? count) - s.page!]));
  const at = old.findIndex(s => s.id === joined);
  if (at > 0) lengths.set(old[at - 1].id, lengths.get(old[at - 1].id)! + lengths.get(joined!)! - 1);
  const starts = new Map<string, number>();
  let page = 0, fresh = 0;
  for (const { id } of sheets) {
    starts.set(id, page);
    page += lengths.get(id) ?? (typeof added === "number" ? added : added[fresh++] ?? 1);
  }
  if (at > 0) starts.set(joined!, starts.get(old[at - 1].id)! + old[at].page! - old[at - 1].page! - 1);
  /** Where each page went. */
  const went = new Map<number, number>();
  for (let from = 0; from < count; from++) {
    const { id, page } = old.findLast(s => s.page! <= from) ?? old[0], start = starts.get(id);
    if (start !== undefined) went.set(from, start + from - page!);
  }
  const by = (y: number) => {
    const from = Math.min(count - 1, Math.max(0, Math.floor(y / stride)));
    return ((went.get(from) ?? from) - from) * stride;
  };
  let changed = false;
  const figures = figuresOnPaper(before, places);
  const shapes = figures.size ? inkShapes(next).map(shape => {
    const from = figures.get(shape.id), to = went.get(from!);
    if (from === undefined || to === undefined || to === from || (isInk(shape) && shape.props.ink.pin)) return shape;
    changed = true;
    if (!isInk(shape)) return moveShape(shape, 0, (to - from) * stride);
    // A stroke gets its place on the sheet. From then on it goes with it as it is, and need not be written anew each time.
    const sheet = sheets.findLast(s => starts.get(s.id)! <= to)!, [start = { x: 0, y: 0 }] = shape.props.points;
    const pin: InkPin = { type: "sheet", sectionId: sheet.id, leaf: to - starts.get(sheet.id)!, dx: shape.x + start.x, dy: shape.y + start.y - from * stride };
    return { ...shape, props: { ...shape.props, ink: { ...shape.props.ink, pin } } };
  }) : [];
  const carried = changed ? withInkShapes(next, shapes) : next;
  const comments = carried.comments?.map(thread => {
    const { anchor } = thread, dy = anchor.type === "canvasRegion" ? by(anchor.bounds.y) : 0;
    return dy && anchor.type === "canvasRegion" ? { ...thread, anchor: { ...anchor, bounds: { ...anchor.bounds, y: anchor.bounds.y + dy } } } : thread;
  });
  const pageLayout = carried.pageLayout && renumberPages(carried.pageLayout, count, went);
  return pageLayout === carried.pageLayout && !comments?.some((thread, i) => thread !== carried.comments![i]) ? carried
    : { ...carried, ...(pageLayout && { pageLayout }), ...(comments && { comments }) };
}

/** Whole sheets, with all their pages, are copied after the last of them or removed. One document change is one undo step. */
export function editSelectedPages(
  doc: SigmaDocument, places: SheetPlaces, ids: ReadonlySet<string>, action: "duplicate" | "remove",
): SigmaDocument {
  const lengths = sheetLengths(doc, places), chosen = notebookSections(doc).filter(s => ids.has(s.id));
  if (!lengths || !chosen.length || chosen.length !== ids.size) return doc;
  const start = (id: string) => places.pages.get(id)!, last = chosen[chosen.length - 1].id;
  /** How far below each page its copy lies. */
  const below = new Map<number, number>();
  let to = start(last) + lengths.get(last)!;
  for (const { id } of chosen) {
    for (let i = 0; i < lengths.get(id)!; i++) below.set(start(id) + i, (to - start(id)) * places.stride);
    to += lengths.get(id)!;
  }
  const owned = ownSheets(doc, places);
  const shifts = new Map<string, number>();
  for (const [id, page] of figuresOnPaper(owned, places)) {
    const shift = below.get(page);
    if (shift !== undefined) shifts.set(id, shift);
  }
  const next = action === "duplicate" ? duplicateSheets(owned, ids, shifts) : removeSheets(owned, ids, new Set(shifts.keys()));
  return carryFigures(next, owned, places, { added: chosen.map(({ id }) => lengths.get(id)!) });
}

/** A box on the paper, in the notebook's own px (the overlay's coordinates). */
export interface PaperBox { x: number; y: number; w: number; h: number }

const overlaps = (a: PaperBox, b: PaperBox, gap: number) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/**
 * Where a figure of `size` can go near `near` (the lasso) without lying on anything in `taken` (strokes, text,
 * other figures): under it, beside it on the right, then further down. It stays inside the margins of one sheet.
 * When there is no room nearby, it goes under the lasso all the same.
 */
export function findRoom(size: { w: number; h: number }, near: PaperBox, taken: readonly PaperBox[],
  sheet: { width: number; height: number; stride: number; margin: { top: number; right: number; bottom: number; left: number } }, gap = 16): PaperBox {
  const page = Math.max(0, Math.floor(near.y / sheet.stride)), top = page * sheet.stride;
  const left = sheet.margin.left, right = sheet.width - sheet.margin.right - size.w;
  const bottom = top + sheet.height - sheet.margin.bottom - size.h;
  const x0 = Math.min(Math.max(near.x, left), Math.max(left, right));
  const fits = (box: PaperBox) => box.x >= left - .5 && box.x <= right + .5 && box.y >= top + sheet.margin.top - .5 && box.y <= bottom + .5
    && !taken.some(other => overlaps(box, other, gap / 2));
  const candidates: PaperBox[] = [
    { x: x0, y: near.y + near.h + gap, ...size },
    { x: near.x + near.w + gap, y: near.y, ...size },
  ];
  for (let y = near.y + near.h + gap; y <= bottom; y += gap) {
    candidates.push({ x: x0, y, ...size });
    for (let x = left; x <= right; x += gap * 4) candidates.push({ x, y, ...size });
  }
  return candidates.find(fits) ?? candidates[0];
}

/**
 * Figures that an answer made, put on the paper with their top left at `at`: the figures and what belongs to them
 * (labels fixed to a figure) are moved together, and stay where they are put (fixed to the paper, not to the text).
 * Nothing that was on the paper before is changed; their pictures are added to the ones there.
 */
export function insertFigures(doc: SigmaDocument, shapes: readonly OverlayShape[], assets: Readonly<Record<string, unknown>>, at: { x: number; y: number }): SigmaDocument {
  if (!shapes.length) return doc;
  const ids = new Set(shapes.map(s => s.id));
  const roots = shapes.filter(s => !(s.anchor?.type === "shape" && ids.has(s.anchor.shapeId)));
  const bounds = roots.map(s => getShapeBounds(s));
  const dx = at.x - Math.min(...bounds.map(b => b.x)), dy = at.y - Math.min(...bounds.map(b => b.y));
  const placed = shapes.map(shape => {
    const moved = moveShape(shape, dx, dy);
    if (roots.includes(shape)) { const free = { ...moved }; delete free.anchor; return free as OverlayShape; }
    return moved;
  });
  const existing = inkShapes(doc);
  if (placed.some(s => existing.some(e => e.id === s.id))) return doc;
  return addShapes(doc, placed, assets);
}
/** Shapes put on top of those which are there, with their pictures. */
export function addShapes(doc: SigmaDocument, shapes: readonly OverlayShape[], assets: Readonly<Record<string, unknown>>): SigmaDocument {
  const next = withInkShapes(doc, [...inkShapes(doc), ...shapes]);
  const overlay = next.pageLayout!.overlay!, snapshot = overlay.overlaySnapshot!;
  const added = Object.entries(assets).filter(([id]) => !(id in snapshot.assets));
  if (!added.length) return next;
  return { ...next, pageLayout: { ...next.pageLayout!, overlay: { ...overlay,
    overlaySnapshot: { ...snapshot, assets: { ...snapshot.assets, ...Object.fromEntries(added) } as typeof snapshot.assets } } } };
}

/**
 * A stroke on top of everything, where `withInkShapes` puts one that comes last. The strokes which are there are not
 * gone through: many written in a row on a full page would wait for that each time. A settled note stays settled.
 */
export function addStroke(doc: SigmaDocument, line: InkLine): SigmaDocument {
  const [start] = line.props.points;
  // One which does not begin at its own place, as a piece left by the eraser, has its pin moved there.
  if (!start || start.x || start.y) return settleNotebookSections(withInkShapes(doc, [...inkShapes(doc), line]));
  const alone = withInkShapes({ ...doc, ink: undefined, pageLayout: undefined }, [line]), layer = topShape(alone)!, top = topShape(doc);
  const goesOn = top?.type === "inkLayer" && layer.type === "inkLayer" && (top.stackLayer ?? "foreground") === (layer.stackLayer ?? "foreground")
    && top.parentId === layer.parentId && top.locked === layer.locked && top.hidden === layer.hidden && top.opacity === layer.opacity;
  return settleNotebookSections(addInkStrokes(doc, allInkStrokes(alone), goesOn ? { chunkId: top.props.chunkId } : { layer }));
}
const topShape = (doc: SigmaDocument) => doc.pageLayout?.overlay?.overlaySnapshot?.shapes?.at(-1);
