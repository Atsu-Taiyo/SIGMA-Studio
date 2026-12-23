import type { SigmaDocument } from "@/features/document";
import { DocumentChangeRefused, type DocumentSession } from "@/features/document-session/contracts";
import { createId } from "@/lib/id";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { for20 } from "../sections";
import { fromTrial } from "../trial-notes";

/**
 * The note beside a shared material which takes what the material cannot hold yet: handwriting, and papers
 * of version 2.1. It is a note of its own (another `docId`), version 2.1, and it is never sent anywhere.
 *
 * The first time it is the material as it was written to, with the writing. After that, what was written is
 * added to it: new or changed figures replace theirs by id, and the paper follows the last choice.
 */
export function draftWith(draft: SigmaDocument | undefined, before: SigmaDocument, after: SigmaDocument, title: (name: string) => string): SigmaDocument {
  if (!draft) {
    return withInkShapes({ ...after, docId: createId("doc"), metadata: { ...after.metadata, title: title(after.metadata.title) } }, inkShapes(after));
  }
  const old = new Map(inkShapes(before).map(shape => [shape.id, JSON.stringify(shape)]));
  const written = inkShapes(after).filter(shape => old.get(shape.id) !== JSON.stringify(shape));
  const ids = new Set(written.map(shape => shape.id));
  const shapes = [...inkShapes(draft).filter(shape => !ids.has(shape.id)), ...written];
  const { overlay: _after, ...paper } = after.pageLayout ?? {};
  const { overlay: _before, ...was } = before.pageLayout ?? {};
  const layout = JSON.stringify(paper) === JSON.stringify(was) || !draft.pageLayout ? draft.pageLayout : { ...draft.pageLayout, ...paper, overlay: draft.pageLayout.overlay };
  return withInkShapes({ ...draft, ...(layout ? { pageLayout: layout } : {}) }, shapes);
}

export interface DraftKeeper {
  /** Adds what was refused to the draft. Resolves once it is in the file. */
  keep(before: SigmaDocument, after: SigmaDocument): Promise<void>;
}

/**
 * The shared material as the editor sees it, except that a change the material of 2.0 cannot hold is not
 * sent: it goes into the draft, and the editor says so. Nothing which was written is lost.
 */
export function guardSharedSession(session: DocumentSession, drafts: DraftKeeper, message: () => string): DocumentSession {
  const change: DocumentSession["change"] = (before, after, options) => {
    const plain = for20(after);
    if (!plain) {
      void drafts.keep(before, after).catch(() => {});
      throw new DocumentChangeRefused(message());
    }
    // A sheet added here is a page break in the material.
    return session.change(before, after.version === "2.0" ? after : plain, options);
  };
  return new Proxy(session, {
    get(target, key) {
      if (key === "change") return change;
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Writes in order, so that a later stroke never lands before an earlier one. */
export function draftKeeper(read: () => Promise<string | null>, write: (json: string) => Promise<void>,
  title: (name: string) => string, failed: () => void): DraftKeeper & { pending(): Promise<void> } {
  let tail = Promise.resolve();
  return {
    keep(before, after) {
      const run = tail.then(async () => {
        const text = await read();
        const draft = text ? fromTrial(JSON.parse(text)) as SigmaDocument : undefined;
        await write(JSON.stringify(draftWith(draft, before, after, title)));
      });
      tail = run.catch(failed);
      return run;
    },
    pending: () => tail,
  };
}
