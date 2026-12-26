import type { SigmaDocument } from "@/features/document";
import { collectBlocksById } from "./document-tree";
import { convertToSections } from "./notebook";
import type { SheetPlaces } from "./notebook-pages";
import { extensionOf, withExtension } from "./overlay-extensions";

/**
 * Bookmarks on the pages of a note, in the extension data of its figure layer (`overlay-extensions.ts`):
 *
 * ```
 * "sigma.bookmarks": {
 *   "<section id>":   { blocks: ["<block id>", …] },          // the first page of a section: a sheet of the note
 *   "<block id>":     { blocks: ["<block id>", …] },          // a page on which the text of a section goes on
 *   "<block id>+<n>": { blocks: ["<block id>"], after: n },   // a page on which nothing begins: n pages further down
 * }
 * ```
 *
 * No page is known by its number, which another page takes as soon as one is put in, moved or removed before it. A
 * sheet is known by its section, which stays when it is moved. A page on which the text goes on is known by blocks which
 * begin there, and is the page on which most of them are now: a few lines more or less above it do not take the
 * bookmark to its neighbour. The first page of a section has such blocks too, for the time when the section is gone
 * (joined to the one before it) or has another id (a note of version 2.0 which was copied, `derivedSectionId`).
 *
 * A row whose page was removed is kept and passed over: an undo, here or on another device, may bring the page back.
 * Only a copy of the note does without it (`withoutLostBookmarks`).
 */
export const BOOKMARKS_EXTENSION = "sigma.bookmarks";

export interface Bookmark { key: string; blocks: readonly string[]; /** Pages below the one of `blocks`. */ after?: number }
/** The page (from 0) on which each block of the body begins, in the order of the text. */
export type BlockPages = ReadonlyMap<string, number>;

/** As many blocks tell a page: enough for one of them to be there after the others were rewritten. */
const MOST_BLOCKS = 5;

function read(key: string, row: unknown): Bookmark | undefined {
  const { blocks, after } = (row ?? {}) as { blocks?: unknown; after?: unknown };
  if (!Array.isArray(blocks) || (after !== undefined && !(Number.isSafeInteger(after) && Number(after) > 0))) return;
  return { key, blocks: blocks.filter(id => typeof id === "string"), ...(after !== undefined && { after: Number(after) }) };
}

const readRows = new WeakMap<object, readonly Bookmark[]>();
/** The bookmarks of a note: the same list as long as nothing in it changes. Rows which cannot be read are passed over and kept. */
export function bookmarksOf(doc: SigmaDocument): readonly Bookmark[] {
  const rows = extensionOf(doc, BOOKMARKS_EXTENSION);
  if (!readRows.has(rows)) readRows.set(rows, Object.entries(rows).flatMap(([key, row]) => read(key, row) ?? []));
  return readRows.get(rows)!;
}

export function addBookmark(doc: SigmaDocument, { key, blocks, after }: Bookmark): SigmaDocument {
  return withExtension(doc, BOOKMARKS_EXTENSION, { ...extensionOf(doc, BOOKMARKS_EXTENSION), [key]: { blocks, ...(after && { after }) } });
}

export function removeBookmarks(doc: SigmaDocument, keys: readonly string[]): SigmaDocument {
  const rows = { ...extensionOf(doc, BOOKMARKS_EXTENSION) };
  if (!keys.some(key => key in rows)) return doc;
  for (const key of keys) delete rows[key];
  return withExtension(doc, BOOKMARKS_EXTENSION, rows);
}

/** At most `most` of them, from the first to the last. */
const spread = <T>(all: readonly T[], most: number): T[] =>
  all.length <= most ? [...all] : Array.from({ length: most }, (_, i) => all[Math.round(i * (all.length - 1) / (most - 1))]);

/** The section a page is in, and the last page of that section. */
function sectionAt(page: number, { pages, count }: Pick<SheetPlaces, "pages" | "count">) {
  const starts = [...pages], at = starts.findLastIndex(([, first]) => first <= page);
  return at < 0 ? undefined : { id: starts[at][0], first: starts[at][1], last: (starts[at + 1]?.[1] ?? count) - 1 };
}

/** A bookmark for a page (from 0), by what begins on it now. Undefined for a page of which nothing is known. */
export function bookmarkFor(page: number, places: Pick<SheetPlaces, "pages" | "count">, blocks: BlockPages): Bookmark | undefined {
  const section = sectionAt(page, places), here = [...blocks].flatMap(([id, at]) => at === page ? [id] : []);
  if (section?.first === page) return { key: section.id, blocks: spread(here, MOST_BLOCKS) };
  if (here.length) return { key: here[0], blocks: spread(here, MOST_BLOCKS) };
  // What goes on there began further up: the last of it, or the section itself, when that has no text.
  const [id, at] = [...blocks].findLast(([, at]) => at < page && at >= (section?.first ?? 0)) ?? [section?.id, section?.first];
  return id === undefined || at === undefined ? undefined : { key: id + "+" + (page - at), blocks: [id], after: page - at };
}

/** The page (from 0) on which a bookmark is now, or undefined when its page is gone. */
export function pageOfBookmark({ key, blocks, after = 0 }: Bookmark, places: Pick<SheetPlaces, "pages" | "count">, begins: BlockPages): number | undefined {
  const start = places.pages.get(key);
  if (start !== undefined) return start;
  const votes = new Map<number, number>();
  for (const id of blocks) {
    const page = begins.get(id) ?? places.pages.get(id);
    if (page !== undefined) votes.set(page, (votes.get(page) ?? 0) + 1);
  }
  if (!votes.size) return undefined;
  const most = Math.max(...votes.values()), page = Math.min(...[...votes].flatMap(([page, votes]) => votes === most ? [page] : []));
  // It never leaves its section, also when that has become shorter.
  return after ? Math.min(page + after, sectionAt(page, places)?.last ?? places.count - 1) : page;
}

/** The note without the bookmarks whose pages are gone: for a copy of it. In the note itself an undo may bring them back. */
export function withoutLostBookmarks(doc: SigmaDocument): SigmaDocument {
  const bookmarks = bookmarksOf(doc);
  if (!bookmarks.length) return doc;
  const there = collectBlocksById(convertToSections(doc).content);
  return removeBookmarks(doc, bookmarks.filter(({ key, blocks }) => ![key, ...blocks].some(id => there.has(id))).map(({ key }) => key));
}
