import { initialNotebookBody } from "@/features/collaboration/model/ink-commit";
import { MAX_DOCUMENT_BYTES } from "@/features/collaboration/model/protocol";
import { assertJsonValue } from "@/features/collaboration/model/value";
import type { SigmaDocument } from "@/features/document";
import { prepareSharedAssets } from "./shared-assets";

/**
 * Refuses what the server would not take, before it is asked for a place. It keeps a place whose material never comes, and counts it
 * among those which the plan allows.
 */
export async function assertShareable(document: SigmaDocument): Promise<void> {
  // The images and the ink of a notebook are sent apart from its body.
  const named = await prepareSharedAssets(document, async () => {});
  const body = JSON.stringify(named.version === "2.0" ? named : initialNotebookBody(named));
  if (Buffer.byteLength(body) > MAX_DOCUMENT_BYTES) throw new Error("DOCUMENT_LIMIT");
  assertJsonValue(JSON.parse(body));
}
