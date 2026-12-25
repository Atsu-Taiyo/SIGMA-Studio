import * as Y from "yjs";
import type { SigmaDocument } from "@/features/document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { NO_FIRST_PAGE, supplyFirstPage } from "./first-page";
import { isWrittenAfter, REPEATED_ID, separateMergedReferences } from "./repeated-references";
import type { SharedDocument } from "./shared-document";

/** What was written so that the edits of two people can be read together. `reason`: why the server refuses them without it. */
export interface Settled { update: Uint8Array; reason: typeof REPEATED_ID | typeof NO_FIRST_PAGE }

/**
 * Two people's edits, each of them right, can make a document together that nobody can read: it repeats a reference, or its text
 * comes before the first page. Writes into `shared` what makes it whole; undefined when it has neither. `isOthers` tells the text
 * of the other writer (`separateMergedReferences`).
 */
export function settleMerge(shared: SharedDocument, isOthers?: (firstCharacter: Y.ID) => boolean): Settled | undefined {
  const marks = separateMergedReferences(shared, isOthers), page = supplyFirstPage(shared);
  if (page) return { update: marks ? Y.mergeUpdates([marks, page]) : page, reason: NO_FIRST_PAGE };
  return marks && { update: marks, reason: REPEATED_ID };
}

/** The document that two people's edits make together, and what had to be written into `shared` before it could be read. */
export function readMerged(shared: SharedDocument, isOthers?: (firstCharacter: Y.ID) => boolean): { document: SigmaDocument; settled?: Settled } {
  try {
    return { document: parseSigmaDocument(shared.project()) };
  } catch (error) {
    const settled = settleMerge(shared, isOthers);
    if (!settled) throw error;
    return { document: parseSigmaDocument(shared.project()), settled };
  }
}

/**
 * Applies an edit of this device to `shared`, in which others have written since, and reads the document. `update`: the edit
 * together with what the two need (`settled`), if they need anything. It can be read by itself then, wherever `shared` is.
 */
export function readWithEdit(shared: SharedDocument, edit: Uint8Array): { document: SigmaDocument; settled?: Settled; update: Uint8Array } {
  const isOwn = isWrittenAfter(shared.vector());
  shared.applyUpdate(edit);
  const { document, settled } = readMerged(shared, (character) => !isOwn(character));
  return { document, settled, update: settled ? Y.mergeUpdates([edit, settled.update]) : edit };
}

/**
 * How many times one sync gets edits refused with what they need, by writers who keep changing the same place. The edits then wait
 * for what those writers did.
 */
export const SETTLE_ATTEMPTS = 3;
/** Whether the server refused an edit for what it makes together with another writer's, by the `reason` it gave: `settleMerge` may help. */
export const isMergeReason = (reason: string | undefined): boolean => reason === REPEATED_ID || reason === NO_FIRST_PAGE;
