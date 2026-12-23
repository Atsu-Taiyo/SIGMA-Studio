import type { SharingServices } from "@/components/workspace/WorkspaceSharingDialog";
import type { BrowserSharedClient } from "@/features/collaboration/browser/client";
import type { OwnNote } from "@/features/collaboration/browser/start";
import { CollaborationHttpError, isServerRejection, syncFailureStatus } from "@/features/collaboration/client/transport";
import type { SessionInfo } from "@/features/collaboration/model/bridge";
import type { ServerCollaborationCapabilities, SharedTargetRef } from "@/features/collaboration/model/catalog";
import { withAssets } from "@/features/collaboration/model/shared-images";
import type { InkStroke, SigmaDocument } from "@/features/document";
import { placeStrokesOnNewSheet } from "@/lib/ink-stash";
import type { CatalogMember, SharedCatalogStatus } from "@/lib/runtime/shared-catalog";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { opened, printsTitle } from "../sections";
import { fromTrial } from "../trial-notes";
import { withKept } from "./draft";
import { callNative, nativeRequest, type AccountState } from "./native";

/** What the sharing dialog is for: a note of the library by its handle, the note on a screen, or a material which is shared already. */
export type SharingItem = { name: string } & ({ note: string } | { screen: string } | { shared: string });
/** Where the app finds a note of this iPad. */
export type NotePlace = { id: string } | { session: string };

/** A note as the app opens it (`OpenNote.tsx`), with the strokes which its file does not have yet. */
export async function readNote(actorId: string, place: NotePlace): Promise<OwnNote> {
  const { json, name, strokes, mark } = await callNative<{ json: string; name: string; strokes: string[]; mark: string }>("noteRead", { actorId, ...place });
  const note = withKept(opened(parseSigmaDocument(fromTrial(JSON.parse(json)))), strokes);
  return { mark, document: printsTitle(note) ? note : { ...note, metadata: { ...note.metadata, title: name } } };
}

/** An open shared material as a note of the person's own: all that anyone has written on it, with its images inside. */
export async function ownNoteOf(client: BrowserSharedClient, info: SessionInfo): Promise<SigmaDocument> {
  const file = info.binding.localFileId;
  // What the service refuses is in the note. Without the service, the note could lack what others wrote.
  await client.flush(file, true).catch((error: unknown) => { if (!isServerRejection(error)) throw error; });
  // Strokes whose place is gone are not in the material any more, and wait for a word of the person.
  const stash = (await client.bridge.inkState?.(file))?.stash as InkStroke[] | undefined;
  let missing: unknown;
  const note = await withAssets(placeStrokesOnNewSheet(client.document(info), stash ?? []), image => client.bridge.asset(file, image).catch((error: unknown) => {
    // An image which the service does not have is lost already.
    if (!(error instanceof CollaborationHttpError && error.status === 404)) missing = error;
    throw error;
  }));
  if (missing) throw missing;
  return note;
}

export interface SharingApp {
  /** Who is signed in now, and their connection once there is one. */
  now(): { account: AccountState; client: BrowserSharedClient | null };
  end(target: SharedTargetRef, action: "stop" | "delete" | "leave"): Promise<void>;
  notes: SharingServices["notes"];
}
/**
 * What the sharing dialog of the desktop app asks of this iPad. The iPad keeps no catalogue of its own, so each answer is the
 * service's, for the account which is signed in now.
 */
export function sharingServices({ now, end, notes }: SharingApp) {
  const listeners = new Set<(status: SharedCatalogStatus) => void>();
  let capabilities: ServerCollaborationCapabilities | undefined, revision = 0, begun: string | undefined;
  const signedIn = () => {
    const { account, client } = now();
    if (!client || client.user.actorId !== account.user?.actorId) throw new Error("AUTH_REQUIRED");
    return client;
  };
  const ask = <T>(route: string, body?: unknown) => nativeRequest(signedIn().user.actorId)<T>(route, body);
  const status = async (): Promise<SharedCatalogStatus> => {
    const { account, client } = now(), actorId = account.user?.actorId ?? null;
    if (!actorId) return { state: "signed-out", actorId, revision };
    // Someone has just signed in, and the connection follows (`heard`).
    if (client?.user.actorId !== actorId) return { state: "loading", actorId: null, revision };
    try {
      capabilities = await ask<ServerCollaborationCapabilities>("/catalog/capabilities");
      return { state: "ready", actorId, revision, capabilities };
    } catch (error) { return { state: syncFailureStatus(error) === "offline" ? "offline" : "error", actorId, revision, capabilities }; }
  };
  const services: SharingServices = {
    notes, copy: text => callNative("copy", { text }),
    auth: {
      info: async () => ({ configured: now().account.configured, user: now().account.user, sessions: [], restrictedFileIds: [] }),
      signInWithGoogle: () => callNative("signIn"),
      cancelSignIn: () => callNative("cancelSignIn"),
    },
    catalog: {
      status, refresh: status, end,
      async details(target) {
        const client = signedIn(), id = target.source === "shared" ? target.shared.sharedDocumentId : begun;
        const node = id && (await client.catalog()).find(({ sharedDocumentId }) => sharedDocumentId === id);
        if (!node) return null;
        const { kind, id: catalogNodeId, ownerId, createdBy, role, capabilities, state, isShareRoot } = node;
        const ref: SharedTargetRef = { kind, catalogNodeId, sharedDocumentId: node.sharedDocumentId! };
        return { target: ref, name: node.name, members: await ask<CatalogMember[]>(`/catalog/nodes/${catalogNodeId}/members`),
          sharing: { target: ref, ownerId, createdBy, role, capabilities, state, isShareRoot, placement: ownerId === client.user.actorId ? "owned" : "incoming" } };
      },
      invite: ({ catalogNodeId }, role) => ask(`/catalog/nodes/${catalogNodeId}/invitations`, { role }),
      changeMember: ({ catalogNodeId }, userId, role) => ask(`/catalog/nodes/${catalogNodeId}/members`, { userId, role }),
      revokeInvitation: (_target, tokenHash) => ask("/catalog/invitations/revoke", { tokenHash }),
      onChange: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    },
  };
  return { services,
    /** The note of the dialog is this material from now on. */
    begin(id: string) { begun = id; },
    /** The account or the connection is another one: the dialog asks again. */
    heard() { revision++; listeners.forEach(listener => listener({ state: "loading", actorId: null, revision })); } };
}

/** What a note which cannot be shared as it is says in the dialog. */
export const startError = (error: unknown) => error instanceof Error && ["DOCUMENT_LIMIT", "PAYLOAD_LIMIT"].includes(error.message)
  ? new Error("TOO_LARGE_TO_SHARE") : error;
