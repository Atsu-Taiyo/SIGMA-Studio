import * as Y from "yjs";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { SigmaDocument } from "@/features/document";
import type { CollaborationBridge, CollaborationEvent, CollaborationProfile, PresenceParticipant, SessionInfo, SharedBackup, SharedVersion } from "../model/bridge";
import type { CatalogDelta, CatalogNode } from "../model/catalog";
import { isMergeReason, readMerged, readWithEdit, SETTLE_ATTEMPTS } from "../model/merged-document";
import { isWrittenAfter } from "../model/repeated-references";
import { SharedDocument } from "../model/shared-document";
import { fromBase64, toBase64, MAX_DOCUMENT_BYTES, MAX_UPDATE_BYTES, type MemberRole, type OperationIdentity, type SaveState } from "../model/protocol";
import { ASSET_ID, CollaborationHttpError, readResponseJson, readResponseBytes, responseError, syncFailureStatus, retryDelay } from "../client/transport";
import { validateAcknowledgements, validateCatalogDelta, validateSnapshot, validateSync } from "../client/response-validation";
import { withAssets } from "../model/shared-images";
import { deleteAccount, previewAccountDeletion, readAccountDeletionFetchResponse, type AccountDeletionTransport } from "../model/account-deletion";
import { createSharedBrowserStore, type BrowserSharedRecord, type SharedBrowserStore } from "./journal";

export async function webRequest<T>(path: string, body?: unknown, actorId?: string): Promise<T> {
  const response = await fetch(path, { method: body === undefined ? "GET" : "POST", credentials: "same-origin", redirect: "error",
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(actorId ? { "X-Sigma-Actor": actorId } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw await responseError(response);
  if (actorId && response.headers.get("x-sigma-actor") !== actorId) { await response.body?.cancel(); throw new Error("ACCOUNT_CHANGED"); }
  return readResponseJson<T>(response, 24 * 1024 * 1024);
}
/**
 * How the client reaches the service besides JSON requests: images. The web site goes through its own server (`webLinks`).
 */
export interface SharedLinks {
  /** The image as a data URL. */
  getAsset(sharedDocumentId: string, id: string): Promise<string>;
}
type Unsent = BrowserSharedRecord["outbox"][number];
type Entry = {
  shared: SharedDocument; record: BrowserSharedRecord; info: SessionInfo;
  tail: Promise<unknown>; syncing?: Promise<void>; socket?: WebSocket;
  visible: boolean; retry?: ReturnType<typeof setTimeout>; failures: number;
  stopped?: "epoch-error" | "permission-error";
  following?: Promise<SessionInfo>;
};
type Snapshot = { state: string; role: MemberRole; epoch: number };
// A restored document or revoked subscription invalidates this open record.
// Late HTTP responses must not promote the old epoch to a writable "saved" state.
function requireCurrentRecord(entry: Entry) {
  if (entry.stopped) throw new Error(entry.stopped === "epoch-error" ? "EPOCH_CHANGED" : "READ_ONLY");
}
const unavailable = (): never => { throw new Error("WEB_SHARED_ONLY"); };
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
    async getAsset(shared, id) {
      const response = await checked(await fetch(`${base(shared)}/assets/${id}`, { headers: { "X-Sigma-Actor": actorId }, credentials: "same-origin", redirect: "error", signal: AbortSignal.timeout(30_000) }));
      const bytes = await readResponseBytes(response, 20 * 1024 * 1024);
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject;
        reader.readAsDataURL(new Blob([bytes as BlobPart], { type: response.headers.get("content-type") ?? "application/octet-stream" }));
      });
    },
  };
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
      update: (file, update, operation, kind, epoch) => this.update(file, update, operation, kind, epoch),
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
        const entry = this.entry(file);
        if (entry.socket?.readyState === WebSocket.OPEN) entry.socket.send(JSON.stringify({ type: "awareness", state }));
      },
      end: async () => unavailable(), copy: async () => unavailable(),
      asset: (file, id, source) => this.asset(file, id, source),
      assetUrl: (file, id) => this.entry(file).record.assets[id]?.source ?? `/api/collaboration/documents/${this.entry(file).record.sharedDocumentId}/assets/${id}?actor=${encodeURIComponent(this.user.actorId)}`,
      onEvent: listener => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; },
      accountDeletion: {
        preview: actor => previewAccountDeletion(accountTransport(actor)),
        delete: (actor, consent) => deleteAccount(accountTransport(actor), consent),
      },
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
    if (this.closed) throw new Error("ACCOUNT_CHANGED");
    return value.nodes.filter(node => node.state === "active" && node.capabilities.read);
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
  /** `from`: the server's version, to go on with whatever this device has of the material. */
  private async openRecord(id: string, from?: Snapshot): Promise<SessionInfo> {
    const cached = await this.store.get(this.user.actorId, id);
    if (cached && (cached.actorId !== this.user.actorId || cached.sharedDocumentId !== id)) throw new Error("ACCOUNT_CHANGED");
    const { epoch, role, state } = from ?? await this.snapshot(id);
    const kept = !from && cached?.epoch === epoch ? cached : undefined;
    const shared = new SharedDocument(fromBase64(state, MAX_DOCUMENT_BYTES));
    const own = kept && fromBase64(kept.state, MAX_DOCUMENT_BYTES);
    if (own) shared.applyUpdate(own);
    if (shared.identity().sharedDocumentId !== id || shared.identity().epoch !== epoch) { shared.destroy(); throw new Error("INVALID_SNAPSHOT_RESPONSE"); }
    // What this device never sent can be such that it needs something beside what the others wrote since.
    const { document, settled } = readMerged(shared, own && isWrittenAfter(Y.encodeStateVectorFromUpdate(own)));
    const file = document.docId;
    const record: BrowserSharedRecord = { actorId: this.user.actorId, sharedDocumentId: id, epoch, state: toBase64(shared.snapshot()), role,
      outbox: [...(kept?.outbox ?? []), ...(settled ? [this.ownEdit(settled.update)] : [])],
      // An image that was never sent belongs to the edits that are kept apart.
      assets: Object.fromEntries(Object.entries(cached?.assets ?? {}).filter(([, asset]) => kept || !asset.pending)) };
    if (cached && !kept) await this.keepApart(cached);
    await this.store.put(record);
    if (this.closed) { shared.destroy(); throw new Error("ACCOUNT_CHANGED"); }
    const info: SessionInfo = { binding: { sharedDocumentId: id, localFileId: file, docId: document.docId, epoch: record.epoch, protocol: 1 }, state: record.state, role: record.role,
      status: record.outbox.length ? "local-saved" : "saved", actorId: this.user.actorId, assets: Object.fromEntries(Object.entries(record.assets).map(([id, value]) => [id, value.source])) };
    this.entries.get(file)?.shared.destroy();
    this.entries.set(file, { shared, record, info, tail: Promise.resolve(), visible: false, failures: 0 });
    return info;
  }
  /**
   * What a record of another version holds that was never sent goes into a document of the person's own, with its images. The server
   * goes on without it: the edits were made on a version which it no longer has, or it refuses them.
   */
  private async keepApart(record: BrowserSharedRecord) {
    const { sharedDocumentId: id } = record;
    if (record.outbox.length) {
      if (!this.store.keepCopy) throw new Error("EPOCH_CHANGED");
      const shared = new SharedDocument(fromBase64(record.state, MAX_DOCUMENT_BYTES));
      try {
        const document = parseSigmaDocument(shared.project());
        await this.store.keepCopy(await withAssets(document, asset => record.assets[asset]?.source ?? this.links.getAsset(id, asset)));
      } finally { shared.destroy(); }
    }
  }
  /**
   * Goes on with the server's version: someone put an earlier one back or moved the material to a later format, or the server refuses what this
   * device sends. What it has not taken is kept apart (`keepApart`). The host stops input first, and shows the session which comes back.
   */
  follow(file: string): Promise<SessionInfo> {
    const entry = this.entry(file);
    return entry.following ??= (async () => {
      const { sharedDocumentId: id, epoch } = entry.record;
      const snapshot = await this.snapshot(id);
      this.disconnect(entry);
      await entry.syncing?.catch(() => {}); await entry.tail;
      // The server can also end a connection to the version it still has. Then it takes the edits, and nothing has to be kept apart.
      return this.openRecord(id, entry.stopped === "epoch-error" && snapshot.epoch === epoch ? undefined : snapshot);
    })().finally(() => { entry.following = undefined; });
  }
  private ownEdit(update: Uint8Array): Unsent {
    return { update: toBase64(update), identity: { actorId: this.user.actorId, operationId: crypto.randomUUID(), kind: "manual" } };
  }
  private async update(file: string, encoded: string, operationId: string, kind: "manual" | "undo" | "redo", epoch: number): Promise<void> {
    const entry = this.entry(file);
    // What was written in the moment the version changed is taken too: it is kept apart with the rest (`follow`).
    if (entry.stopped !== "epoch-error" || entry.following) requireCurrentRecord(entry);
    await this.serial(entry, async () => {
      if (epoch !== entry.record.epoch) throw new Error("EPOCH_CHANGED");
      if (entry.record.role === "viewer") throw new Error("READ_ONLY");
      const candidate = new SharedDocument(entry.shared.snapshot());
      try {
        // The screen may not have what others wrote since: it hears of what the edit needs beside that.
        const { settled, update } = readWithEdit(candidate, fromBase64(encoded, MAX_UPDATE_BYTES));
        const identity = { actorId: this.user.actorId, operationId, kind };
        const next = { ...entry.record, state: toBase64(candidate.snapshot()), outbox: [...entry.record.outbox, { update: settled ? toBase64(update) : encoded, identity }] };
        await this.store.put(next);
        entry.record = next;
        entry.shared.applyUpdate(update);
        if (settled) this.emit({ type: "update", fileId: file, epoch, update: encoded, marks: toBase64(settled.update), identity });
        this.status(file, "local-saved");
      } finally { candidate.destroy(); }
    });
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
        if (settled) entry.shared.applyUpdate(settled.update);
        this.emit({ type: "update", fileId: file, epoch: entry.record.epoch, update, ...(settled && { marks: toBase64(settled.update) }), identity });
        isSettled = Boolean(settled);
      } finally { candidate.destroy(); }
    });
    if (isSettled) void this.flush(file).catch(() => {});
  }
  async flush(file: string, online = false): Promise<void> {
    const entry = this.entry(file);
    await entry.tail;
    if (!entry.syncing) {
      if (entry.visible) clearTimeout(this.poll);
      entry.syncing = this.synchronize(file).then(() => {
        // A socket can stay open without delivering an edit or an epoch change. As on desktop,
        // reconcile after a minute without an exchange, even when nobody types on this device.
        if (!entry.visible || this.closed || entry.stopped || entry.retry) return;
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
    if (online) await entry.syncing;
    else await entry.syncing.catch(() => {});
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
    if (entry.record.role === "viewer" && entry.record.outbox.length) throw new Error("READ_ONLY");
    // An edit can be journaled during any PUT or POST below. Only publish the
    // edits from the same journal snapshot as the images just uploaded.
    do {
      const round = entry.record;
      for (const [id, asset] of Object.entries(round.assets)) {
        if (!asset.pending) continue;
        const source = await fetch(asset.source);
        const bytes = await source.blob();
        requireCurrentRecord(entry);
        const response = await fetch(`/api/collaboration${prefix}/assets/${id}`, { method: "PUT", body: bytes, headers: { "X-Sigma-Actor": this.user.actorId }, credentials: "same-origin", redirect: "error", signal: AbortSignal.timeout(30_000) });
        if (!response.ok) throw await responseError(response);
        if (response.headers.get("x-sigma-actor") !== this.user.actorId) { await response.body?.cancel(); throw new Error("ACCOUNT_CHANGED"); }
        await response.body?.cancel();
        await this.acceptResponse(entry, async () => {
          const next = { ...entry.record, assets: { ...entry.record.assets, [id]: { ...asset, pending: false } } };
          await this.store.put(next); entry.record = next;
        });
      }
      for (const operation of round.outbox) {
        requireCurrentRecord(entry);
        const operationId = operation.identity.operationId;
        const theirs = await this.sendEdit(entry, operation);
        if (theirs) await this.receive(file, toBase64(theirs), { operationId: crypto.randomUUID(), actorId: "remote", kind: "manual" });
        await this.acceptResponse(entry, async () => {
          const next = { ...entry.record, outbox: entry.record.outbox.filter(item => item.identity.operationId !== operationId) };
          await this.store.put(next); entry.record = next;
        });
      }
    } while (entry.record.outbox.length);
    requireCurrentRecord(entry);
    entry.failures = 0;
    this.status(file, entry.record.outbox.length ? "local-saved" : "saved");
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
    if (!entry.visible || entry.stopped || entry.socket || typeof location === "undefined") return;
    const url = new URL(`/api/collaboration/documents/${entry.record.sharedDocumentId}/socket`, location.origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("actor", this.user.actorId);
    const socket = new WebSocket(url);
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
      clearTimeout(this.poll);
      entry.socket = undefined;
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
  private async asset(file: string, id: string, source?: string): Promise<string> {
    if (!ASSET_ID.test(id)) throw new Error("INVALID_ASSET_ID");
    const entry = this.entry(file);
    if (source) {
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
    clearTimeout(entry.retry); entry.retry = undefined;
    const socket = entry.socket; entry.socket = undefined; socket?.close();
  }
  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.poll);
    for (const entry of this.entries.values()) {
      clearTimeout(entry.retry); entry.socket?.close();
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
  document(info: SessionInfo): SigmaDocument { return parseSigmaDocument(this.entry(info.binding.localFileId).shared.project()); }
}
