import { createId } from "./id";
import type { InkPin, OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";
import { followIdReferences } from "@/features/document/model/id-references";
import { isPageSection, sectionsOf, type SectionRun } from "@/features/document/model/page-section";
import { requiredSigmaDocVersion } from "@/features/document/model/version";
import { getShapeBounds, isInk, moveShape, type InkLine } from "@/features/drawing";
import { addInkStrokes, allInkStrokes, inkShapes, mapInkStrokes, withInkShapes } from "@/lib/notebook-ink";
import { mergeSheet, notebookSections, removeSheet as removeSection, settleNotebookSections } from "@/lib/notebook";

/*
 * Pages as they lie on the screen. `lib/notebook.ts` changes the sections of a note without a layout. Figures and
 * strokes which hang on nothing know only where they lie, so what is done to a page also needs to be told where the
 * pages are (`SheetPlaces`).
 */

/** Text starts this far inside the margins, and from above as well at the start of each sheet. */
export const TEXT_INSET_PX = 2;

/** Where the sheets are drawn: the first page of each section, the number of pages, and the height from one page to the next. */
export interface SheetPlaces { pages: ReadonlyMap<string, number>; count: number; stride: number }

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

export function moveSheet(doc: SigmaDocument, sectionId: string, delta: number): SigmaDocument {
  const runs = sectionsOf(doc.content), from = runs.findIndex(run => run.section.id === sectionId);
  if (from < 0 || !delta || !runs[from + delta]) return doc;
  const [moved] = runs.splice(from, 1);
  runs.splice(from + delta, 0, moved);
  return withRuns(doc, runs);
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
  return settleFirst(kept.length === shapes.length ? rest : withInkShapes(rest, kept), doc);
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

/** Ink pinned beyond the end of its own sheet belongs to the sheet it is seen on. */
export function ownSheetInk(doc: SigmaDocument, { pages }: SheetPlaces): SigmaDocument {
  const starts = notebookSections(doc).flatMap(({ id }) => pages.has(id) ? [{ id, page: pages.get(id)! }] : []);
  return mapInkStrokes(doc, stroke => {
    const { pin } = stroke;
    if (pin.type !== "sheet" || !pages.has(pin.sectionId)) return stroke;
    const page = pages.get(pin.sectionId)! + pin.leaf;
    const seenOn = starts.findLast(s => s.page <= page);
    return !seenOn || seenOn.id === pin.sectionId ? stroke : { ...stroke, pin: { ...pin, sectionId: seenOn.id, leaf: page - seenOn.page } };
  });
}

/** Figures and strokes which hang on no text, figure or section, with the page each lies on. A group goes as one. */
export function figuresOnPaper(doc: SigmaDocument, { count, stride }: Pick<SheetPlaces, "count" | "stride">): Map<string, number> {
  const shapes = inkShapes(doc), byId = new Map(shapes.map(s => [s.id, s]));
  const pages = new Map<string, number>();
  for (const shape of shapes) {
    let root = shape;
    for (let up = byId.get(root.parentId ?? ""); up && up !== shape; up = byId.get(root.parentId ?? "")) root = up;
    if ((root.anchor && root.anchor.type !== "page") || (isInk(root) && root.props.ink.pin)) continue;
    pages.set(shape.id, Math.min(count - 1, Math.max(0, Math.floor(getShapeBounds(root).y / stride))));
  }
  return pages;
}

/** Figures fixed to the paper go with their sheet when sheets are added, removed, joined or moved. */
export function carryFigures(
  next: SigmaDocument, before: SigmaDocument, places: SheetPlaces, { added = 1, joined }: { /** Pages of a new sheet. */ added?: number; joined?: string } = {},
): SigmaDocument {
  const old = notebookSections(before).map(({ id }) => ({ id, page: places.pages.get(id) }));
  if (next === before || old.some(s => s.page === undefined)) return next;
  const figures = figuresOnPaper(before, places);
  if (!figures.size) return next;
  const lengths = new Map(old.map((s, i) => [s.id, (old[i + 1]?.page ?? places.count) - s.page!]));
  const at = old.findIndex(s => s.id === joined);
  if (at > 0) lengths.set(old[at - 1].id, lengths.get(old[at - 1].id)! + lengths.get(joined!)! - 1);
  const starts = new Map<string, number>();
  let page = 0;
  for (const { id } of notebookSections(next)) {
    starts.set(id, page);
    page += lengths.get(id) ?? added;
  }
  if (at > 0) starts.set(joined!, starts.get(old[at - 1].id)! + old[at].page! - old[at - 1].page! - 1);
  let changed = false;
  const shapes = inkShapes(next).map(shape => {
    const from = figures.get(shape.id);
    const seenOn = from === undefined ? undefined : old.findLast(s => s.page! <= from);
    const by = seenOn && starts.has(seenOn.id) ? starts.get(seenOn.id)! - seenOn.page! : 0;
    if (!by) return shape;
    changed = true;
    return moveShape(shape, 0, by * places.stride);
  });
  return changed ? withInkShapes(next, shapes) : next;
}

/** The overview edits only whole, single-page sections. One document change is one undo step. */
export function editSelectedPages(
  doc: SigmaDocument, places: SheetPlaces, ids: ReadonlySet<string>, action: "duplicate" | "remove",
): SigmaDocument {
  const sections = notebookSections(doc);
  if (!ids.size || sections.length !== places.count || sections.some((s, i) => places.pages.get(s.id) !== i)) return doc;
  const pages = sections.flatMap((s, i) => ids.has(s.id) ? [i] : []);
  if (pages.length !== ids.size) return doc;
  const start = pages[pages.length - 1] + 1;
  const offsets = new Map(pages.map((page, i) => [page, (start + i - page) * places.stride]));
  const owned = ownSheetInk(doc, places);
  const shifts = new Map<string, number>();
  for (const [id, page] of figuresOnPaper(owned, places)) {
    const shift = offsets.get(page);
    if (shift !== undefined) shifts.set(id, shift);
  }
  const next = action === "duplicate" ? duplicateSheets(owned, ids, shifts) : removeSheets(owned, ids, new Set(shifts.keys()));
  return carryFigures(next, doc, places);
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
