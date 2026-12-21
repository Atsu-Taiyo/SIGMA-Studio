import { createId } from "./id";
import type { PageSection, SigmaBlock, SigmaDocument, OverlayShape, InkPin } from "@/features/document";
import { getDefaultPageLayout } from "@/features/document/application/page-layout";
import { followIdReferences, settleAnchorHolders } from "@/features/document/model/id-references";
import { inkShapes, isInk, scaleInk, strokeBounds } from "@/features/drawing";
import { withInkShapes } from "@/lib/notebook-ink";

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

function writeSections(doc: SigmaDocument, content: SigmaBlock[], sections: PageSection[]): SigmaDocument {
  const starts = new Set(sections.slice(1).map(s => s.startBlockId));
  const first = sections[0]?.startBlockId;
  const layout = doc.pageLayout ?? getDefaultPageLayout();
  return {
    ...doc, version: "2.1", pageLayout: { ...layout, sections },
    content: content.map(block => starts.has(block.id) ? boundary(block, true)
      : block.id === first ? boundary(block, false) : block),
  };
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
  sections.splice(index, 0, { id: createId("page_section"), startBlockId });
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

export function moveSheet(doc: SigmaDocument, sectionId: string, delta: -1 | 1): SigmaDocument {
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

/** Renumber only copied entities, and only references internal to that selection. Assets remain shared. */
export function duplicateSheet(doc: SigmaDocument, sectionId: string): SigmaDocument {
  const chunks = chunksOf(doc);
  const index = chunks.findIndex(c => c.section.id === sectionId);
  if (index < 0) return doc;
  const copy = structuredClone(chunks[index]);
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
  mint(copy.blocks);
  copy.section.id = createId("page_section");
  ids.set(sectionId, copy.section.id);
  const originals = inkShapes(doc);
  const copies = new Map<string, OverlayShape>();
  // Shape chains need not be stored in parent-first order.
  const pending = new Map<string, OverlayShape[]>();
  for (const shape of originals) {
    const linked = (isInk(shape) ? owner(shape.props.ink.pin) : undefined)
      ?? (shape.anchor?.type === "block" ? shape.anchor.blockId : shape.anchor?.type === "shape" ? shape.anchor.shapeId : shape.parentId);
    if (linked) {
      if (!pending.has(linked)) pending.set(linked, []);
      pending.get(linked)!.push(shape);
    }
  }
  for (const id of ids.keys()) {
    for (const shape of pending.get(id) ?? []) {
      if (copies.has(shape.id)) continue;
      const next = structuredClone(shape);
      mint(next);
      copies.set(shape.id, next);
    }
  }
  const remap = (id: string) => ids.get(id) ?? id;
  chunks.splice(index + 1, 0, followIdReferences(copy, remap));
  const next = writeSections(doc, chunks.flatMap(c => c.blocks), chunks.map(c => c.section));
  return withInkShapes(next, [...originals, ...originals.flatMap(s => {
    const copied = copies.get(s.id);
    return copied ? [followIdReferences(copied, remap)] : [];
  })]);
}

/** Resolve changes to the start of a section after a text edit or a block deletion. */
export function settleNotebookEdit(next: SigmaDocument, before: SigmaDocument): SigmaDocument {
  if (next === before) return next;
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

function inlineText(block: SigmaBlock | undefined) {
  if (!block || !(block.type==="paragraph" || block.type==="heading")) return;
  return block.children.map(n=>n.type==="text" ? n.text : "").join("");
}

/** Offsets count the same UTF-16 text units as DOM ranges, excluding math node views. */
export function moveTextPins(next: SigmaDocument, before: SigmaDocument) {
  const shapes=inkShapes(next);
  if (before.content===next.content || !shapes.some(s=>isInk(s) && s.props.ink.pin?.type==="text")) return next;
  const previous = new Map(before.content.map(b=>[b.id,b]));
  const existing = new Map(inkShapes(before).filter(isInk).map(s=>[s.id,s.props.ink.pin]));
  const current = new Map(next.content.map(b=>[b.id,b]));
  const edits=new Map<string,{start:number;oldEnd:number;delta:number}|null>();
  let changed=false;
  const result=shapes.map(s=>{
    if (!isInk(s)) return s;
    const pin=s.props.ink.pin;
    const original=existing.get(s.id);
    if (pin?.type!=="text" || original?.type!=="text" || original.offset!==pin.offset || original.blockId!==pin.blockId) return s;
    const key=pin.blockId;
    if (!edits.has(key)) {
      const a=inlineText(previous.get(key)),b=inlineText(current.get(key)) ?? "";
      if (a===undefined || a===b) edits.set(key,null);
      else {
        let start=0,tail=0;
        const length=Math.min(a.length,b.length);
        while(start<length && a[start]===b[start]) start++;
        while(tail<length-start && a[a.length-tail-1]===b[b.length-tail-1]) tail++;
        edits.set(key,{start,oldEnd:a.length-tail,delta:b.length-a.length});
      }
    }
    const edit=edits.get(key);
    if (!edit || pin.offset<edit.start) return s;
    const moved=pin.offset<edit.oldEnd ? undefined : {...pin,offset:pin.offset+edit.delta};
    if (moved?.offset===pin.offset) return s;
    changed=true;
    return {...s,props:{...s.props,ink:{...s.props.ink,pin:moved}}};
  });
  return changed ? withInkShapes(next,result) : next;
}
