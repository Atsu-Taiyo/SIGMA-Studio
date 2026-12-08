import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { createAiEditSessionDocumentDraft } from "@/lib/ai/sigma-doc-edit-schema";
import type { AiEditSessionDraft } from "@/lib/ai/sigma-doc-edit-schema";
import { collectIds, SharedDocument } from "../../src/features/collaboration/model/shared-document";
import { applyApproval, pageLayoutPrecondition, type SharedApproval } from "../../src/features/collaboration/model/approval";
import { sameValue, type ObjectValue, type Value } from "../../src/features/collaboration/model/value";

/**
 * What an approval leaves in the shared document: the value of every target it changes (`undefined`:
 * removed) and the page settings when it changes them.
 */
export interface ApprovalResult {
  targets: Map<string, ObjectValue | undefined>;
  pageLayout?: Value;
}

/**
 * The result of `approval` on `document`, worked out as the server writes it (`room.ts`): the drafts
 * replayed one after another on the document, then written through `SharedDocument.change`, which
 * separates the ids an insertion would reuse. Null when it cannot be worked out here; the caller then
 * learns the result from the server's answer.
 *
 * The server checks the approval's targets against the document it was merged on, so those targets
 * are what the approval leaves whatever else changed meanwhile. A result that differs from the server's
 * (a deleted id reused gets a random new one, a server engine that is not this app's) is never found
 * in the document, so the caller waits for the answer as it did before.
 */
export async function foreseeApprovalResult(document: SharedDocument, approval: SharedApproval): Promise<ApprovalResult | null> {
  const candidate = new SharedDocument(document.snapshot());
  try {
    const before = candidate.project();
    let after: ObjectValue;
    if (approval.draft || approval.drafts) {
      let next = parseSigmaDocument(before);
      for (const draft of (approval.drafts ?? [approval.draft]) as AiEditSessionDraft[])
        next = createAiEditSessionDocumentDraft(next, null, draft).nextDocument;
      after = JSON.parse(JSON.stringify(next)) as ObjectValue;
    } else after = await applyApproval(before, approval);
    candidate.change(before, after);
    const written = candidate.project();
    const oldTargets = collectIds(before);
    const newTargets = collectIds(written);
    const targets = new Map<string, ObjectValue | undefined>();
    for (const id of new Set([...oldTargets.keys(), ...newTargets.keys()]))
      if (!sameValue(oldTargets.get(id), newTargets.get(id))) targets.set(id, newTargets.get(id));
    const layout = pageLayoutPrecondition(written);
    return sameValue(pageLayoutPrecondition(before), layout) ? { targets } : { targets, pageLayout: layout };
  } catch {
    return null;
  } finally {
    candidate.destroy();
  }
}

/** Whether `document` holds what the approval leaves: every changed target as the approval writes it. */
export function holdsApprovalResult(document: ObjectValue, result: ApprovalResult): boolean {
  const current = collectIds(document);
  for (const [id, value] of result.targets) if (!sameValue(current.get(id), value)) return false;
  return !("pageLayout" in result) || sameValue(pageLayoutPrecondition(document), result.pageLayout);
}
