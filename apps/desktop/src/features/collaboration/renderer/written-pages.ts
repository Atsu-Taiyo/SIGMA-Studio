import * as Y from "yjs";
import type { SigmaDocument } from "@/features/document";
import { followIdReferences } from "@/features/document/model/id-references";
import { isPageSection, sectionOfBlocks } from "@/features/document/model/page-section";
import { allInkStrokes, figureSection, inkOwners } from "@/lib/notebook-ink";
import { isSuppliedPage } from "../model/first-page";
import { LOCAL_ORIGIN, type SharedDocument } from "../model/shared-document";
import { isObject } from "../model/value";

type Step = Y.UndoManager["undoStack"][number];
type Ranges = Step["insertions"];

/** Where a figure lies, or what a comment is on. A new page moves these for others too: nobody has written there. */
const PLACE_KEYS: ReadonlySet<string | null> = new Set(["$sigma:transform", "anchor"]);

/** A part of what a step wrote or deleted. `item` has it now: deleted and brought back, it is in another one than at first. */
interface Run { client: number; clock: number; length: number; item: Y.Item; offset: number }

function listRuns({ store }: Y.Doc, ranges: Ranges): Run[] {
  const runs: Run[] = [];
  for (const [client, parts] of ranges.clients) for (const part of parts) {
    for (let { clock } = part; clock < part.clock + part.len;) {
      let item: Y.Item | Y.GC = Y.getItem(store, Y.createID(client, clock));
      let offset = clock - item.id.clock;
      let length = Math.min(item.length - offset, part.clock + part.len - clock);
      while (item instanceof Y.Item && item.redone) {
        const id: Y.ID = Y.createID(item.redone.client, item.redone.clock + offset);
        item = Y.getItem(store, id) as Y.Item | Y.GC;
        offset = id.clock - item.id.clock;
        length = Math.min(length, item.length - offset);
      }
      if (item instanceof Y.Item) runs.push({ client, clock, length, item, offset });
      clock += length;
    }
  }
  return runs;
}

function toRanges(parts: { client: number; clock: number; len: number }[]): Ranges {
  const ranges = Y.createDeleteSet();
  for (const { client, clock, len } of parts) {
    if (!ranges.clients.has(client)) ranges.clients.set(client, []);
    ranges.clients.get(client)!.push({ clock, len });
  }
  return Y.mergeDeleteSets([ranges]);
}

/** The block, figure or comment that a part belongs to, and the field of it. Without an `id`: a field of the note itself. */
function ownerOf(doc: Y.Doc, { item, offset }: Pick<Run, "item" | "offset">): { id?: string; key: string | null } {
  const value = item.content instanceof Y.ContentAny ? item.content.arr[offset] : undefined;
  // What a list shows is an entry of it.
  if (isObject(value) && typeof value.id === "string" && typeof value.token === "string") return { id: value.id, key: null };
  let field: string | null = null, key = item.parentSub, type = item.parent as Y.AbstractType<unknown>;
  while (type._item) [field, key, type] = [key, type._item.parentSub, type._item.parent as Y.AbstractType<unknown>];
  return type === doc.getMap("document") ? { key } : { id: key ?? undefined, key: field };
}

function listNames(value: unknown): string[] {
  const names: string[] = [];
  followIdReferences(value, id => { names.push(id); return id; });
  return names;
}

/**
 * What is left to take back of `step` when someone else has written on a page that it put in: the page went, and what
 * they wrote with it (MISS.md R34). The pages stay, with what others went on with (a text they typed in, a figure with a
 * line on it) and the room that was made for them. Undefined when nobody wrote on them. `ownStrokes`: the strokes that the
 * step drew or moved. A figure fixed to the paper has no page here: only the layout tells on which one it lies.
 */
export function leaveWrittenPages(shared: SharedDocument, step: Step, document: SigmaDocument, ownStrokes: ReadonlySet<string>): Step | undefined {
  const { content, comments = [] } = document;
  if (!content.some(isPageSection)) return undefined;
  const { doc } = shared;
  const entities = doc.getMap<Y.AbstractType<unknown>>("entities");
  const runs = listRuns(doc, step.insertions);
  const written = toRanges(runs.map(({ item, offset, length }) => ({ client: item.id.client, clock: item.id.clock + offset, len: length })));
  const isWritten = ({ id, lastId }: Y.Item) => Y.isDeleted(written, id) && Y.isDeleted(written, lastId);
  const isNew = (id: string) => entities.has(id) && isWritten(entities._map.get(id)!);
  const pages = new Set(content.filter(block => isPageSection(block) && isNew(block.id)).map(({ id }) => id));
  if (!pages.size) return undefined;

  const touched = new Set(runs.flatMap(run => Array.from({ length: run.item.content instanceof Y.ContentAny ? run.length : 1 }, (_, i) => ownerOf(doc, { ...run, offset: run.offset + i }).id)));
  const isOthers = (id: string) => entities.has(id) && !touched.has(id);
  const sections = sectionOfBlocks(content), owners = inkOwners(document), placedIn = shared.placedIn();
  const blocks = content.filter(({ id }) => pages.has(sections.get(id)!));
  const shapes = document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
  const isOnPages = (shapeId: string) => { const section = figureSection(document, shapeId, owners); return section === undefined || pages.has(section); };
  const figures = new Map(shapes.filter(({ id }) => isNew(id) && isOnPages(id)).map(shape => [shape.id, shape]));
  // Each block and figure of the step under its own name: whatever names a part of one leads to it.
  const wholes = inkOwners({ content: [...blocks.filter(({ id }) => isNew(id)), ...figures.values()]
    .flatMap(whole => [{ type: "pageSection", id: whole.id }, whole]) as SigmaDocument["content"] }).sectionOfNode;

  const kept = new Set<string>();
  const keep = (id: string): void => {
    const whole = pages.has(id) ? id : wholes.get(id);
    if (whole === undefined || kept.has(whole)) return;
    kept.add(whole);
    const figure = figures.get(whole);
    if (!figure) return;
    listNames(figure).forEach(keep);
    shapes.forEach(({ id, parentId }) => { if (parentId === whole) keep(id); });
  };
  const hasOthers = (type: Y.AbstractType<unknown>, ignored?: typeof PLACE_KEYS): boolean => {
    // How a text looks is in its attributes, and in items that take no room in it.
    const items = type instanceof Y.XmlText ? [] : [...type._map.values()].filter(({ parentSub }) => !ignored?.has(parentSub));
    for (let item = type._start; item; item = item.right) if (item.countable) items.push(item);
    return items.some(item => !item.deleted && (!isWritten(item) || (item.content instanceof Y.ContentType && hasOthers(item.content.type))));
  };
  for (const [part, whole] of wholes) if (isNew(part) && hasOthers(entities.get(part)!, PLACE_KEYS)) keep(whole);
  for (const { id } of blocks) if (isOthers(id) && pages.has(placedIn.get(id)?.section ?? "")) keep(sections.get(id)!);
  for (const shape of shapes) if (isOthers(shape.id)) listNames(shape).forEach(keep);
  for (const { id, anchor } of comments) if (isOthers(id)) listNames(anchor).forEach(keep);
  for (const { id, pin } of allInkStrokes(document)) if (!ownStrokes.has(id)) listNames(pin).forEach(keep);
  if (!kept.size) return undefined;

  // The places of what lies on the later pages were moved for all the pages of the step together.
  for (const page of pages) {
    keep(page);
    // Its empty paragraph too, if it would be left without any: a figure hangs on the text above it.
    const below = blocks.filter(({ id }) => sections.get(id) === page);
    const empty = below.find(block => block.type === "paragraph" && !block.children.length);
    if (empty && below.every(({ id }) => isNew(id) && !kept.has(id))) keep(empty.id);
  }
  const isKept = (id: string) => kept.has(wholes.get(id) ?? id);
  const stays = (part: Pick<Run, "item" | "offset">) => {
    const { id, key } = ownerOf(doc, part);
    return id === undefined ? key === "pageLayout" : isKept(id) || (PLACE_KEYS.has(key) && !isNew(id));
  };
  const leave = (ranges: Ranges) => toRanges(listRuns(doc, ranges).flatMap(({ client, clock, length, item, offset }) =>
    Array.from({ length }, (_, i) => i).filter(i => !stays({ item, offset: offset + i })).map(i => ({ client, clock: clock + i, len: 1 }))));
  return { ...step, insertions: leave(step.insertions), deletions: leave(step.deletions) };
}

/**
 * Takes out the page that was supplied for a text (`supplyFirstPage`) when an undo brought back the page it stands for, and the text
 * is there again: the note would begin with an empty page. It stays when strokes are on it. What is fixed to the paper is where it
 * was before the removal: it came down by a sheet with the supplied page, and the undo does not write over that. Only a page that
 * was longer than one sheet had taken it up by more. `before` and `after`: the undo.
 */
export function takeOutSparePage(shared: SharedDocument, before: SigmaDocument, after: SigmaDocument): void {
  const [spare, back] = after.content, [was, text] = before.content;
  if (!isPageSection(spare) || !isPageSection(back) || was?.id !== spare.id || !text || isPageSection(text)) return;
  if (before.content.some(({ id }) => id === back.id) || !isSuppliedPage(shared, spare.id)) return;
  if (allInkStrokes(after).some(({ pin }) => listNames(pin).includes(spare.id))) return;
  shared.doc.transact(() => { shared.doc.getMap<boolean>("deleted").set(spare.id, true); }, LOCAL_ORIGIN);
}
