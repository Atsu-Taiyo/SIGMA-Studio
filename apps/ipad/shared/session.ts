import { sameValue } from "@/features/collaboration/model/value";
import type { SigmaDocument } from "@/features/document";
import { bodyBlocks, isPageSection } from "@/features/document/model/page-section";
import { isVersionUpgrade, requiredSigmaDocVersion } from "@/features/document/model/version";
import { DocumentChangeRefused, type DocumentSession } from "@/features/document-session/contracts";
import { inkShapes } from "@/lib/notebook-ink";
import { for20, opened } from "../sections";

/** What an edit is: the material before it and after it. */
export interface Change { before: SigmaDocument; after: SigmaDocument }

/** A paper was chosen and nothing was written. If it is turned down, there is nothing to keep. */
export function choosesPaper({ before, after }: Change): boolean {
  const papers = ({ content, pageLayout }: SigmaDocument) =>
    [pageLayout?.background ?? "none", content.flatMap(block => isPageSection(block) && block.background ? [[block.id, block.background]] : [])];
  const written = (doc: SigmaDocument) => [bodyBlocks(doc.content), inkShapes(doc)];
  return !sameValue(papers(before), papers(after)) && sameValue(written(before), written(after));
}

/**
 * A shared material as the editor of this app sees it.
 *
 * One which holds handwriting is shown with the starts of its pages, as a note of one's own, so that what is written on the paper
 * belongs to its sheet. They go into the material with the first edit; looking at it writes nothing. One of version 2.0 stays so.
 * What needs a later version than the material has is refused, and `newer` gets it: handwriting, ruled paper or a page with a paper
 * of its own in 2.0, and the papers which are drawn for one sheet before 2.2. Nothing which was written is lost.
 */
export function materialSession(session: DocumentSession, newer: (change: Change) => void): DocumentSession {
  const shown = new WeakMap<SigmaDocument, SigmaDocument>(), kept = new WeakMap<SigmaDocument, SigmaDocument>();
  const show = (material: SigmaDocument) => {
    const known = shown.get(material);
    if (known) return known;
    const next = opened(material);
    shown.set(material, next); kept.set(next, material);
    return next;
  };
  const change: DocumentSession["change"] = (before, after, options) => {
    const material = kept.get(before) ?? before, plain = before.version === "2.0" ? for20(after) : after;
    if (!plain || isVersionUpgrade(before.version, requiredSigmaDocVersion(plain))) {
      newer({ before: material, after });
      throw new DocumentChangeRefused("NEWER_VERSION");
    }
    if (before.version !== "2.0") return show(session.change(material, after, options));
    // A sheet added here is a page break in the material.
    const pages = options?.pages && (for20(options.pages) ?? undefined);
    return session.change(before, after.version === "2.0" ? after : plain, options && { ...options, pages });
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
