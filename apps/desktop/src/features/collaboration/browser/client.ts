import * as Y from "yjs";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { SigmaDocument } from "@/features/document";
import { isNotebookVersion } from "@/features/document/model/version";
import { placeStrokesOnNewSheet } from "@/lib/ink-stash";
import type { CollaborationBridge, CollaborationEvent, CollaborationProfile, PresenceParticipant, SessionInfo, SharedBackup, SharedInkState, SharedVersion } from "../model/bridge";
import type { CatalogDelta, CatalogNode } from "../model/catalog";
import { isMergeReason, readMerged, readWithEdit, SETTLE_ATTEMPTS } from "../model/merged-document";
import { isWrittenAfter } from "../model/repeated-references";
import { SharedDocument } from "../model/shared-document";
import { fromBase64, toBase64, MAX_DOCUMENT_BYTES, MAX_UPDATE_BYTES, type MemberRole, type OperationIdentity, type SaveState } from "../model/protocol";
import { ASSET_ID, CollaborationHttpError, isServerRejection, readResponseJson, readResponseBytes, responseError, syncFailureStatus, retryDelay } from "../client/transport";
import { validateAcknowledgements, validateCatalogDelta, validateSnapshot, validateSync } from "../client/response-validation";
import { encodedState, InkCopy } from "../client/ink-copy";
import { hasUnsentInk, type InkCommitTransport } from "../client/ink-outbox";
import type { InkStore } from "../client/ink-store";
import { InkSession, inkChoiceOf } from "../client/ink-session";
import { readLatestNotebook, type InkChangesPage, type InkChunksPage } from "../client/ink-sync";
import { serverVersions } from "../client/notebook-start";
import { runUpgrade, type UpgradeTarget } from "../client/upgrade-run";
import { parseInkIntent, type InkCommitAccepted, type InkIntent, type SharedNotebook } from "../model/ink-commit";
import { withAssets } from "../model/shared-images";
import { deleteAccount, previewAccountDeletion, readAccountDeletionFetchResponse, type AccountDeletionTransport } from "../model/account-deletion";
import { hasAllOf } from "../client/has-all-of";
import { createSharedBrowserStore, type BrowserSharedRecord, type SharedBrowserStore } from "./journal";
import { startShare, takeBack, type OwnNote, type StartedShare, type StartHost } from "./start";

export async function webRequest<T>(path: string, body?: unknown, actorId?: string): Promise<T> {
  const response = await fetch(path, { method: body === undefined ? "GET" : "POST", credentials: "same-origin", redirect: "error",
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(actorId ? { "X-Sigma-Actor": actorId } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw await responseError(response);
  if (actorId && response.headers.get("x-sigma-actor") !== actorId) { await response.body?.cancel(); throw new Error("ACCOUNT_CHANGED"); }
  return readResponseJson<T>(response, 24 * 1024 * 1024);
}
/** The part of a WebSocket the client uses. The iPad relays one that its native side opened. */
export interface SharedSocketLike {
  readonly readyState: number;
  send(data: string): void;
  /** Keeps the connection from being taken for an idle one, without waking the service. A socket of a page has none. */
  ping?(): void;
  close(code?: number): void;
  onopen: (() => void) | null;
  onmessage: ((message: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  onerror: (() => void) | null;
}
const SOCKET_OPEN = 1;
const COPY_EVERY_MS = 3000;
/**
 * How the client reaches the service besides JSON requests: the live socket, images and the account. The web
 * site goes through its own server (`webLinks`). Another host, such as the iPad app, supplies its own.
 */
export interface SharedLinks {
  socket(sharedDocumentId: string): SharedSocketLike | undefined;
  /** The image as a data URL. */
  getAsset(sharedDocumentId: string, id: string): Promise<string>;
  /** Sends the image of a data URL. Resolves once the server has it. */
  putAsset(sharedDocumentId: string, id: string, source: string): Promise<void>;
  /** An address the page can load the image from by itself. Without one, the client fetches it and says when it is ready. */
  assetUrl?(sharedDocumentId: string, id: string): string | undefined;
  account(actorId: string): AccountDeletionTransport;
  /** The names and pictures of people, on a host which can show the pictures. */
  people?: SharedPeople;
}
export type SharedPeople = Required<Pick<CollaborationBridge, "profile" | "updateProfile" | "setAvatar" | "clearAvatar" | "profiles">>;
type InkOptions = { kind?: "manual" | "undo" | "redo"; pairedBody?: string };
type Unsent = BrowserSharedRecord["outbox"][number];
type Entry = {
  shared: SharedDocument; record: BrowserSharedRecord; info: SessionInfo;
  tail: Promise<unknown>; syncing?: Promise<void>; socket?: SharedSocketLike;
  visible: boolean; retry?: ReturnType<typeof setTimeout>; failures: number;
  stopped?: "epoch-error" | "permission-error";
  /** The handwriting of a 2.1 material, on a host which keeps it (`SharedBrowserStore.ink`). */
  ink?: InkSession; copy?: InkCopy;
  /** The socket which has told every stroke since the last read of the handwriting. Another one, or none, may have missed some. */
  heard?: SharedSocketLike;
  /** The handwriting is the copy of an earlier visit. It is read whole: the body's edits since are not in it. */
  fromCopy?: boolean;
  /** What the others have been told of the selection here, and over which socket. */
  told?: { socket: SharedSocketLike; presence: string };
  /** The copy was written a moment ago (`keepInk`). `behind`: the server has taken more since. */
  keeping?: { timer: ReturnType<typeof setTimeout>; behind?: boolean };
  following?: Promise<SessionInfo>;
};
type Snapshot = { state: string; role: MemberRole; epoch: number };
/** What a screen has of a material, with the images which were put in on it. */
export interface ShownMaterial { document: SigmaDocument; assets: Record<string, string> }
export interface FollowOptions {
  /** What the screen has, when the journal could not take all of it. Then that is kept apart: it holds what the journal has too. */
  shown?: ShownMaterial;
  /**
   * The host tries again by itself until this has worked, and each try would keep the same apart once more. So once that is done, the new
   * version is shown even if the journal cannot take it. The next edit or exchange writes the whole record.
   */
  repeats?: boolean;
}
// A restored document or revoked subscription invalidates this open record.
// Late HTTP responses must not promote the old epoch to a writable "saved" state.
function requireCurrentRecord(entry: Entry) {
  if (entry.stopped) throw new Error(entry.stopped === "epoch-error" ? "EPOCH_CHANGED" : "READ_ONLY");
}
/**
 * An edit goes into the version it was made on, also in the moment in which that one ends: it is kept apart with the rest (`follow`).
 * Once that has begun nothing more is taken. The record of the old version would be written over that of the new one.
 */
function requireOwnVersion(entry: Entry) {
  if (entry.following) throw new Error("EPOCH_CHANGED");
  if (entry.stopped !== "epoch-error") requireCurrentRecord(entry);
}
const unavailable = (): never => { throw new Error("WEB_SHARED_ONLY"); };
/** No answer, or none of the material's own: what this device keeps of it stands in. A refusal is an answer. */
const unreachable = (error: unknown) => syncFailureStatus(error) === "offline" && !(error instanceof CollaborationHttpError && error.status < 500);
/** The web server forwards `/api/account/…` with this browser's session, and drops the session once the account is deleted. */
const accountTransport = (actorId: string): AccountDeletionTransport => async ({ method, route, body }) => readAccountDeletionFetchResponse(
  await fetch(`/api${route}`, {
    method, credentials: "same-origin", redirect: "error", signal: AbortSignal.timeout(60_000),
    headers: { "X-Sigma-Actor": actorId, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));

/** The web site's own server forwards these with this browser's session. */
export function webLinks(actorId: string): SharedLinks {
  const base = (shared: string) => `/api/collaboration/documents/${shared}`;
  const checked = async (response: Response) => {
    if (!response.ok) throw await responseError(response);
    if (response.headers.get("x-sigma-actor") !== actorId) { await response.body?.cancel(); throw new Error("ACCOUNT_CHANGED"); }
    return response;
  };
  return {
    socket(shared) {
      if (typeof location === "undefined") return undefined;
      const url = new URL(`${base(shared)}/socket`, location.origin);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("actor", actorId);
      // A browser WebSocket has these members; its handlers only take more arguments than the client passes.
      return new WebSocket(url) as unknown as SharedSocketLike;
    },
    async getAsset(shared, id) {
      const response = await checked(await fetch(`${base(shared)}/assets/${id}`, { headers: { "X-Sigma-Actor": actorId }, credentials: "same-origin", redirect: "error", signal: AbortSignal.timeout(30_000) }));
      const bytes = await readResponseBytes(response, 20 * 1024 * 1024);
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject;
        reader.readAsDataURL(new Blob([bytes as BlobPart], { type: response.headers.get("content-type") ?? "application/octet-stream" }));
      });
    },
    async putAsset(shared, id, source) {
      const bytes = await (await fetch(source)).blob();
      const response = await checked(await fetch(`${base(shared)}/assets/${id}`, { method: "PUT", body: bytes, headers: { "X-Sigma-Actor": actorId }, credentials: "same-origin", redirect: "error", signal: AbortSignal.timeout(30_000) }));
      await response.body?.cancel();
    },
    assetUrl: (shared, id) => `${base(shared)}/assets/${id}?actor=${encodeURIComponent(actorId)}`,
    account: accountTransport,
  };
}

const isUnsent = ({ record, ink }: Entry) => record.outbox.length > 0 || Boolean(ink?.list().length);
/** The edits which may go now. Those made after handwriting that is still here wait for it (`InkSession.bodyLimit`). */
function sendable(outbox: BrowserSharedRecord["outbox"], ink?: InkSession) {
  const limit = ink?.bodyLimit();
  return limit === undefined ? outbox : outbox.slice(0, outbox.findIndex(item => item.identity.operationId === limit) + 1);
}

export class BrowserSharedClient {
  readonly bridge: CollaborationBridge;
  private entries = new Map<string, Entry>();
  private listeners = new Set<(event: CollaborationEvent) => void>();
  private closed = false;
  /** Only one material is visible at a time. */
  private poll?: ReturnType<typeof setTimeout>;
  private leases = new Map<string, () => void>();
  private request: <T>(route: string, body?: unknown) => Promise<T>;
  constructor(readonly user: CollaborationProfile, private readonly store: SharedBrowserStore = createSharedBrowserStore(),
    request = <T>(route: string, body?: unknown) => webRequest<T>(`/api/collaboration${route}`, body, user.actorId),
    private readonly links: SharedLinks = webLinks(user.actorId)) {
    this.request = request;
    this.bridge = {
      info: async () => ({ configured: true, user, sessions: [...this.entries.values()].map(entry => entry.info), restrictedFileIds: [...this.entries.keys()] }),
      signInWithGoogle: async () => unavailable(), cancelSignIn: async () => {}, signOut: async () => unavailable(), start: async () => unavailable(), join: async () => unavailable(),
      update: (file, update, operation, kind, epoch, _journal, pairedInk) => this.update(file, update, operation, kind, epoch, pairedInk),
      flush: (file, online) => this.flush(file, online), approve: async () => unavailable(),
      members: file => this.request(`/documents/${this.entry(file).record.sharedDocumentId}/members`),
      invite: async () => unavailable(), changeMember: async () => unavailable(), revokeInvitation: async () => unavailable(),
      backups: file => this.request<SharedBackup[]>(`/documents/${this.entry(file).record.sharedDocumentId}/backups`),
      version: async (file, id) => {
        const version = await this.request<SharedVersion>(`/documents/${this.entry(file).record.sharedDocumentId}/backups/${encodeURIComponent(id)}`);
        return { ...version, document: parseSigmaDocument(version.document) };
      },
      backup: async () => unavailable(), restore: async () => unavailable(), reload: async () => unavailable(),
      canRestoreVersion: () => false,
      view: async file => this.visible(file), visibleFiles: async files => this.visible(files[0] ?? null),
      presence: async (file, state) => {
        const entry = this.entry(file), { socket, told } = entry, presence = JSON.stringify({ type: "awareness", state });
        if (socket?.readyState !== SOCKET_OPEN) return;
        // The session tells of it again every few seconds. What has not changed only keeps the connection.
        if (socket.ping && told?.socket === socket && told.presence === presence) { socket.ping(); return; }
        socket.send(presence);
        entry.told = { socket, presence };
      },
      end: async () => unavailable(), copy: async () => unavailable(),
      asset: (file, id, source) => this.asset(file, id, source),
      assetUrl: (file, id) => {
        const entry = this.entry(file);
        const source = entry.record.assets[id]?.source ?? this.links.assetUrl?.(entry.record.sharedDocumentId, id);
        if (source) return source;
        this.fetchAsset(file, id);
        return "";
      },
      onEvent: listener => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; },
      accountDeletion: {
        preview: actor => previewAccountDeletion(this.links.account(actor)),
        delete: (actor, consent) => deleteAccount(this.links.account(actor), consent),
      },
      ...links.people,
      ...(store.ink && {
        inkState: async (file: string) => this.inkState(file),
        queueInk: (file: string, intent: unknown, options?: InkOptions) => this.queueInk(file, parseInkIntent(intent), options),
        takeInkStash: async (file: string) => {
          const strokes = await this.entry(file).ink?.takeStash() ?? [];
          this.emitInk(file);
          return strokes;
        },
      }),
    };
  }
  private entry(file: string): Entry {
    if (this.closed) throw new Error("ACCOUNT_CHANGED");
    const entry = this.entries.get(file);
    if (!entry) throw new Error("SESSION_UNAVAILABLE");
    return entry;
  }
  private emit(event: CollaborationEvent) { if (!this.closed) this.listeners.forEach(listener => listener(event)); }
  private status(file: string, state: SaveState) {
    const entry = this.entries.get(file);
    if (!entry || this.closed) return;
    if (entry.stopped) state = entry.stopped;
    entry.info.status = state;
    entry.info.role = entry.record.role;
    this.emit({ type: "status", fileId: file, status: state, role: entry.record.role, detail: {
      pendingOperations: entry.record.outbox.length, pendingAssets: Object.values(entry.record.assets).filter(asset => asset.pending).length,
    } });
  }
  private serial<T>(entry: Entry, run: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error("ACCOUNT_CHANGED"));
    // Closing blocks new work, but already accepted edits must reach IndexedDB.
    const pending = entry.tail.catch(() => {}).then(run);
    entry.tail = pending;
    return pending;
  }
  private async acceptResponse(entry: Entry, run: () => Promise<void>): Promise<void> {
    // Leave the journal tail usable for release(). A response which is obsolete, or which cannot be taken here, is not
    // a failed write of an edit: the service has it. It must not strand the tab's exclusive lease.
    requireCurrentRecord(entry);
    const failed = await this.serial(entry, () => entry.stopped ? Promise.resolve() : run().catch((error: unknown) => ({ error })));
    if (failed) throw failed.error;
    requireCurrentRecord(entry);
  }
  async catalog(): Promise<CatalogNode[]> {
    const value = await this.request<CatalogDelta>("/catalog/delta", { since: 0, knownIds: [] });
    validateCatalogDelta(value);
    // A share which is not complete yet is still a note of this device.
    const started = await this.store.starts?.(this.user.actorId).read();
    if (this.closed) throw new Error("ACCOUNT_CHANGED");
    return value.nodes.filter(node => node.state === "active" && node.capabilities.read
      && (!started || started.complete || node.sharedDocumentId !== started.id));
  }
  /** One at a time for the account. */
  private starting: Promise<unknown> = Promise.resolve();
  private oneStart<T>(run: (host: StartHost) => Promise<T>): Promise<T> {
    const starts = this.store.starts?.(this.user.actorId) ?? unavailable();
    const next = this.starting.catch(() => {}).then(() => {
      if (this.closed) throw new Error("ACCOUNT_CHANGED");
      return run({ ...starts, request: this.request, putAsset: this.links.putAsset });
    });
    this.starting = next;
    return next;
  }
  /**
   * Makes a note of the person's own a shared material (`start.ts`). It resolves with the material open, once the service has all of it
   * and the note is gone from this device. Until then the note is untouched, and the shared items do not show it.
   */
  start(note: OwnNote): Promise<SessionInfo> {
    return this.oneStart(async host => {
      const { share, id, epoch, state, document, images } = await startShare(host, note);
      await this.store.put({ actorId: this.user.actorId, sharedDocumentId: id, epoch, state, role: "owner", outbox: [],
        assets: Object.fromEntries([...images].map(([image, source]) => [image, { source, pending: false }])) });
      const info = await this.open(id), complete: StartedShare = { ...share, complete: true };
      try {
        const all = hasAllOf(this.document(info), document);
        if (all) await host.write(complete);
        if (all && await host.letGo(complete)) { await host.write(undefined); return info; }
        // The note stays, and nothing of it is shared.
        await takeBack(host, share);
        throw new Error(all ? "NOTE_CHANGED" : "SHARE_INCOMPLETE");
      } catch (error) { await this.release(info.binding.localFileId); throw error; }
    });
  }
  /**
   * What the app ended in the middle of: the note goes if the service has all of it. If not, it stays, and nothing of it is shared.
   * A note which was written on since then stays too, beside the material: neither of the two can stand for the other any more.
   */
  settleStart(): Promise<void> {
    return this.oneStart(async host => {
      const share = await host.read();
      if (share?.complete) { await host.letGo(share); await host.write(undefined); } else if (share) await takeBack(host, share);
    });
  }
  async open(id: string): Promise<SessionInfo> {
    if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error("INVALID_DOCUMENT_ID");
    // One writer owns the durable journal. Two tabs writing whole records would
    // otherwise overwrite each other's unsent edits while offline.
    const existing = [...this.entries.values()].find(entry => entry.record.sharedDocumentId === id);
    if (existing) return existing.info;
    const release = await this.store.acquire?.(this.user.actorId, id);
    try {
      if (this.closed) throw new Error("ACCOUNT_CHANGED");
      const info = await this.openRecord(id);
      if (release) this.leases.set(id, release);
      return info;
    } catch (error) { release?.(); throw error; }
  }
  private async snapshot(id: string): Promise<Snapshot> {
    const snapshot = await this.request<Snapshot>(`/documents/${id}/snapshot`);
    if (this.closed) throw new Error("ACCOUNT_CHANGED");
    validateSnapshot(snapshot, id);
    return snapshot;
  }
  /** The material as the service has it now, only to look into it: it is not opened, and nothing of it is kept on this device. */
  async preview(id: string): Promise<SigmaDocument> {
    const shared = new SharedDocument(fromBase64((await this.snapshot(id)).state, MAX_DOCUMENT_BYTES));
    try { return shared.project() as unknown as SigmaDocument; } finally { shared.destroy(); }
  }
  /** `from`: the server's version, to go on with whatever this device has of the material. `held`: that, where the material is open. */
  private async openRecord(id: string, from?: Snapshot, held?: FollowOptions & { record: BrowserSharedRecord }): Promise<SessionInfo> {
    const cached = held?.record ?? await this.store.get(this.user.actorId, id);
    if (cached && (cached.actorId !== this.user.actorId || cached.sharedDocumentId !== id)) throw new Error("ACCOUNT_CHANGED");
    const snapshot = from ?? await this.snapshot(id).catch((error: unknown) => {
      if (this.store.ink && cached && unreachable(error)) return undefined;
      throw error;
    });
    const { epoch, role, state } = snapshot ?? cached!;
    const kept = !from && cached?.epoch === epoch ? cached : undefined;
    const shared = new SharedDocument(fromBase64(state, MAX_DOCUMENT_BYTES));
    const own = kept && fromBase64(kept.state, MAX_DOCUMENT_BYTES);
    if (snapshot && own) shared.applyUpdate(own);
    if (shared.identity().sharedDocumentId !== id || shared.identity().epoch !== epoch) { shared.destroy(); throw new Error("INVALID_SNAPSHOT_RESPONSE"); }
    // What this device never sent can be such that it needs something beside what the others wrote since.
    const isOthers = own && isWrittenAfter(Y.encodeStateVectorFromUpdate(own)), needs: Unsent[] = [];
    const settle = () => {
      const { document, settled } = readMerged(shared, isOthers);
      if (settled) needs.push(this.ownEdit(settled.update));
      return document;
    };
    const document = settle(), file = document.docId;
    const record: BrowserSharedRecord = { actorId: this.user.actorId, sharedDocumentId: id, epoch, state: "", role,
      outbox: kept?.outbox ?? [],
      // An image that was never sent belongs to the edits that are kept apart.
      assets: Object.fromEntries(Object.entries(cached?.assets ?? {}).filter(([, asset]) => kept || !asset.pending)) };
    const read = isNotebookVersion(document.version) && this.store.ink ? await this.readInk(record, Boolean(snapshot)) : undefined;
    const apart = Boolean(cached && !kept) && await this.keepApart(cached!, held?.shown);
    const handwriting = read && { ...read, ink: await this.openInk(record, read.accepted) };
    // The strokes are read after the body: what the body has since goes with them.
    if (read && !read.fromCopy) { shared.applyUpdate(read.accepted.body.snapshot()); settle(); }
    record.outbox = [...record.outbox, ...needs];
    record.state = toBase64(shared.snapshot());
    await this.store.put(record).catch((error: unknown) => { if (!apart || !held?.repeats) throw error; });
    if (this.closed) { shared.destroy(); throw new Error("ACCOUNT_CHANGED"); }
    const info: SessionInfo = { binding: { sharedDocumentId: id, localFileId: file, docId: document.docId, epoch: record.epoch, protocol: 1 }, state: record.state, role: record.role,
      status: record.outbox.length || handwriting?.ink.list().length ? "local-saved" : snapshot ? "saved" : "offline",
      actorId: this.user.actorId, assets: Object.fromEntries(Object.entries(record.assets).map(([id, value]) => [id, value.source])) };
    this.entries.get(file)?.shared.destroy();
    const entry: Entry = { shared, record, info, tail: Promise.resolve(), visible: false, failures: 0,
      ink: handwriting?.ink, copy: handwriting?.copy, fromCopy: handwriting?.fromCopy };
    this.entries.set(file, entry);
    if (!entry.fromCopy) this.keepInk(entry);
    return info;
  }
  /**
   * What a record of another version holds that was never sent goes into a document of the person's own, with its images. The server
   * goes on without it: the edits were made on a version which it no longer has, or it refuses them. False: there was nothing.
   */
  private async keepApart(record: BrowserSharedRecord, shown?: ShownMaterial): Promise<boolean> {
    const { actorId, sharedDocumentId: id, epoch, assets } = record;
    const store = this.store.ink?.(actorId, id, epoch);
    const unsent = Boolean(shown) || record.outbox.length > 0 || Boolean(store && await hasUnsentInk(store, { stash: true }));
    if (unsent) {
      if (!this.store.keepCopy) throw new Error("EPOCH_CHANGED");
      await this.store.keepCopy(await withAssets(shown?.document ?? await this.readRecord(record, store),
        asset => shown?.assets[asset] ?? assets[asset]?.source ?? this.links.getAsset(id, asset)));
    }
    try { for (const name of await store?.names() ?? []) await store!.remove(name); }
    // What stays there is in the document too. To begin again would keep it twice.
    catch (error) { if (!unsent) throw error; }
    return unsent;
  }
  /** The material as a record has it: with the handwriting that was never sent, and the strokes set aside on a page of their own. */
  private async readRecord(record: BrowserSharedRecord, store: InkStore | undefined): Promise<SigmaDocument> {
    const { sharedDocumentId: id, epoch } = record;
    const shared = new SharedDocument(fromBase64(record.state, MAX_DOCUMENT_BYTES));
    try {
      const document = parseSigmaDocument(shared.project());
      if (!store || !isNotebookVersion(document.version)) return document;
      const accepted = await new InkCopy(store).read(id, epoch)
        ?? { sharedDocumentId: id, epoch, body: new SharedDocument(shared.snapshot()), units: new Map(), revisions: new Map() };
      const ink = await this.openInk(record, accepted);
      return placeStrokesOnNewSheet(ink.project(shared, true), ink.stash());
    } finally { shared.destroy(); }
  }
  private async hasUnsent({ actorId, sharedDocumentId, epoch, outbox }: BrowserSharedRecord): Promise<boolean> {
    return outbox.length > 0 || Boolean(this.store.ink && await hasUnsentInk(this.store.ink(actorId, sharedDocumentId, epoch)));
  }
  /** Edits of an earlier visit which the server has not taken. */
  async unsent(id: string): Promise<boolean> {
    const record = await this.store.get(this.user.actorId, id);
    return Boolean(record && await this.hasUnsent(record));
  }
  private inkTransport({ sharedDocumentId: id, epoch }: BrowserSharedRecord): InkCommitTransport {
    return {
      latest: () => readLatestNotebook(id, epoch, body => this.request<InkChunksPage>(`/documents/${id}/chunks`, body)),
      choice: inkChoiceOf,
      wake: after => void setTimeout(() => void this.again(id), after),
      post: async request => {
        try { return { status: "ok", accepted: await this.request<InkCommitAccepted>(`/documents/${id}/ink/commit`, request) }; }
        catch (error) {
          if (!isServerRejection(error)) throw error;
          return { status: "refused", error: error.message, chunkIds: error.details.chunkIds };
        }
      },
    };
  }
  /** One more exchange, for a material which is still open. One that is under way may have begun too early. */
  private async again(id: string) {
    const [file, entry] = [...this.entries].find(([, { record }]) => record.sharedDocumentId === id) ?? [];
    await entry?.syncing?.catch(() => {});
    if (file && entry?.visible && !this.closed) await this.flush(file).catch(() => {});
  }
  /** The handwriting that the server has taken. Without a connection, the copy of the last visit. */
  private async readInk(record: BrowserSharedRecord, online: boolean) {
    const { actorId, sharedDocumentId: id, epoch } = record;
    const copy = new InkCopy(this.store.ink!(actorId, id, epoch));
    const kept = async (error: unknown) => {
      const accepted = unreachable(error) && await copy.read(id, epoch);
      if (!accepted) throw error;
      return { accepted, copy, fromCopy: true };
    };
    return online ? this.inkTransport(record).latest().then(accepted => ({ accepted, copy, fromCopy: false }), kept)
      : kept(new Error("NETWORK_UNAVAILABLE"));
  }
  /**
   * The handwriting of a material which holds it, with the parts the desktop app sends it with. An edit that takes a page away is queued here again
   * when the app stopped before its handwriting was.
   */
  private async openInk(record: BrowserSharedRecord, accepted: SharedNotebook): Promise<InkSession> {
    const ink = await InkSession.open(this.store.ink!(record.actorId, record.sharedDocumentId, record.epoch), accepted, this.inkTransport(record));
    for (const item of record.outbox) if (item.ink) await this.pairInk(record, item, ink);
    record.outbox = record.outbox.map(({ update, identity }) => ({ update, identity }));
    return ink;
  }
  /**
   * Goes on with the server's version: someone put an earlier one back or moved the material to a later format, or the server refuses what this
   * device sends. What it has not taken is kept apart (`keepApart`). The host stops input first, and shows the session which comes back.
   */
  follow(file: string, { shown, repeats }: FollowOptions = {}): Promise<SessionInfo> {
    const entry = this.entry(file);
    return entry.following ??= (async () => {
      const { sharedDocumentId: id, epoch } = entry.record;
      const snapshot = await this.snapshot(id);
      this.disconnect(entry);
      // The host has what a failed write was to keep (`shown`), and none comes after it.
      await entry.syncing?.catch(() => {}); await entry.tail.catch(() => {});
      const { record, ink } = entry;
      // The server can also end a connection to the version it still has. Then it takes the edits, and nothing has to be kept apart.
      return this.openRecord(id, entry.stopped === "epoch-error" && snapshot.epoch === epoch && !shown ? undefined : snapshot,
        { record, repeats, shown: shown && { ...shown, document: placeStrokesOnNewSheet(shown.document, ink?.stash() ?? []) } });
    })().finally(() => { entry.following = undefined; });
  }
  /** The formats of materials which the service takes: 2.1 holds handwriting, and 2.2 the papers which are drawn for one sheet. */
  async versions(): Promise<string[]> {
    return serverVersions(await this.request<unknown>("/contract"));
  }
  /**
   * Moves a material to a later format for everyone. The host stops input first, and then shows the new version (`follow`).
   * As on the desktop, strokes whose page is gone have to be placed or left first: they are not part of the material.
   */
  async upgrade(file: string, target: UpgradeTarget): Promise<void> {
    const entry = this.entry(file);
    const { sharedDocumentId, epoch } = entry.record;
    if (entry.ink?.stash().length) throw new Error("DOCUMENT_BUSY");
    await runUpgrade({
      contract: () => this.request<unknown>("/contract"),
      post: request => this.request(`/documents/${sharedDocumentId}/upgrade`, request),
      current: async () => {
        await this.flush(file, true);
        const { update, revision } = await this.request<{ update: string; revision: number }>(`/documents/${sharedDocumentId}/sync`,
          { protocol: 1, epoch, vector: toBase64(entry.shared.vector()) });
        await this.receive(file, update, { operationId: crypto.randomUUID(), actorId: "remote", kind: "manual" });
        return { sharedDocumentId, epoch, revision, pending: entry.record.outbox.length + (entry.ink?.list().length ?? 0),
          document: parseSigmaDocument(entry.shared.project()) };
      },
    }, target);
  }
  /** The handwriting on a page goes before the page does, and comes back when the page may not go (`InkSession.bodyRefused`). */
  private async pairInk({ outbox }: BrowserSharedRecord, { identity: { operationId, kind }, ink: intent }: BrowserSharedRecord["outbox"][number], ink: InkSession) {
    if (ink.paired(operationId)) return;
    const before = outbox[outbox.findIndex(item => item.identity.operationId === operationId) - 1]?.identity.operationId;
    await ink.queue(intent!, before ?? null, { kind: kind === "ai" ? "manual" : kind, pairedBody: operationId });
  }
  private ownEdit(update: Uint8Array): Unsent {
    return { update: toBase64(update), identity: { actorId: this.user.actorId, operationId: crypto.randomUUID(), kind: "manual" } };
  }
  private async update(file: string, encoded: string, operationId: string, kind: "manual" | "undo" | "redo", epoch: number, pairedInk?: InkIntent): Promise<void> {
    const entry = this.entry(file);
    requireOwnVersion(entry);
    await this.serial(entry, async () => {
      if (epoch !== entry.record.epoch) throw new Error("EPOCH_CHANGED");
      if (entry.record.role === "viewer") throw new Error("READ_ONLY");
      if (pairedInk && !entry.ink) throw new Error("INK_UNAVAILABLE");
      const candidate = new SharedDocument(entry.shared.snapshot());
      try {
        // The screen may not have what others wrote since: it hears of what the edit needs beside that.
        const { settled, update } = readWithEdit(candidate, fromBase64(encoded, MAX_UPDATE_BYTES));
        const identity = { actorId: this.user.actorId, operationId, kind };
        const item = { update: settled ? toBase64(update) : encoded, identity };
        const next = { ...entry.record, state: toBase64(candidate.snapshot()), outbox: [...entry.record.outbox, item] };
        if (pairedInk) {
          // One write keeps both. Until the handwriting is queued to go first, a sync under way does not see the edit.
          const paired = { ...item, ink: pairedInk };
          await this.store.put({ ...next, outbox: [...entry.record.outbox, paired] });
          await this.pairInk(next, paired, entry.ink!);
        }
        await this.store.put(next);
        entry.record = next;
        entry.shared.applyUpdate(update);
        if (settled) this.emit({ type: "update", fileId: file, epoch, update: encoded, marks: toBase64(settled.update), identity });
        this.status(file, "local-saved");
      } finally { candidate.destroy(); }
    });
    if (pairedInk) this.emitInk(file);
    if (!this.closed) void this.flush(file).catch(() => {});
  }
  /** What a screen shows of the handwriting: the server's, with this device's on top until it is sent. */
  private inkState(file: string): SharedInkState | null {
    const { ink } = this.entry(file);
    return ink ? {
      chunks: [...ink.accepted.units].map(([id, unit]) => ({ id, state: encodedState(unit), revision: ink.accepted.revisions.get(id) ?? 0 })),
      pending: ink.pending(), stash: ink.stash(),
    } : null;
  }
  private emitInk(file: string) {
    const ink = this.entries.get(file)?.ink;
    if (ink) this.emit({ type: "ink", fileId: file, pending: ink.list().length, stash: ink.stash().length });
  }
  private async queueInk(file: string, intent: InkIntent, options: InkOptions = {}): Promise<void> {
    const entry = this.entry(file);
    requireOwnVersion(entry);
    await this.serial(entry, async () => {
      const { ink, record: { role, outbox } } = entry;
      if (!ink) throw new Error("INK_UNAVAILABLE");
      if (role === "viewer") throw new Error("READ_ONLY");
      // The page's edit brought it (`update`).
      if (options.pairedBody && (ink.paired(options.pairedBody) || !outbox.some(item => item.identity.operationId === options.pairedBody))) return;
      const before = outbox.filter(item => item.identity.operationId !== options.pairedBody).at(-1);
      await ink.queue(intent, before?.identity.operationId ?? null, options);
      this.status(file, "local-saved");
    });
    this.emitInk(file);
    if (!this.closed) void this.flush(file).catch(() => {});
  }
  private async receive(file: string, update: string, identity: OperationIdentity): Promise<void> {
    const entry = this.entry(file);
    let isSettled = false;
    await this.acceptResponse(entry, async () => {
      const bytes = fromBase64(update, MAX_DOCUMENT_BYTES);
      const candidate = new SharedDocument(entry.shared.snapshot());
      try {
        candidate.applyUpdate(bytes);
        // The server's document can always be read: what cannot is an edit waiting on this device beside it.
        const { settled } = readMerged(candidate, isWrittenAfter(entry.shared.vector()));
        if (candidate.identity().epoch !== entry.record.epoch || candidate.identity().sharedDocumentId !== entry.record.sharedDocumentId) throw new Error("EPOCH_CHANGED");
        const next = { ...entry.record, state: toBase64(candidate.snapshot()), outbox: settled ? [...entry.record.outbox, this.ownEdit(settled.update)] : entry.record.outbox };
        await this.store.put(next);
        entry.record = next;
        entry.shared.applyUpdate(bytes);
        entry.ink?.applyBody(bytes);
        if (settled) entry.shared.applyUpdate(settled.update);
        this.emit({ type: "update", fileId: file, epoch: entry.record.epoch, update, ...(settled && { marks: toBase64(settled.update) }), identity });
        isSettled = Boolean(settled);
      } finally { candidate.destroy(); }
    });
    if (isSettled) void this.flush(file).catch(() => {});
  }
  async flush(file: string, online = false): Promise<void> {
    const entry = this.entry(file);
    try { await entry.tail; }
    catch { /* Who wrote what could not be stored has heard of that. The exchange tries the journal again: it must not stop for good. */ }
    if (!entry.syncing) {
      if (entry.visible) clearTimeout(this.poll);
      entry.syncing = this.synchronize(file).then(() => {
        // A socket can stay open without delivering an edit or an epoch change. As on desktop,
        // reconcile after a minute without an exchange, even when nobody types on this device.
        if (!entry.visible || this.closed || entry.stopped) return;
        this.poll = setTimeout(() => {
          if (entry.visible && !entry.retry && !entry.stopped && !this.closed && this.entries.get(file) === entry)
            void this.flush(file).catch(() => {});
        }, 60_000);
      }).catch(error => {
        const status = syncFailureStatus(error);
        // The server never goes back to an earlier version: asking it again gets the same answer.
        if (status === "epoch-error") entry.stopped ??= status;
        this.status(file, status);
        this.retry(file, error);
        throw error;
      }).finally(() => { entry.syncing = undefined; });
    } else if (entry.visible && !entry.socket && !entry.retry) {
      // The tab may have hidden and come back while that sync was still in flight.
      this.connect(file);
    }
    const sent = await entry.syncing.then(() => true, error => {
      if (online) throw error;
      return false;
    });
    // An edit made in the moment the sync ended is in the journal only. Nothing else would send it.
    if (sent && isUnsent(entry) && this.entries.get(file) === entry) await this.flush(file, online);
  }
  private async synchronize(file: string): Promise<void> {
    const entry = this.entry(file);
    requireCurrentRecord(entry);
    this.status(file, "syncing");
    const prefix = `/documents/${entry.record.sharedDocumentId}`;
    this.connect(file);
    const result = await this.request<{ update: string; role: MemberRole; epoch: number }>(`${prefix}/sync`, { protocol: 1, epoch: entry.record.epoch, vector: toBase64(entry.shared.vector()) });
    validateSync(result, entry.record.epoch);
    await this.acceptResponse(entry, async () => {
      const next = { ...entry.record, role: result.role };
      await this.store.put(next);
      entry.record = next;
    });
    await this.receive(file, result.update, { operationId: crypto.randomUUID(), actorId: "remote", kind: "manual" });
    if (entry.ink) await this.catchUpInk(file, entry.ink);
    if (entry.record.role === "viewer" && isUnsent(entry)) throw new Error("READ_ONLY");
    // What fails here is tried again at the next exchange. It must not keep the user's edits from being sent.
    if (entry.ink && entry.record.role !== "viewer") await this.acceptResponse(entry, () => entry.ink!.settlePages().catch(() => {}));
    // An edit can be journaled during any PUT or POST below. Only publish the
    // edits from the same journal snapshot as the images just uploaded.
    do {
      const round = entry.record;
      for (const [id, asset] of Object.entries(round.assets)) {
        if (!asset.pending) continue;
        requireCurrentRecord(entry);
        await this.links.putAsset(entry.record.sharedDocumentId, id, asset.source);
        await this.acceptResponse(entry, async () => {
          const next = { ...entry.record, assets: { ...entry.record.assets, [id]: { ...asset, pending: false } } };
          await this.store.put(next); entry.record = next;
        });
      }
      if (entry.ink) await this.sendInk(file, entry.ink);
      for (const operation of sendable(round.outbox, entry.ink)) {
        requireCurrentRecord(entry);
        const operationId = operation.identity.operationId;
        const theirs = await this.sendEdit(entry, operation).catch(async (error: unknown) => {
          if (entry.ink && await this.returnInk(file, entry.ink, operationId, error)) await this.sendInk(file, entry.ink).catch(() => {});
          throw error;
        });
        if (theirs) await this.receive(file, toBase64(theirs), { operationId: crypto.randomUUID(), actorId: "remote", kind: "manual" });
        await this.acceptResponse(entry, async () => {
          const next = { ...entry.record, outbox: entry.record.outbox.filter(item => item.identity.operationId !== operationId) };
          await this.store.put(next); entry.record = next;
          entry.ink?.applyBody(fromBase64(operation.update, MAX_UPDATE_BYTES));
          await entry.ink?.bodyAccepted(operationId);
        });
      }
    } while (isUnsent(entry));
    requireCurrentRecord(entry);
    this.keepInk(entry);
    entry.failures = 0;
    this.status(file, isUnsent(entry) ? "local-saved" : "saved");
  }
  /** The body can name a layer whose socket message never arrived. The renderer keeps
   * the previous body until it has that layer, so fetch the missing chunks even on the same socket. */
  private async catchUpInk(file: string, ink: InkSession) {
    const entry = this.entry(file);
    const socket = entry.socket?.readyState === SOCKET_OPEN ? entry.socket : undefined;
    if (socket && entry.heard === socket && ink.whole()) return;
    // From here on: a stroke that `connect` cannot take while this is read takes it back, and is read with the next exchange.
    entry.heard = socket;
    try {
      if (entry.fromCopy) await ink.refresh();
      else await ink.catchUp(body => this.request<InkChangesPage>(`/documents/${entry.record.sharedDocumentId}/chunks`, body));
      requireCurrentRecord(entry);
    } catch (error) { entry.heard = undefined; throw error; }
    entry.fromCopy = false;
    this.emitInk(file);
  }
  /** Sends the handwriting whose edits before it are taken, in the order it was written (`InkSession.flush`). */
  private async sendInk(file: string, ink: InkSession) {
    const entry = this.entry(file);
    const result = await ink.flush(operationId => entry.record.outbox.some(item => item.identity.operationId === operationId),
      request => this.receive(file, request.body!, { operationId: request.operationId, actorId: "remote", kind: request.kind }));
    this.emitInk(file);
    requireCurrentRecord(entry);
    if (result.status === "lost") throw new Error("INK_COMMIT_LOST");
    if (result.status === "reload") throw new Error("EPOCH_CHANGED");
    if (result.status === "stopped") throw new CollaborationHttpError(result.error, 400, 0, { action: "ink", operationId: result.operationId });
  }
  /** The server keeps a page whose handwriting has gone ahead of it: the handwriting comes back. */
  private async returnInk(file: string, ink: InkSession, operationId: string, error: unknown) {
    if (!isServerRejection(error) || syncFailureStatus(error) !== "sync-rejected" || !await ink.bodyRefused(operationId, null)) return false;
    this.emitInk(file);
    return true;
  }
  /**
   * What the server has taken, for the next time without a connection. Losing one is no loss of anyone's work. A part of a written
   * page is close to a megabyte, so while the hand goes on it is written now and then, and not with every stroke.
   */
  private keepInk(entry: Entry) {
    if (!entry.ink) return;
    if (entry.keeping) { entry.keeping.behind = true; return; }
    entry.keeping = { timer: setTimeout(() => this.keptInk(entry), COPY_EVERY_MS) };
    void this.serial(entry, () => entry.copy!.write(entry.ink!.accepted)).catch(() => {});
  }
  private keptInk(entry: Entry) {
    const { keeping } = entry;
    clearTimeout(keeping?.timer); entry.keeping = undefined;
    if (keeping?.behind) this.keepInk(entry);
  }
  /**
   * Sends an edit. One that the server refuses for what it makes together with another writer's (`settleMerge`) goes with what the
   * two need, made on the server's document, under an id of its own. Returns what this device lacks of the document then.
   */
  private async sendEdit({ record, shared }: Entry, { identity, update }: Unsent): Promise<Uint8Array | undefined> {
    const prefix = `/documents/${record.sharedDocumentId}`;
    let sent = { ...identity, update }, theirs: Uint8Array | undefined;
    for (let attempt = 0; ; attempt++) {
      const refusal = await this.request(`${prefix}/updates`, { protocol: 1, epoch: record.epoch, operations: [sent] })
        .then(result => validateAcknowledgements(result, [sent.operationId]), (error: unknown) => {
          if (attempt === SETTLE_ATTEMPTS || !(error instanceof CollaborationHttpError) || !isMergeReason(error.details.reason)) throw error;
          return error;
        });
      if (!refusal) return theirs;
      const document = new SharedDocument(fromBase64((await this.snapshot(record.sharedDocumentId)).state, MAX_DOCUMENT_BYTES));
      try {
        sent = { ...identity, operationId: crypto.randomUUID(), update: toBase64(readWithEdit(document, fromBase64(update, MAX_UPDATE_BYTES)).update) };
        theirs = document.difference(shared.vector());
      } catch {
        // The two cannot be read together with that either: the server means something else.
        throw refusal;
      } finally { document.destroy(); }
    }
  }
  private connect(file: string) {
    const entry = this.entry(file);
    if (!entry.visible || entry.stopped || entry.socket) return;
    const socket = this.links.socket(entry.record.sharedDocumentId);
    if (!socket) return;
    entry.socket = socket;
    const current = () => !this.closed && entry.visible && entry.socket === socket && this.entries.get(file) === entry;
    const catchUp = async () => {
      // HTTP need not wait for a socket. But the first diff may predate this
      // subscription. Joining a still-pending flush would reuse that stale diff.
      try { await entry.syncing; } catch { return; } // Preserve the normal retry/backoff on failure.
      if (!current() || !["saved", "local-saved"].includes(entry.info.status)) return;
      void this.flush(file).catch(() => {});
    };
    const ended = (code: number) => {
      if (!current()) return;
      entry.socket = undefined;
      // Who else is there is not known until the next connection.
      this.emit({ type: "roster", fileId: file, ownClientId: "", participants: [] });
      this.keptInk(entry);
      if (code === 4409 || code === 4403) {
        entry.stopped = code === 4409 ? "epoch-error" : "permission-error";
        clearTimeout(entry.retry); entry.retry = undefined;
      }
      this.status(file, entry.stopped ?? "offline");
      if (!entry.stopped) this.retry(file);
    };
    /** The service's first word on a connection (`ready`) says which epoch the connection is of. */
    let greeted = false;
    socket.onopen = catchUp;
    socket.onmessage = message => {
      if (!current()) return;
      try {
        if (typeof message.data !== "string" || message.data.length > MAX_DOCUMENT_BYTES * 1.4) throw new Error("PAYLOAD_LIMIT");
        const event = JSON.parse(message.data);
        if (event.type === "ready" && Number.isInteger(event.epoch)) {
          if (event.epoch !== entry.record.epoch) { ended(4409); socket.close(); return; }
          greeted = true;
        }
        if (event.type === "update" && typeof event.update === "string" && typeof event.identity?.operationId === "string") {
          // What comes before `ready` is read with what else is new. It can be of the next epoch, and fits this one too: where it
          // removes text, what was written there and not sent yet would go from the record, and so from the copy (`keepApart`).
          if (greeted) void this.receive(file, event.update, event.identity).catch(() => this.status(file, "save-error"));
          else void catchUp();
        }
        if (event.type === "inkUpdate" && entry.ink && typeof event.chunkId === "string" && typeof event.update === "string" && Number.isInteger(event.seq)) {
          // A chunk this device does not know yet is read with what else is new. So is what comes before `ready`: a stroke of the
          // next epoch takes the mark of this one away from its chunk, which then could not be read any more.
          if (greeted && entry.ink.applyChunk(event)) { this.emitInk(file); this.keepInk(entry); }
          else { entry.heard = undefined; void catchUp(); }
        }
        if (event.type === "role" && ["owner", "admin", "editor", "viewer"].includes(event.role)) {
          void this.serial(entry, async () => {
            const next = { ...entry.record, role: event.role }; await this.store.put(next); entry.record = next; this.status(file, entry.info.status);
          }).catch(() => this.status(file, "save-error"));
        }
        if (event.type === "roster" && typeof event.ownClientId === "string" && Array.isArray(event.participants)) {
          const own = event.participants.find((participant: PresenceParticipant) => participant.clientId === event.ownClientId);
          if (own && own.actorId !== this.user.actorId) { socket.close(); this.status(file, "permission-error"); return; }
          this.emit({ type: "roster", fileId: file, ownClientId: event.ownClientId, participants: event.participants as PresenceParticipant[] });
        }
      } catch { socket.close(1002); }
    };
    socket.onclose = event => ended(event.code);
    socket.onerror = () => { if (current()) this.status(file, "offline"); };
  }
  private retry(file: string, error?: unknown) {
    const entry = this.entries.get(file);
    if (!entry?.visible || this.closed || entry.retry || ["permission-error", "epoch-error", "sync-rejected"].includes(entry.info.status)) return;
    entry.retry = setTimeout(() => { entry.retry = undefined; if (!this.closed && entry.visible) void this.flush(file).catch(() => {}); }, retryDelay(++entry.failures, error));
  }
  visible(file: string | null) {
    for (const [id, entry] of this.entries) {
      if (file !== id || this.closed) { this.disconnect(entry); continue; }
      entry.visible = true;
      void this.flush(id).catch(() => {});
    }
  }
  /** Images being fetched, and when one last failed: an image is fetched once at a time, and not again at once. */
  private fetching = new Map<string, number>();
  private fetchAsset(file: string, id: string) {
    const key = `${file}/${id}`, failed = this.fetching.get(key);
    if (failed !== undefined && (failed === 0 || Date.now() - failed < 30_000)) return;
    this.fetching.set(key, 0);
    void this.asset(file, id).then(() => {
      this.fetching.delete(key);
      this.emit({ type: "asset-ready", fileId: file, assetId: id });
    }, () => { this.fetching.set(key, Date.now()); });
  }
  private async asset(file: string, id: string, source?: string): Promise<string> {
    if (!ASSET_ID.test(id)) throw new Error("INVALID_ASSET_ID");
    const entry = this.entry(file);
    if (source) {
      requireOwnVersion(entry);
      if (entry.record.role === "viewer") throw new Error("READ_ONLY");
      if (!/^data:image\/(png|jpeg|webp|gif|svg\+xml)[;,]/i.test(source) || source.length > 28 * 1024 * 1024) throw new Error("INVALID_ASSET");
      await this.serial(entry, async () => {
        const next = { ...entry.record, assets: { ...entry.record.assets, [id]: { source, pending: true } } };
        await this.store.put(next); entry.record = next;
      });
      return source;
    }
    const cached = entry.record.assets[id];
    if (cached) return cached.source;
    const data = await this.links.getAsset(entry.record.sharedDocumentId, id);
    await this.serial(entry, async () => {
      // The record can be another version's by now (`follow`). It is not written over with the one that this image was read for.
      if (entry.following || this.entries.get(file) !== entry) return;
      const next = { ...entry.record, assets: { ...entry.record.assets, [id]: { source: data, pending: false } } }; await this.store.put(next); entry.record = next;
    });
    return data;
  }
  private disconnect(entry: Entry) {
    if (entry.visible) clearTimeout(this.poll);
    entry.visible = false;
    this.keptInk(entry);
    clearTimeout(entry.retry); entry.retry = undefined;
    const socket = entry.socket; entry.socket = undefined; socket?.close();
  }
  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.poll);
    for (const entry of this.entries.values()) {
      clearTimeout(entry.retry); clearTimeout(entry.keeping?.timer); entry.socket?.close();
      await entry.syncing?.catch(() => {}); await entry.tail.catch(() => {}); entry.shared.destroy();
    }
    this.leases.forEach(release => release()); this.leases.clear();
    this.listeners.clear(); this.entries.clear();
  }
  async release(file: string): Promise<void> {
    const entry = this.entry(file);
    this.disconnect(entry);
    await entry.syncing?.catch(() => {}); await entry.tail;
    this.entries.delete(file); entry.shared.destroy();
    this.leases.get(entry.record.sharedDocumentId)?.(); this.leases.delete(entry.record.sharedDocumentId);
  }
  /** The material as this device has it, with its handwriting on a host which keeps that. */
  document(info: SessionInfo): SigmaDocument {
    const { shared, ink } = this.entry(info.binding.localFileId);
    return ink ? ink.project(shared, true) : parseSigmaDocument(shared.project());
  }
}
