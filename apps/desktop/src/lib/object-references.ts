import type { OverlayExtensions, OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";
import { isPageSection } from "@/features/document/model/page-section";
import { isInk } from "@/features/drawing";
import { createId } from "@/lib/id";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";

/**
 * Where to look for more about something on the paper: a page on the web, another place of this note or of
 * another note, or a book that cannot be linked to.
 *
 * The rows are kept in the extension data of the figure layer (`OverlaySnapshot.extensions`), which every
 * reader of SigmaDoc 2.0 already keeps as it is: no field of a shape or a block changes, and a reader that
 * does not know them saves them back untouched.
 *
 * ```
 * "sigma.references": { "<row key>": { owner: "shape:<id>" | "block:<id>" | "ink:<key>", order, kind, ... } }
 * "sigma.ink-groups": { "<key>": { strokes: { "<stroke id>": true } } }
 * ```
 *
 * Each row is one entry of one map that is created once, so two devices that each add a row keep both: in the
 * shared model, maps two devices create at the same moment under the same name keep only one of them, and a
 * map per figure would be created by both. Rows are in order by `order`. No object here has an `id`: the
 * shared model takes every such object for a thing of its own.
 *
 * Handwriting is named by a key of its own and lists its strokes. A stroke gets a new id when it is cut by the
 * eraser and, in SigmaDoc 2.1, when it moves to another chunk; whoever gives the new ids tells `followStrokes`.
 * The group outlives all of its strokes and keeps its rows.
 *
 * Rows of something that is gone are kept (a device or an undo may bring it back) and passed over. They are
 * only left out of a copy of the note (`withoutLostReferences`).
 */
export const REFERENCES_EXTENSION = "sigma.references";
export const INK_GROUPS_EXTENSION = "sigma.ink-groups";

/** What a reference is attached to. */
export type ReferenceOwner =
  | { type: "shape"; shapeId: string }
  | { type: "block"; blockId: string }
  | { type: "ink"; key: string };

/** A place of a note. Without anything set, the note itself. */
export interface ReferencePlace {
  shapeId?: string;
  blockId?: string;
  /** The page (`PageSection.id`). */
  sectionId?: string;
  /** Handwriting, by the key of its group. */
  ink?: string;
}

export type ReferenceRow = { order: number } & (
  | { kind: "url"; url: string; title?: string }
  | ({ kind: "place"; label?: string;
      /** Another note: its `docId`, or `catalog_<id>` for a shared one (as in `DocumentReference`). Absent: this note. */
      note?: string; noteTitle?: string } & ReferencePlace)
  | { kind: "source"; title: string; page?: string; problem?: string }
);
export type Reference = ReferenceRow & { key: string; owner: string };
/** A row to add: its place in the order is the next one unless given. */
export type ReferenceInput = ReferenceRow extends infer Row ? Row extends ReferenceRow ? Omit<Row, "order"> & { order?: number } : never : never;

type Rows = Record<string, ReferenceRow & { owner: string }>;
type InkGroups = Record<string, { strokes: Record<string, true> }>;

const MAX_TEXT = 2000;
const text = (value: unknown, max = MAX_TEXT): value is string => typeof value === "string" && value.length > 0 && value.length <= max;
const optionalText = (value: unknown) => value === undefined || text(value);
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

export function ownerKey(owner: ReferenceOwner): string {
  return owner.type === "shape" ? `shape:${owner.shapeId}` : owner.type === "block" ? `block:${owner.blockId}` : `ink:${owner.key}`;
}
export function parseOwnerKey(key: string): ReferenceOwner | undefined {
  const at = key.indexOf(":"), type = key.slice(0, at), rest = key.slice(at + 1);
  if (at < 1 || !rest) return;
  if (type === "shape") return { type, shapeId: rest };
  if (type === "block") return { type, blockId: rest };
  if (type === "ink") return { type, key: rest };
}
const nameOf = (owner: ReferenceOwner | string) => typeof owner === "string" ? owner : ownerKey(owner);

/** Only http and https: a link must not run anything. */
export function safeWebUrl(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_TEXT) return;
  try {
    const url = new URL(trimmed);
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password && url.hostname) return url.href;
  } catch { /* not a URL */ }
}

export function readReferenceRow(value: unknown): ReferenceRow | undefined {
  if (!isRecord(value) || typeof value.order !== "number" || !Number.isFinite(value.order)) return;
  const { order } = value;
  if (value.kind === "url") {
    const url = text(value.url) ? safeWebUrl(value.url) : undefined;
    return url && optionalText(value.title) ? { kind: "url", url, order, ...(value.title ? { title: value.title as string } : {}) } : undefined;
  }
  if (value.kind === "source") {
    if (!text(value.title) || !optionalText(value.page) || !optionalText(value.problem)) return;
    return { kind: "source", title: value.title, order, ...pick(value, ["page", "problem"]) };
  }
  if (value.kind === "place") {
    const fields = ["label", "note", "noteTitle", "shapeId", "blockId", "sectionId", "ink"] as const;
    if (!fields.every(field => optionalText(value[field]))) return;
    return { kind: "place", order, ...pick(value, fields) };
  }
}
function pick<K extends string>(value: Record<string, unknown>, keys: readonly K[]): Partial<Record<K, string>> {
  return Object.fromEntries(keys.flatMap(key => typeof value[key] === "string" ? [[key, value[key]]] : [])) as Partial<Record<K, string>>;
}

function extension<T>(doc: SigmaDocument, name: string): T {
  const value = doc.pageLayout?.overlay?.overlaySnapshot?.extensions?.[name];
  return (isRecord(value) ? value : {}) as T;
}
const rowsOf = (doc: SigmaDocument) => extension<Rows>(doc, REFERENCES_EXTENSION);
const groupsOf = (doc: SigmaDocument) => extension<InkGroups>(doc, INK_GROUPS_EXTENSION);
function withExtension(doc: SigmaDocument, name: string, value: Record<string, unknown>): SigmaDocument {
  const withShapes = withInkShapes(doc, inkShapes(doc));
  const layout = withShapes.pageLayout!, snapshot = layout.overlay!.overlaySnapshot!;
  const extensions: OverlayExtensions = { ...snapshot.extensions };
  if (Object.keys(value).length) extensions[name] = value as OverlayExtensions[string];
  else delete extensions[name];
  const next = { ...snapshot, extensions };
  if (!Object.keys(extensions).length) delete (next as { extensions?: OverlayExtensions }).extensions;
  return { ...withShapes, version: doc.version, pageLayout: { ...layout, overlay: { ...layout.overlay, overlaySnapshot: next } } };
}

/** All rows which can be read, in order. Rows which cannot be read are passed over and kept. */
function allReferences(doc: SigmaDocument): Reference[] {
  return Object.entries(rowsOf(doc)).flatMap(([key, value]) => {
    const row = readReferenceRow(value), owner = isRecord(value) && text(value.owner) ? value.owner : undefined;
    return row && owner && parseOwnerKey(owner) ? [{ ...row, key, owner }] : [];
  }).sort((a, b) => a.order - b.order || (a.key < b.key ? -1 : 1));
}

/** The rows of `owner`, in order. */
export function referencesOf(doc: SigmaDocument, owner: ReferenceOwner | string): Reference[] {
  const name = nameOf(owner);
  return allReferences(doc).filter(row => row.owner === name);
}

/** The strokes of handwriting which has rows or is pointed at. */
export function inkMembers(doc: SigmaDocument, key: string): string[] {
  const strokes = groupsOf(doc)[key]?.strokes;
  return isRecord(strokes) ? Object.keys(strokes) : [];
}

export function addReference(doc: SigmaDocument, owner: ReferenceOwner, row: ReferenceInput, key = createId("ref")): SigmaDocument {
  const name = ownerKey(owner);
  const order = row.order ?? Math.max(0, ...referencesOf(doc, name).map(r => r.order + 1));
  const read = readReferenceRow({ ...row, order });
  if (!read) return doc;
  return withExtension(doc, REFERENCES_EXTENSION, { ...rowsOf(doc), [key]: { owner: name, ...read } });
}

export function removeReference(doc: SigmaDocument, key: string): SigmaDocument {
  const rows = { ...rowsOf(doc) };
  if (!(key in rows)) return doc;
  delete rows[key];
  return withExtension(doc, REFERENCES_EXTENSION, rows);
}

/** The group of handwriting made of `strokeIds`: the one which has exactly these strokes, or a new one. */
export function inkOwner(doc: SigmaDocument, strokeIds: readonly string[]): { doc: SigmaDocument; owner: ReferenceOwner } {
  const wanted = new Set(strokeIds);
  for (const key of Object.keys(groupsOf(doc))) {
    const members = inkMembers(doc, key);
    if (members.length === wanted.size && members.every(id => wanted.has(id))) return { doc, owner: { type: "ink", key } };
  }
  const key = createId("ink").replace(/[^A-Za-z0-9_-]/g, "");
  return { owner: { type: "ink", key }, doc: withInkGroup(doc, key, strokeIds) };
}
/** `doc` with a group of handwriting `key` made of `strokeIds`. A group that is there already is left as it is. */
export function withInkGroup(doc: SigmaDocument, key: string, strokeIds: readonly string[]): SigmaDocument {
  const groups = groupsOf(doc);
  if (isRecord(groups[key])) return doc;
  return withExtension(doc, INK_GROUPS_EXTENSION, { ...groups, [key]: { strokes: Object.fromEntries(strokeIds.map(id => [id, true as const])) } });
}

/** Strokes were cut into pieces, or got new ids: the handwriting they belonged to keeps them. */
export function followStrokes(doc: SigmaDocument, pieces: ReadonlyMap<string, readonly { id: string }[]>): SigmaDocument {
  const groups = groupsOf(doc);
  let changed = false;
  const next: InkGroups = {};
  for (const [key, group] of Object.entries(groups)) {
    const listed = isRecord(group?.strokes) ? Object.keys(group.strokes) : [];
    if (!listed.some(id => pieces.get(id)?.length)) { next[key] = group; continue; }
    const strokes: Record<string, true> = {};
    for (const id of listed) {
      const now = pieces.get(id);
      // A stroke erased as a whole stays listed: an undo, here or on another device, can bring it back.
      if (!now?.length) strokes[id] = true; else for (const piece of now) strokes[piece.id] = true;
    }
    next[key] = { ...group, strokes };
    changed = true;
  }
  return changed ? withExtension(doc, INK_GROUPS_EXTENSION, next) : doc;
}

/** A figure was cut, and goes on as a piece with an id of its own (`renamed`): so do the rows on it and those which point to it. */
export const followShapes = (doc: SigmaDocument, renamed: ReadonlyMap<string, string>): SigmaDocument =>
  follow(doc, ({ shapeId }) => shapeId && renamed.get(shapeId));

/** Handwriting becomes one figure (`shapeId`), as when it is made a formula: the rows on it and those which point to it go on with that. `doc` still has the strokes. */
export function followIntoShape(doc: SigmaDocument, strokeIds: ReadonlySet<string>, shapeId: string): SigmaDocument {
  const keys = Object.keys(groupsOf(doc));
  if (!keys.length) return doc;
  const present = new Set(inkShapes(doc).map(s => s.id));
  const whole = new Set(keys.filter(key => {
    const strokes = inkMembers(doc, key).filter(id => present.has(id));
    return strokes.length > 0 && strokes.every(id => strokeIds.has(id));
  }));
  return follow(doc, ({ ink }) => ink && whole.has(ink) ? shapeId : undefined);
}

/** Rows on something and those which point to it go on with the figure which it is now (`became`). */
function follow(doc: SigmaDocument, became: (place: ReferencePlace) => string | undefined): SigmaDocument {
  const rows = Object.entries(rowsOf(doc));
  const next = rows.map(([key, row]): typeof rows[number] => {
    const read = readReferenceRow(row), owner = read && text(row.owner) ? parseOwnerKey(row.owner) : undefined;
    const from = owner && became(owner.type === "shape" ? { shapeId: owner.shapeId } : owner.type === "ink" ? { ink: owner.key } : {});
    const to = read?.kind === "place" && !read.note ? became(read) : undefined;
    if (!from && !to) return [key, row];
    const now = { ...row, ...(from && { owner: ownerKey({ type: "shape", shapeId: from }) }), ...(to && { shapeId: to }) };
    if (to && "ink" in now) delete now.ink;
    return [key, now];
  });
  return next.some(([, row], i) => row !== rows[i][1]) ? withExtension(doc, REFERENCES_EXTENSION, Object.fromEntries(next)) : doc;
}

/**
 * Shapes and handwriting were copied (`renamed`: old id → new id). The copies get the rows of what they were
 * copied from, each with a new key. A copy into another note points to the places of the note it came from.
 */
export function copyReferences(doc: SigmaDocument, source: CopiedReferences | undefined, renamed: ReadonlyMap<string, string>): SigmaDocument {
  if (!source) return doc;
  let next = doc;
  const into = (row: ReferenceRow): ReferenceInput => row.kind === "place" && !row.note && source.docId !== doc.docId
    ? { ...row, note: source.docId, ...(source.title ? { noteTitle: source.title } : {}) } : row;
  for (const { owner, rows, strokes } of source.owners) {
    let target: ReferenceOwner | undefined;
    if (owner.type === "shape" && renamed.has(owner.shapeId)) target = { type: "shape", shapeId: renamed.get(owner.shapeId)! };
    else if (owner.type === "ink") {
      const copies = (strokes ?? []).flatMap(id => renamed.has(id) ? [renamed.get(id)!] : []);
      if (!copies.length) continue;
      const made = inkOwner(next, copies);
      next = made.doc;
      target = made.owner;
    }
    if (!target) continue;
    for (const row of rows) next = addReference(next, target, into(readReferenceRow(row)!));
  }
  return next;
}

export interface CopiedReferences {
  docId: string;
  title?: string;
  owners: { owner: ReferenceOwner; rows: Reference[]; strokes?: string[] }[];
}
/** The rows which go along with a copy of `ids`. Handwriting goes along when all of its strokes still there are copied. */
export function referencesToCopy(doc: SigmaDocument, ids: readonly string[]): CopiedReferences | undefined {
  const taken = new Set(ids), present = new Set(inkShapes(doc).map(s => s.id));
  const owners: CopiedReferences["owners"] = [];
  for (const [name, rows] of groupByOwner(allReferences(doc))) {
    const owner = parseOwnerKey(name)!;
    if (owner.type === "shape" && taken.has(owner.shapeId)) owners.push({ owner, rows });
    if (owner.type === "ink") {
      const strokes = inkMembers(doc, owner.key).filter(id => present.has(id));
      if (strokes.length && strokes.every(id => taken.has(id))) owners.push({ owner, rows, strokes });
    }
  }
  return owners.length ? { docId: doc.docId, title: doc.metadata.title, owners } : undefined;
}
function groupByOwner(rows: readonly Reference[]): Map<string, Reference[]> {
  const by = new Map<string, Reference[]>();
  for (const row of rows) by.set(row.owner, [...(by.get(row.owner) ?? []), row]);
  return by;
}

/** Everything which has rows and is there now, with the shapes it is. Rows of what is gone are passed over. */
export function referencedOwners(doc: SigmaDocument): { owner: ReferenceOwner; references: Reference[]; shapes: OverlayShape[] }[] {
  const shapes = new Map(inkShapes(doc).map(s => [s.id, s]));
  const blocks = blockIds(doc.content);
  return Array.from(groupByOwner(allReferences(doc)), ([name, references]) => {
    const owner = parseOwnerKey(name)!;
    const on = owner.type === "shape" ? [shapes.get(owner.shapeId)].filter(s => !!s)
      : owner.type === "ink" ? inkMembers(doc, owner.key).flatMap(id => shapes.get(id) ?? []) : [];
    return owner.type === "block" ? blocks.has(owner.blockId) && { owner, references, shapes: on } : on.length > 0 && { owner, references, shapes: on };
  }).filter(entry => !!entry);
}

/** The owner of what is chosen: one figure, or handwriting (made an owner when it has none yet). */
export function ownerOfChoice(doc: SigmaDocument, chosen: readonly OverlayShape[]): { doc: SigmaDocument; owner: ReferenceOwner } | undefined {
  const parts = chosen.filter(s => s.type !== "group");
  if (!parts.length) return;
  if (parts.length === 1 && !isInk(parts[0])) return { doc, owner: { type: "shape", shapeId: parts[0].id } };
  if (parts.every(isInk)) return inkOwner(doc, parts.map(s => s.id));
  // Figures and handwriting chosen together: the figure in front of them.
  const figure = parts.findLast(s => !isInk(s));
  return figure && { doc, owner: { type: "shape", shapeId: figure.id } };
}

/** The place of what is chosen, for a reference to it. */
export function placeOfChoice(doc: SigmaDocument, chosen: readonly OverlayShape[]): { doc: SigmaDocument; place: ReferencePlace } | undefined {
  const made = ownerOfChoice(doc, chosen);
  if (!made) return;
  const { owner } = made;
  return { doc: made.doc, place: owner.type === "shape" ? { shapeId: owner.shapeId } : owner.type === "ink" ? { ink: owner.key } : { blockId: owner.blockId } };
}

export type PlaceState = "found" | "missing";
/** Whether a place of this note is still there. */
export function findPlace(doc: SigmaDocument, place: ReferencePlace): PlaceState {
  if (place.shapeId) return inkShapes(doc).some(s => s.id === place.shapeId) ? "found" : "missing";
  if (place.ink) {
    const present = new Set(inkShapes(doc).map(s => s.id));
    return inkMembers(doc, place.ink).some(id => present.has(id)) ? "found" : "missing";
  }
  if (place.blockId) return blockIds(doc.content).has(place.blockId) ? "found" : "missing";
  if (place.sectionId) return doc.content.some(b => isPageSection(b) && b.id === place.sectionId) ? "found" : "missing";
  return "found";
}

/**
 * The same note without the rows of what is gone, and without groups of handwriting none of whose strokes are
 * there. Only for a copy of the note (duplicate, export): in the note itself an undo may bring them back.
 */
export function withoutLostReferences(doc: SigmaDocument): SigmaDocument {
  const shapes = new Set(inkShapes(doc).map(s => s.id)), blocks = blockIds(doc.content);
  const groups: InkGroups = {};
  for (const key of Object.keys(groupsOf(doc))) {
    const strokes = inkMembers(doc, key).filter(id => shapes.has(id));
    if (strokes.length) groups[key] = { strokes: Object.fromEntries(strokes.map(id => [id, true as const])) };
  }
  const rows: Rows = {};
  for (const [key, row] of Object.entries(rowsOf(doc))) {
    const owner = isRecord(row) && typeof row.owner === "string" ? parseOwnerKey(row.owner) : undefined;
    if (owner && (owner.type === "shape" ? shapes.has(owner.shapeId) : owner.type === "block" ? blocks.has(owner.blockId) : owner.key in groups)) rows[key] = row;
  }
  if (!Object.keys(rowsOf(doc)).length && !Object.keys(groupsOf(doc)).length) return doc;
  return withExtension(withExtension(doc, INK_GROUPS_EXTENSION, groups), REFERENCES_EXTENSION, rows);
}

function blockIds(blocks: readonly SigmaBlock[]): Set<string> {
  const ids = new Set<string>();
  const visit = (value: unknown) => {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!isRecord(value)) return;
    if (typeof value.id === "string" && typeof value.type === "string") ids.add(value.id);
    for (const [key, child] of Object.entries(value)) if (key !== "children" || Array.isArray(child)) visit(child);
  };
  visit(blocks);
  return ids;
}
