import type { SigmaDocument } from "@/features/document";
import { sha256Hex } from "@/features/document/model/sha256";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { notebookSharingEnabled, sendStartingInk } from "../client/notebook-start";
import { validateCatalogDelta, validateDocumentIdentity } from "../client/response-validation";
import { CollaborationHttpError, isServerRejection } from "../client/transport";
import type { CatalogDelta } from "../model/catalog";
import { initialNotebookBody } from "../model/ink-commit";
import { toBase64 } from "../model/protocol";
import { repairIdsForSharing } from "../model/shareable-ids";
import { SharedDocument } from "../model/shared-document";
import { prepareSharedAssets } from "../model/shared-images";
import { stableValue, type ObjectValue } from "../model/value";

/** A note of the person's own which is to be shared. */
export interface OwnNote {
  document: SigmaDocument;
  /** What its file holds, in the host's own words: the note goes from this device only while its file is still that. */
  mark: string;
}

/**
 * A share which this device began, kept until the note is gone from this device. An account has one at a time. When the app ends in
 * the middle, the next start of the app takes it back, and the note is as it was (`BrowserSharedClient.settleStart`).
 */
export interface StartedShare {
  operationId: string;
  docId: string;
  mark: string;
  /** Of what is sent. The note with another content cannot go on with what the service has. */
  digest: string;
  id?: string;
  epoch?: number;
  /** The first body as it was sent. The service takes it a second time only byte for byte. */
  state?: string;
  /** The service has all of it. The note can go. */
  complete?: boolean;
}

/** Where a host which can start a share keeps the one under way, and how a note goes from it. */
export interface ShareStarts {
  read(): Promise<StartedShare | undefined>;
  write(share: StartedShare | undefined): Promise<void>;
  /** The note goes from this device. False: its file is not what `mark` says any more, and it stays. One which is gone already is true. */
  letGo(note: Pick<StartedShare, "docId" | "mark" | "id">): Promise<boolean>;
}
export interface StartHost extends ShareStarts {
  request<T>(route: string, body?: unknown): Promise<T>;
  putAsset(sharedDocumentId: string, id: string, source: string): Promise<void>;
}

/** What the service has. The images of the note are here still, and need not be fetched. */
export interface SharedNote { share: StartedShare; id: string; epoch: number; state: string; document: SigmaDocument; images: Map<string, string> }

/** The place of a new material on the service. The same operation always has the same one. */
async function placeFor(host: StartHost, { id, epoch, operationId }: StartedShare) {
  if (id && epoch) return { id, epoch };
  const place = await host.request<{ id: string; epoch: number }>("/documents", { operationId });
  validateDocumentIdentity(place);
  return { id: place.id, epoch: place.epoch };
}
function firstBody(document: SigmaDocument, sharedDocumentId: string, epoch: number): string {
  const shared = new SharedDocument(), body = document.version === "2.0" ? document : initialNotebookBody(document);
  try {
    shared.initialize(repairIdsForSharing(JSON.parse(JSON.stringify(body)) as ObjectValue).document, { sharedDocumentId, epoch });
    return toBase64(shared.snapshot());
  } finally { shared.destroy(); }
}

/**
 * Sends a note to the service as a shared material, with the parts and in the order of the desktop app: a place for it, its images,
 * its body, and then its handwriting. Each step can be sent again, so a try after a lost connection goes on where the last one
 * ended. What the service refuses is taken back.
 */
export async function startShare(host: StartHost, { document: note, mark }: OwnNote): Promise<SharedNote> {
  const images = new Map<string, string>();
  const named = await prepareSharedAssets(JSON.parse(JSON.stringify(note)) as ObjectValue, async (id, _image, source) => { images.set(id, source); });
  const document = parseSigmaDocument(repairIdsForSharing(named).document);
  // What cannot be a shared material at all ends here, before the service is asked for a place.
  firstBody(document, document.docId, 1);
  if (document.version !== "2.0" && !notebookSharingEnabled(await host.request("/contract"), document.version)) throw new Error("NEWER_FORMAT_NOT_SHAREABLE");
  const digest = sha256Hex(stableValue(document)), kept = await host.read();
  const goesOn = kept?.docId === document.docId && kept.digest === digest;
  if (kept && !goesOn) await takeBack(host, kept);
  let share: StartedShare = { ...(goesOn ? kept : { operationId: crypto.randomUUID(), docId: document.docId, digest }), mark };
  await host.write(share);
  try {
    const { id, epoch } = await placeFor(host, share);
    const state = share.state ?? firstBody(document, id, epoch);
    if (!share.complete) {
      share = { ...share, id, epoch };
      await host.write(share);
      for (const [image, source] of images) await host.putAsset(id, image, source);
      share = { ...share, state };
      await host.write(share);
      await host.request(`/documents/${id}/initialize`, { operationId: share.operationId, state });
      if (document.version !== "2.0") await sendStartingInk(document, id, epoch, (route, body) => host.request(`/documents/${id}/${route}`, body));
    }
    return { share, id, epoch, state, document, images };
  } catch (error) {
    // It would be refused again. Without an answer, the next try goes on.
    if (isServerRejection(error)) await takeBack(host, share).catch(() => {});
    throw error;
  }
}

/** The service has nothing of it, or does not let this account have it. */
const gone = (error: unknown) => {
  if (error instanceof CollaborationHttpError && [400, 403, 404, 409, 410, 413].includes(error.status)) return undefined;
  throw error;
};
/** The service lets go of a share which is not to be, and of the place it takes among what the person shares. */
export async function takeBack(host: StartHost, share: StartedShare): Promise<void> {
  const place = await placeFor(host, share).catch(gone);
  if (place) {
    const node = async () => {
      const delta = await host.request<CatalogDelta>("/catalog/delta", { since: 0, knownIds: [] });
      validateCatalogDelta(delta);
      return delta.nodes.find(({ sharedDocumentId }) => sharedDocumentId === place.id);
    };
    // Only what has a body is in the catalogue, and can be removed there.
    const found = await node() ?? await host.request(`/documents/${place.id}/initialize`,
      { operationId: share.operationId, state: firstBody(createBlankDocument(""), place.id, place.epoch) }).then(node, gone);
    if (found) await host.request(`/catalog/nodes/${found.id}/stop`, { delete: true }).catch(gone);
  }
  await host.write(undefined);
}
