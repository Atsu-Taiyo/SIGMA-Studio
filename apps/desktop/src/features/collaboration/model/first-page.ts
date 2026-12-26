import * as Y from "yjs";
import type { SigmaDocument } from "@/features/document";
import { getPageMetrics, PAGE_GAP_PX } from "@/features/document/application/page-layout";
import { derivedSectionId, isPageSection } from "@/features/document/model/page-section";
import { carryFigures } from "@/lib/notebook-pages";
import { deletedEntityIds } from "./reinserted-ids";
import { LOCAL_ORIGIN, type SharedDocument } from "./shared-document";
import type { ObjectValue } from "./value";

type Entry = { id: string; token: string };
type Placement = Entry & { list: string };

/** Why the server refuses text before the first page: it checks the document as `parseSigmaDocument` does. */
export const NO_FIRST_PAGE = "custom@content.#";
/** More pages than any note has. How many it has is known to the layout only, and a page before all of them moves them alike. */
const ANY_PAGES = 10_000;

const entitiesOf = (shared: SharedDocument) => shared.doc.getMap<Y.Map<unknown>>("entities");

/**
 * The ids that a supplied page can have, one after the other. They come from the material alone, so that devices which supply it
 * at once write the same page. A removed page never comes back under its id: the next one follows from it.
 */
function* suppliedIds(docId: string): Generator<string, never> {
  for (let id = derivedSectionId("lead", docId); ; id = derivedSectionId("lead", id)) yield id;
}

/**
 * Puts a page before the text at the start of a body that has pages, and returns that edit; undefined when it begins with one.
 *
 * Two edits can take the first page from its text, each of them right: one person writes on the page while another removes it.
 * What was written stays (docs/sigma-doc-schema.md), and the server and every released app refuse a body with pages that does
 * not begin with one. So it has to be written, not only shown (`settleSections`): a device that cannot read the two together
 * neither sends its edits nor takes those of the others.
 *
 * Several devices can find this at once, each with other text at the start, and in any order. They all write one page, by its id,
 * and put it before everything that was ever listed in the body, also what is removed by now. However many write it, it is there
 * once, and what someone wrote on the removed page without a connection comes to stand behind it.
 *
 * What is fixed to the paper went up by a page with the removal, and comes down again: it is written where it lies then, not by
 * how far it moves, so that this too can be done twice.
 */
export function supplyFirstPage(shared: SharedDocument): Uint8Array | undefined {
  const before = shared.project() as unknown as SigmaDocument, { content: blocks, docId } = before;
  const page = blocks.findIndex(isPageSection);
  if (page < 1) return undefined;

  const { doc } = shared;
  const entities = entitiesOf(shared), placements = doc.getMap<Placement>("placements"), isDeleted = deletedEntityIds(shared);
  const list = doc.getMap("document").get("content") as Y.Array<Entry>;
  const entries = list.toArray();
  const start = entries.findIndex(({ id, token }) => id === blocks[0].id && placements.get(id)?.token === token);
  const removed = entries.slice(0, start).findLast(({ id }) => isDeleted(id) && entities.get(id)?.get("type") === "pageSection");
  const emptyPages = new Set(blocks.filter((block, i) => isPageSection(block) && isPageSection(blocks[i + 1] ?? block)).map(({ id }) => id));
  let { id } = blocks[page];
  // Text written at the start of a material just before it got its first pages was never on another one: that page moves up.
  // So does an earlier supplied one that others moved the text away from.
  if (removed || id !== derivedSectionId("first", docId))
    for (id of suppliedIds(docId)) if (!isDeleted(id) && (!entities.has(id) || emptyPages.has(id))) break;
  const isNew = !entities.has(id), background = removed && entities.get(removed.id)!.get("background");

  let update: Uint8Array | undefined;
  doc.once("update", (written: Uint8Array) => { update = written; });
  doc.transact(() => {
    if (isNew) entities.set(id, new Y.Map(Object.entries({ type: "pageSection", id, ...(background !== undefined && { background }) })));
    const entry = { id, token: crypto.randomUUID() };
    list.insert(0, [entry]);
    placements.set(id, { ...entry, list: "document/content" });
    if (!isNew) return;
    const after = shared.project() as unknown as SigmaDocument;
    const pages = new Map(blocks.filter(isPageSection).map((section, i) => [section.id, i]));
    const stride = getPageMetrics(before.pageLayout).page.heightPx + PAGE_GAP_PX;
    shared.change(after as unknown as ObjectValue, carryFigures(after, before, { pages, count: ANY_PAGES, stride }) as unknown as ObjectValue);
  }, LOCAL_ORIGIN);
  return update;
}

/** Whether `supplyFirstPage` made this page. */
export function isSuppliedPage(shared: SharedDocument, pageId: string): boolean {
  const entities = entitiesOf(shared), isDeleted = deletedEntityIds(shared);
  for (const id of suppliedIds(String(shared.doc.getMap("document").get("docId")))) {
    if (id === pageId) return true;
    if (!entities.has(id) && !isDeleted(id)) break;
  }
  return false;
}
