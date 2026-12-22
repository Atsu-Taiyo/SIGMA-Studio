import { createId } from "./id";
import type { PageSection, SigmaBlock, SigmaDocument, OverlayShape, InkPin } from "@/features/document";
import { getDefaultPageLayout } from "@/features/document/application/page-layout";
import { followIdReferences, settleAnchorHolders } from "@/features/document/model/id-references";
import { getShapeBounds, inkShapes, isInk, moveShape, scaleInk, strokeBounds } from "@/features/drawing";
import { withInkShapes } from "@/lib/notebook-ink";
import { followText } from "@/lib/text-positions";

/** Text starts this far inside the margins. On the first page it does so from above as well: a break takes that space away. */
export const TEXT_INSET_PX = 2;

export function notebookSections(doc: SigmaDocument): PageSection[] {
  if (doc.pageLayout?.sections?.length) return doc.pageLayout.sections;
  const start = doc.content[0];
  return start ? [{ id: "page_section_" + doc.docId, startBlockId: start.id }] : [];
}

function boundary(block: SigmaBlock, start: boolean): SigmaBlock {
  if (Boolean(block.pagination?.break) === start) return block;
  const next = { ...block };
  if (start) next.pagination = { ...next.pagination, break: true };
  else delete next.pagination;
  return next;
}

/** The locked picture behind a sheet, such as the page of a PDF, is held by the first block. It lies on the paper, as strokes do. */
function movePicture(shape: OverlayShape, block: string | undefined, by: number): OverlayShape {
  return shape.locked && shape.stackLayer === "background" && shape.anchor?.type === "block" && shape.anchor.blockId === block
    ? { ...shape, anchor: { ...shape.anchor, dy: shape.anchor.dy + by } } : shape;
}

function writeSections(doc: SigmaDocument, content: SigmaBlock[], sections: PageSection[]): SigmaDocument {
  const starts = new Set(sections.slice(1).map(s => s.startBlockId));
  const first = sections[0]?.startBlockId, was = notebookSections(doc)[0]?.startBlockId;
  const layout = doc.pageLayout ?? getDefaultPageLayout();
  const next: SigmaDocument = {
    ...doc, version: "2.1", pageLayout: { ...layout, sections },
    content: content.map(block => starts.has(block.id) ? boundary(block, true)
      : block.id === first ? boundary(block, false) : block),
  };
  return first === was ? next : withInkShapes(next, inkShapes(next).map(shape =>
    movePicture(movePicture(shape, was, TEXT_INSET_PX), first, -TEXT_INSET_PX)));
}

/** Insert at the end of a flow, never in the middle of an automatically paginated paragraph. */
export function appendSheet(doc: SigmaDocument, after?: string): SigmaDocument {
  if (doc.pageLayout?.preset === "whiteboard") return doc;
  const sections = notebookSections(doc).slice();
  const index = after ? sections.findIndex(s => s.id === after) + 1 : sections.length;
  if (after && !index) return doc;
  const content = doc.content.slice();
  const at = sections[index] ? content.findIndex(b => b.id === sections[index].startBlockId) : content.length;
  if (at < 0) return doc;
  const startBlockId = createId("p");
  content.splice(at, 0, { type: "paragraph", id: startBlockId, children: [] });
  // The next sheet of a ruled notebook is ruled as well.
  const background = sections[index-1]?.background;
  sections.splice(index, 0, { id: createId("page_section"), startBlockId, ...(background && { background }) });
  return writeSections(doc, content, sections);
}

export function splitSheet(doc: SigmaDocument, startBlockId: string): SigmaDocument {
  const sections = notebookSections(doc);
  if (doc.pageLayout?.preset === "whiteboard" || sections.some(s => s.startBlockId === startBlockId)) return doc;
  const order = new Map(doc.content.map((b, i) => [b.id, i]));
  if (!order.has(startBlockId)) return doc;
  return writeSections(doc, doc.content, [...sections, { id: createId("page_section"), startBlockId }]
    .sort((a,b) => order.get(a.startBlockId)! - order.get(b.startBlockId)!));
}

export function mergeSheet(doc: SigmaDocument, sectionId: string, previousLeafCount: number): SigmaDocument {
  const sections = notebookSections(doc).slice();
  const index = sections.findIndex(s => s.id === sectionId);
  if (index < 1) return doc;
  const [removed] = sections.splice(index, 1);
  const content = doc.content.map(b => b.id === removed.startBlockId ? boundary(b, false) : b);
  const next = writeSections(doc, content, sections);
  return withInkShapes(next, inkShapes(next).map(shape => {
    if (!isInk(shape)) return shape;
    const pin = shape.props.ink.pin;
    if (pin?.type !== "sheet" || pin.sectionId !== sectionId) return shape;
    return { ...shape, props: { ...shape.props, ink: { ...shape.props.ink,
      pin: { ...pin, sectionId: sections[index-1].id, leaf: pin.leaf + Math.max(0, previousLeafCount - 1) } } } };
  }));
}

function chunksOf(doc: SigmaDocument) {
  const sections = notebookSections(doc);
  const positions = new Map(doc.content.map((b,i) => [b.id,i]));
  return sections.map((section, i) => ({
    section, blocks: doc.content.slice(positions.get(section.startBlockId), positions.get(sections[i+1]?.startBlockId)),
  }));
}

export function moveSheet(doc: SigmaDocument, sectionId: string, delta: number): SigmaDocument {
  if (!Number.isInteger(delta) || !delta) return doc;
  const chunks = chunksOf(doc);
  const from = chunks.findIndex(c => c.section.id === sectionId);
  if (from < 0 || !chunks[from+delta]) return doc;
  const [moved] = chunks.splice(from, 1);
  chunks.splice(from+delta, 0, moved);
  return writeSections(doc, chunks.flatMap(c => c.blocks), chunks.map(c => c.section));
}

function owner(pin?: InkPin) {
  return pin?.type === "figure" ? pin.shapeId : pin?.type === "sheet" ? pin.sectionId : pin?.blockId;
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
  const all = chunksOf(doc);
  const removed = all.filter(c => selected.has(c.section.id));
  if (!removed.length || removed.length !== selected.size) return doc;
  const chunks = all.filter(c => !selected.has(c.section.id));
  const gone = new Set<string>([...selected, ...drawnThere]);
  const collect = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const { id } = node as { id?: unknown };
    if (typeof id === "string") gone.add(id);
    for (const [key, value] of Object.entries(node)) if (key !== "reference" && key !== "extensions") collect(value);
  };
  for (const chunk of removed) collect(chunk.blocks);
  const owned = shapesByOwner(inkShapes(doc));
  for (const id of gone) for (const shape of owned.get(id) ?? []) gone.add(shape.id);
  if (!chunks.length) {
    const startBlockId = createId("p");
    chunks.push({ section: { ...removed[0].section, id: createId("page_section"), startBlockId },
      blocks: [{ type: "paragraph", id: startBlockId, children: [] }] });
  }
  const next = writeSections(doc, chunks.flatMap(c => c.blocks), chunks.map(c => c.section));
  return withInkShapes(next, inkShapes(next).filter(shape => !gone.has(shape.id)));
}

/**
 * Renumber only copied entities, and only references internal to that selection. Assets remain shared.
 * `drawnThere` names figures without an owner. Their copies lie `below` them, on the new sheet.
 */
export function duplicateSheet(doc: SigmaDocument, sectionId: string, drawnThere: ReadonlySet<string> = new Set(), below = 0): SigmaDocument {
  return duplicateSheets(doc, new Set([sectionId]), new Map(Array.from(drawnThere, id => [id, below])));
}

// Mint the whole selection before following references, including those between two copied pages.
function duplicateSheets(doc: SigmaDocument, selected: ReadonlySet<string>, shifts: ReadonlyMap<string, number>): SigmaDocument {
  const chunks = chunksOf(doc);
  const index = chunks.findLastIndex(c => selected.has(c.section.id));
  const copiesOfSheets = structuredClone(chunks.filter(c => selected.has(c.section.id)));
  if (index < 0 || copiesOfSheets.length !== selected.size) return doc;
  const ids = new Map<string, string>();
  const mint = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (typeof record.id === "string") {
      const type = record.type;
      const prefix = type === "paragraph" ? "p" : type === "line" || type === "image" ? "overlay_shape"
        : typeof type === "string" ? type : "node";
      const fresh = createId(prefix);
      ids.set(record.id, fresh);
      record.id = fresh;
    }
    for (const [key, value] of Object.entries(record)) if (key !== "reference" && key !== "extensions") mint(value);
  };
  for (const copy of copiesOfSheets) {
    mint(copy.blocks);
    const id = createId("page_section");
    ids.set(copy.section.id, id);
    copy.section.id = id;
  }
  const originals = inkShapes(doc);
  const copies = new Map<string, OverlayShape>();
  const pending = shapesByOwner(originals);
  for (const shape of originals) {
    const below = shifts.get(shape.id);
    if (below === undefined) continue;
    const next = structuredClone(moveShape(shape, 0, below));
    mint(next);
    copies.set(shape.id, next);
  }
  for (const id of ids.keys()) {
    for (const shape of pending.get(id) ?? []) {
      if (copies.has(shape.id)) continue;
      const next = structuredClone(movePicture(shape, chunks[0].section.startBlockId, TEXT_INSET_PX));
      mint(next);
      copies.set(shape.id, next);
    }
  }
  const remap = (id: string) => ids.get(id) ?? id;
  chunks.splice(index + 1, 0, ...followIdReferences(copiesOfSheets, remap));
  const next = writeSections(doc, chunks.flatMap(c => c.blocks), chunks.map(c => c.section));
  return withInkShapes(next, [...originals, ...originals.flatMap(s => {
    const copied = copies.get(s.id);
    return copied ? [followIdReferences(copied, remap)] : [];
  })]);
}

/** Where the sheets are drawn: the first page of each section, the number of pages, and the height from one page to the next. */
export interface SheetPlaces { pages: ReadonlyMap<string, number>; count: number; stride: number }

/** Ink pinned beyond the end of its own sheet belongs to the sheet it is seen on. */
export function ownSheetInk(doc: SigmaDocument, { pages }: SheetPlaces): SigmaDocument {
  const starts = notebookSections(doc).flatMap(({ id }) => pages.has(id) ? [{ id, page: pages.get(id)! }] : []);
  let changed = false;
  const shapes = inkShapes(doc).map(shape => {
    const pin = isInk(shape) ? shape.props.ink.pin : undefined;
    if (!isInk(shape) || pin?.type !== "sheet" || !pages.has(pin.sectionId)) return shape;
    const page = pages.get(pin.sectionId)! + pin.leaf;
    const owner = starts.findLast(s => s.page <= page);
    if (!owner || owner.id === pin.sectionId) return shape;
    changed = true;
    return { ...shape, props: { ...shape.props, ink: { ...shape.props.ink, pin: { ...pin, sectionId: owner.id, leaf: page - owner.page } } } };
  });
  return changed ? withInkShapes(doc, shapes) : doc;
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
    const owner = from === undefined ? undefined : old.findLast(s => s.page! <= from);
    const by = owner && starts.has(owner.id) ? starts.get(owner.id)! - owner.page! : 0;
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
  const sections = doc.pageLayout?.sections;
  if (!ids.size || !sections || sections.length !== places.count || sections.some((s, i) => places.pages.get(s.id) !== i)) return doc;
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

/** The break before a sheet was taken away in the text. Text put in front of it may have taken it over. */
function settleBreaks(next: SigmaDocument, before: SigmaDocument, lengths?: () => ReadonlyMap<string, number>): SigmaDocument {
  const known = new Map(before.content.map(b => [b.id, b]));
  for (const section of (next.pageLayout?.sections ?? []).slice(1).reverse()) {
    const at = next.content.findIndex(b => b.id === section.startBlockId);
    const block = next.content[at], original = known.get(section.startBlockId);
    // Another kind of block in its place has not been asked about the break. It keeps it (below).
    if (!block || block.pagination?.break || !original?.pagination?.break || original.type !== block.type) continue;
    let start = at - 1;
    while (start > 0 && !known.has(next.content[start].id) && !next.content[start].pagination?.break) start--;
    const taken = next.content[start];
    if (taken && taken.pagination?.break && !known.has(taken.id)) {
      next = { ...next, pageLayout: { ...next.pageLayout!, sections: next.pageLayout!.sections!.map(s => s.id === section.id ? { ...s, startBlockId: taken.id } : s) } };
      continue;
    }
    const all = notebookSections(next), previous = all[all.findIndex(s => s.id === section.id) - 1];
    next = mergeSheet(next, section.id, lengths?.().get(previous.id) ?? 1);
  }
  return next;
}

/** Resolve changes to the start of a section after a text edit or a block deletion. `lengths` counts the pages of each section. */
export function settleNotebookEdit(next: SigmaDocument, before: SigmaDocument, lengths?: () => ReadonlyMap<string, number>): SigmaDocument {
  if (next === before) return next;
  // The same sections before and after: the text was edited, and not the sheets.
  if (next.content !== before.content && next.pageLayout?.sections === before.pageLayout?.sections) next = settleBreaks(next, before, lengths);
  const sections = next.pageLayout?.sections;
  if (sections?.length && next.content !== before.content && next.content.length) {
    const surviving = new Map(next.content.map((b,i) => [b.id, i]));
    const previous = new Map(chunksOf(before).map(c => [c.section.id, c.blocks]));
    const starts = new Set<string>();
    const repaired: PageSection[] = [];
    for (const section of sections) {
      const id = surviving.has(section.startBlockId) ? section.startBlockId
        : previous.get(section.id)?.find(b => surviving.has(b.id))?.id;
      if (id && !starts.has(id)) {
        repaired.push(section.startBlockId === id ? section : { ...section, startBlockId: id });
        starts.add(id);
      }
    }
    repaired.sort((a, b) => surviving.get(a.startBlockId)! - surviving.get(b.startBlockId)!);
    if (!repaired.length) repaired.push({ ...sections[0], startBlockId: next.content[0].id });
    if (repaired[0].startBlockId !== next.content[0].id) repaired[0] = { ...repaired[0], startBlockId: next.content[0].id };
    if (repaired.length !== sections.length || repaired.some((s, i) =>
      s !== sections[i] || (i > 0 && !next.content[surviving.get(s.startBlockId)!].pagination?.break))) {
      next = writeSections(next, next.content, repaired);
    }
  }
  if (before.content === next.content && before.pageLayout?.overlay === next.pageLayout?.overlay) return next;
  if (!next.comments?.length && next.version !== "2.1") return next;
  return settleAnchorHolders(moveTextPins(next, before), before);
}

/** Reuse the ordinary block anchor and explicit paragraph spacing only on "本文に挿入". */
export function insertInk(doc: SigmaDocument, ids: Set<string>, after: string, width: number): SigmaDocument {
  const at = doc.content.findIndex(b=>b.id===after);
  const items = inkShapes(doc).filter(isInk).filter(s=>ids.has(s.id));
  if (at<0 || !items.length) return doc;
  const { left,top,width:w,height:h } = strokeBounds(items);
  const factor = Math.min(1,(width-8)/Math.max(1,w),380/Math.max(h,1));
  if (factor<=0) return doc;
  const content = doc.content.slice();
  const blockId = createId("p");
  content.splice(at+1,0,{id:blockId,type:"paragraph",children:[],spaceAfterPx:Math.ceil(h*factor+10)});
  const next = inkShapes(doc).map(shape=>{
    if (!isInk(shape) || !ids.has(shape.id)) return shape;
    const scaled = scaleInk(shape,factor,{x:left,y:top});
    const anchor = {type:"block" as const,blockId,dx:scaled.x-left+4,dy:scaled.y-top+5,reserveSpace:false};
    return {...scaled,anchor,props:{...scaled.props,ink:{...scaled.props.ink,pin:undefined}}};
  });
  return withInkShapes({...doc,content},next);
}

/**
 * An answer pasted under the lasso it was asked about: editable text and math in the body, after `after`.
 * `gap` (px) is the paper left empty above it, so that the answer starts under the selection, not under the
 * text before it. With `spacer`, the empty line is there even without a gap, so that the answer can be moved
 * onto the rules of the paper afterwards (`settleOnRules`).
 */
export function insertAnswer(doc: SigmaDocument, after: string | undefined, blocks: SigmaDocument["content"], gap = 0,
  { spacer: always = false, spacerId = createId("p") }: { spacer?: boolean; spacerId?: string } = {}): SigmaDocument {
  if (!blocks.length) return doc;
  const at = after === undefined ? -1 : doc.content.findIndex(b=>b.id===after);
  if (after !== undefined && at < 0) return doc;
  const spacer = gap >= 1 || always ? [{id:spacerId,type:"paragraph" as const,children:[],spaceAfterPx:Math.max(0,Math.round(gap))}] : [];
  const content = doc.content.slice();
  content.splice(at+1,0,...spacer,...blocks);
  return {...doc,content};
}

/** Whether the sheet that holds `blockId` is ruled: a sheet's own paper, else the notebook's. */
export function isRuledAt(doc: SigmaDocument, blockId: string | undefined): boolean {
  const order = new Map(doc.content.map((b, i) => [b.id, i]));
  const at = blockId === undefined ? 0 : order.get(blockId) ?? 0;
  const section = notebookSections(doc).filter(s => (order.get(s.startBlockId) ?? 0) <= at).at(-1);
  return (section?.background ?? doc.pageLayout?.background) === "lines";
}

/** A block as it is drawn: where it starts, and where its tallest math is. */
export interface DrawnBlock { top: number; math?: { top: number; bottom: number } }

/**
 * The space (px) to add under each block so that every block starts on a rule; `end` is where what follows the
 * last one starts. Rules lie every `spacing` px from the top of each sheet, and sheets every `stride` px. A block a
 * little off its rule (up to 2px) is left there. Math taller than three quarters of a rule, such as a fraction,
 * would touch the rules: its block is given two rules (or more), and is set in the middle of them, the space above
 * it going under the block before.
 */
export function ruledSpacing(blocks: readonly DrawnBlock[], end: number, stride: number, spacing: number): number[] {
  const extra = blocks.map(() => 0);
  let shift = 0;
  blocks.forEach((block, i) => {
    const height = block.math ? block.math.bottom - block.math.top : 0;
    if (i > 0 && height > spacing * .75) {
      const rows = Math.ceil(height / (spacing * .75));
      const middle = (block.math!.top + block.math!.bottom) / 2 - block.top;
      const lead = Math.max(0, Math.round(rows * spacing / 2 - middle));
      extra[i - 1] += lead;
      shift += lead;
    }
    const next = (blocks[i + 1]?.top ?? end) + shift;
    const into = (next - Math.floor(next / stride) * stride) % spacing;
    const add = into <= 2 ? 0 : Math.round(spacing - into);
    extra[i] += add;
    shift += add;
  });
  return extra;
}

/** Adds `extra` px under the blocks it names (`spaceAfterPx`); a block it does not name is kept as it is. */
export function padBlocks(doc: SigmaDocument, extra: ReadonlyMap<string, number>): SigmaDocument {
  if (![...extra.values()].some(Boolean)) return doc;
  return {...doc, content: doc.content.map(b => {
    const add = extra.get(b.id);
    return add ? {...b, spaceAfterPx: Math.min(400, (b.spaceAfterPx ?? 0) + add)} : b;
  })};
}

/** Keep the marks on their characters while the body around them is edited, split or joined (`followText`). */
export function moveTextPins(next: SigmaDocument, before: SigmaDocument) {
  const shapes=inkShapes(next);
  if (before.content===next.content || !shapes.some(s=>isInk(s) && s.props.ink.pin?.type==="text")) return next;
  const existing=new Map(inkShapes(before).filter(isInk).map(s=>[s.id,s.props.ink.pin]));
  let follow: ReturnType<typeof followText> | undefined;
  let changed=false;
  const result=shapes.map(s=>{
    if (!isInk(s)) return s;
    const pin=s.props.ink.pin, original=existing.get(s.id);
    // A pin the change itself wrote (undo, a mark moved by hand) already names the new text.
    if (pin?.type!=="text" || original?.type!=="text" || original.offset!==pin.offset || original.blockId!==pin.blockId) return s;
    const place=(follow ??= followText(before.content,next.content))(pin);
    if (place && place.offset===pin.offset && place.blockId===pin.blockId) return s;
    changed=true;
    // Without its character a mark keeps its place across the paper, and goes up and down with the text around it.
    const moved=place && {...pin,blockId:place.blockId,offset:place.offset,
      ...(place.removed && !pin.edge ? {edge:true as const,dx:s.x} : {})};
    return {...s,props:{...s.props,ink:{...s.props.ink,pin:moved}}};
  });
  return changed ? withInkShapes(next,result) : next;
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
