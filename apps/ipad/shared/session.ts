import type { PageBackground, SigmaDocument } from "@/features/document";
import { isPageSection } from "@/features/document/model/page-section";
import { DocumentChangeRefused, type DocumentSession } from "@/features/document-session/contracts";
import { for20, opened } from "../sections";

/** What an edit is: the material before it and after it. */
export interface Change { before: SigmaDocument; after: SigmaDocument }

/** What the app does with an edit which the shared material cannot take. */
export interface Refusals {
  /** A material of version 2.0 cannot hold it: handwriting, ruled paper, or a page with a paper of its own. */
  newer(change: Change): void;
  /** A paper which is not for shared materials yet. */
  paper(): void;
}

/**
 * Papers which only a note of one's own can have so far: the shared service refuses a material with one of them. Once it takes
 * them, this and the line which uses it go away, with `Refusals.paper`.
 */
const NOT_SHARED: ReadonlySet<PageBackground> = new Set(["cornell", "halves", "checklist", "staff"]);
function choosesPaperNotShared({ before, after }: Change) {
  const papersOf = ({ content, pageLayout }: SigmaDocument) => [pageLayout?.background, ...content.map(block => isPageSection(block) ? block.background : undefined)];
  const had = new Set(papersOf(before));
  return papersOf(after).some(paper => paper && NOT_SHARED.has(paper) && !had.has(paper));
}

/**
 * A shared material as the editor of this app sees it.
 *
 * One of version 2.1 is shown with the starts of its pages, as a note of one's own, so that what is written on the paper belongs
 * to its sheet. They go into the material with the first edit; looking at it writes nothing. One of version 2.0 stays so: what it
 * cannot hold is refused, and `refusals` keeps it. Nothing which was written is lost.
 */
export function materialSession(session: DocumentSession, refusals: Refusals): DocumentSession {
  const shown = new WeakMap<SigmaDocument, SigmaDocument>(), kept = new WeakMap<SigmaDocument, SigmaDocument>();
  const show = (material: SigmaDocument) => {
    const known = shown.get(material);
    if (known) return known;
    const next = opened(material);
    shown.set(material, next); kept.set(next, material);
    return next;
  };
  const change: DocumentSession["change"] = (before, after, options) => {
    if (choosesPaperNotShared({ before, after })) { refusals.paper(); throw new DocumentChangeRefused("PAPER_NOT_SHARED"); }
    if (before.version !== "2.0") return show(session.change(kept.get(before) ?? before, after, options));
    const plain = for20(after);
    if (!plain) { refusals.newer({ before, after }); throw new DocumentChangeRefused("NEWER_VERSION"); }
    // A sheet added here is a page break in the material.
    return session.change(before, after.version === "2.0" ? after : plain, options);
  };
  const own: Partial<DocumentSession> = {
    change,
    project: () => show(session.project()),
    restore: direction => { const restored = session.restore(direction); return restored && show(restored); },
  };
  return new Proxy(session, {
    get(target, key) {
      if (key in own) return own[key as keyof DocumentSession];
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
