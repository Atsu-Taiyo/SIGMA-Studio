import type { SigmaDocument } from "@/features/document";
import { isPageSection } from "@/features/document/model/page-section";
import { settleNotebookSections } from "@/lib/notebook";
import { allInkStrokes, inkOwners, inkSectionOf, mapInkStrokes } from "@/lib/notebook-ink";
import { deletedEntityIds } from "./reinserted-ids";
import type { SharedDocument } from "./shared-document";

/** The pages which a reader of `document` sees, with the ones made for a body that begins without any (`settleSections`). */
export function pagesIn(document: SigmaDocument): Set<string> {
  return new Set(settleNotebookSections(document).content.filter(isPageSection).map(({ id }) => id));
}

/** Whether a page, block or shape is in the shared body. The body is not projected: this is asked at every letter others type. */
export function entitiesIn(body: SharedDocument): (id: string) => boolean {
  const entities = body.doc.getMap("entities"), isDeleted = deletedEntityIds(body);
  return (id) => entities.has(id) && !isDeleted(id);
}

/** The ids of the strokes which an edit brings to a page, and of the ones which it takes from it. */
export type InkMoves = Map<string, { added: string[]; removed: string[] }>;

export function inkMovesByPage(read: SigmaDocument, next: SigmaDocument): InkMoves {
  const before = pagesOfStrokes(read), after = pagesOfStrokes(next), moves: InkMoves = new Map();
  const note = (page: string | undefined, kind: "added" | "removed", id: string) => {
    if (!page) return;
    if (!moves.has(page)) moves.set(page, { added: [], removed: [] });
    moves.get(page)![kind].push(id);
  };
  for (const [id, page] of before) if (after.get(id) !== page) note(page, "removed", id);
  for (const [id, page] of after) if (before.get(id) !== page) note(page, "added", id);
  return moves;
}

function pagesOfStrokes(document: SigmaDocument): Map<string, string | undefined> {
  const owners = inkOwners(document);
  return new Map(allInkStrokes(document).map((stroke) =>
    [stroke.id, stroke.pin.type === "sheet" ? stroke.pin.sectionId : inkSectionOf(stroke, document, owners)]));
}

/**
 * The material as it is shown: without the strokes of a removed page that the person who removed it had not seen. They reached
 * the service just after the page went, and would be drawn over another page. They stay in the shared ink until the device that
 * sent them takes them out and asks its user (`InkSession.settlePages`), or until the page is back.
 */
export function withoutStrokesOfRemovedPages(document: SigmaDocument, body: SharedDocument): SigmaDocument {
  const isDeleted = deletedEntityIds(body);
  let pages: ReadonlySet<string> | undefined;
  return mapInkStrokes(document, (stroke) => {
    const { pin } = stroke;
    return pin.type === "sheet" && isDeleted(pin.sectionId) && !(pages ??= pagesIn(document)).has(pin.sectionId) ? null : stroke;
  });
}
