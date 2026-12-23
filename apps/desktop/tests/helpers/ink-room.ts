import type { SigmaDocument } from "../../src/features/document";
import type { SharedLinks, SharedSocketLike } from "../../src/features/collaboration/browser/client";
import type { BrowserSharedRecord, SharedBrowserStore } from "../../src/features/collaboration/browser/journal";
import type { InkStore } from "../../src/features/collaboration/client/ink-store";
import { readResponseJson, responseError } from "../../src/features/collaboration/client/transport";
import { prepareInkCommit, readSharedNotebook, type InkCommitRequest } from "../../src/features/collaboration/model/ink-commit";
import { fromBase64, MAX_DOCUMENT_BYTES, toBase64 } from "../../src/features/collaboration/model/protocol";
import { SharedDocument } from "../../src/features/collaboration/model/shared-document";
import type { UpgradeRequest } from "../../src/features/collaboration/model/upgrade";
import { areSigmaDocumentsEquivalent } from "../../src/lib/document-equivalence";
import { settleMergedNotebook } from "../../src/lib/notebook";
import { parseSigmaDocument } from "../../src/lib/sigma-doc-schema";
import { InkServer } from "./ink-server-role";

/**
 * 共有サーバーの役 (`InkServer`) に、端末が呼ぶ経路と socket を付けたもの。端末は `actors` の番号で数える。
 * PC は HTTP と WebSocket (`HttpInkRoom`)、iPad の受け口は `roomLink` でつなぐ。
 */
export type RoomAnswer = { status: number; body: unknown };
/** 部屋の側から見た socket。 */
export interface RoomSocketEnd { readonly readyState: number; send(data: string): void; end(code: number): void }

export class InkRoom {
  readonly remote: InkServer;
  readonly offline = new Set<number>();
  readonly viewers = new Set<number>();
  readonly sockets = new Map<RoomSocketEnd, number>();
  readonly refused: string[] = [];
  readonly received: string[] = [];
  readonly accepted: string[][] = [];
  readonly replayed: string[] = [];
  /** 答えた要求 (`<番号> <経路の最後>`)。 */
  readonly asked: string[] = [];
  readonly assets = new Map<string, string>();
  /** この端末への、受け付けた書き込みの答えを届けない (`held` にその operationId)。 */
  holdReply?: number;
  held?: string;
  /** まとまりを読む要求が失敗する端末 (本文は socket で届く)。 */
  readonly withoutInk = new Set<number>();
  versions: string[] | undefined = ["2.0", "2.1"];
  creations = 0;
  initialized = false;
  error?: unknown;
  /** 共有サーバーは、書いた端末にも自分の更新を送る。 */
  protected readonly echo: boolean = true;
  private upgrades = new Map<string, number>();

  constructor(document: SigmaDocument, readonly id: string, readonly actors: readonly string[]) {
    this.remote = new InkServer(document, id);
  }

  /** 要求 1 つの答え。`undefined` は、サーバーは受け付けたが答えが端末に届かない。 */
  answer(from: number, route: string, body: Record<string, unknown> = {}): RoomAnswer | undefined {
    const reply = (value: unknown, status = 200): RoomAnswer => ({ status, body: value });
    if (route === "/health") return reply({ protocol: 1, revision: "fixture" });
    if (route === "/contract") return reply({ protocol: 1, ...(this.versions ? { sigmaDocVersions: this.versions } : {}) });
    if (from < 0 || this.offline.has(from)) return reply({ error: "OFFLINE" }, 503);
    if (route === "/documents") {
      this.creations++;
      return reply({ id: this.id, epoch: this.remote.epoch });
    }
    const prefix = "/documents/" + this.id + "/";
    if (!route.startsWith(prefix)) return reply({ error: "OFFLINE" }, 503);
    try {
      const action = route.slice(prefix.length);
      this.asked.push(`${from} ${action}`);
      return this.material(from, action, body, reply);
    } catch (error) {
      this.error = error;
      return reply({ error: "FIXTURE_FAILURE" }, 500);
    }
  }

  private material(from: number, action: string, body: Record<string, unknown>, reply: (value: unknown, status?: number) => RoomAnswer): RoomAnswer | undefined {
    const room = this.remote;
    const role = this.viewers.has(from) ? "viewer" : "editor";
    const now = { role, epoch: room.epoch, protocol: 1, revision: room.bodySeq };
    if (action === "initialize") {
      if (!this.initialized) {
        room.body.destroy();
        room.body = new SharedDocument(fromBase64(String(body.state), MAX_DOCUMENT_BYTES));
        if (room.placed().length || room.body.project().ink) throw new Error("INITIAL_BODY_CONTAINS_INK");
        this.initialized = true;
      }
      return reply({});
    }
    if (action === "snapshot") return reply({ ...now, state: toBase64(room.body.snapshot()) });
    if (action === "backups") return reply([]);
    if (action === "members") return reply(this.actors.map(user_id => ({ user_id, role })));
    if (body.epoch !== room.epoch && action !== "upgrade") return reply({ error: "EPOCH_CHANGED" }, 409);
    if (action === "sync") return reply({ ...now, update: toBase64(room.body.difference(fromBase64(String(body.vector)))) });
    if (action === "chunks" && this.withoutInk.has(from)) return reply({ error: "UNAVAILABLE" }, 503);
    if (action === "chunks") return reply({ ...(body.have ? room.changes(body as unknown as Parameters<InkServer["changes"]>[0]) : room.chunks(body as Parameters<InkServer["chunks"]>[0])), role });
    if (role === "viewer") return reply({ error: "READ_ONLY" }, 403);
    if (action === "updates") {
      const acks = [];
      for (const operation of body.operations as { operationId: string; update: string; kind: string }[]) {
        const refusal = room.updates(fromBase64(operation.update, MAX_DOCUMENT_BYTES));
        if (refusal) return reply({ error: "INVALID_REQUEST", reason: refusal.error, operationId: operation.operationId }, 400);
        acks.push({ operationId: operation.operationId, seq: room.bodySeq });
        this.broadcast(from, { type: "update", update: operation.update, identity: {
          actorId: this.actors[from], operationId: operation.operationId, kind: operation.kind,
        } });
      }
      return reply({ acks });
    }
    if (action === "upgrade") return this.upgrade(from, body as unknown as UpgradeRequest, reply);
    if (action !== "ink/commit") return reply({ error: "NOT_FOUND" }, 404);
    const commit = body as unknown as InkCommitRequest;
    this.received.push(commit.operationId);
    const result = room.commit(commit);
    if (result.status === "refused") {
      this.refused.push(result.error);
      return reply({ error: result.error, operationId: commit.operationId, chunkIds: result.chunkIds }, 409);
    }
    if (result.status !== "ok") return reply({}, 503);
    if (result.accepted.replayed) this.replayed.push(commit.operationId);
    else {
      this.accepted.push(commit.chunks.map(chunk => chunk.id));
      const identity = { actorId: this.actors[from], operationId: commit.operationId, kind: commit.kind };
      if (commit.body) this.broadcast(from, { type: "update", update: commit.body, identity });
      for (const chunk of commit.chunks) this.broadcast(from, {
        type: "inkUpdate", chunkId: chunk.id, update: chunk.update, seq: room.units.get(chunk.id)!.seq, identity,
      });
    }
    // The server has committed. Never deliver its acknowledgement to the process about to die.
    if (this.holdReply === from) {
      this.held = commit.operationId;
      return undefined;
    }
    return reply(result.accepted);
  }

  /** 2.0 の教材を、送られた状態で 2.1 の新しい世代にする (docs/sigmadoc-21-server-changes.md「5」)。 */
  private upgrade(from: number, request: UpgradeRequest, reply: (value: unknown, status?: number) => RoomAnswer): RoomAnswer | undefined {
    const room = this.remote;
    const done = this.upgrades.get(request.operationId);
    if (done !== undefined) return done === room.epoch ? reply({ epoch: done, revision: 0 }) : reply({ error: "EPOCH_CHANGED" }, 409);
    if (request.epoch !== room.epoch + 1) return reply({ error: "EPOCH_CHANGED" }, 409);
    if (room.body.project().version === "2.1") return reply({ error: "ALREADY_UPGRADED" }, 409);
    if (request.fromRevision !== room.bodySeq) return reply({ error: "REVISION_MISMATCH" }, 409);
    const body = new SharedDocument(fromBase64(request.state, MAX_DOCUMENT_BYTES));
    const same = areSigmaDocumentsEquivalent(parseSigmaDocument({ ...body.project(), version: "2.0" }), parseSigmaDocument(room.body.project()));
    if (!same || request.chunks.length) return reply({ error: "UPGRADE_CHANGES_CONTENT" }, 409);
    this.replace(body, from);
    this.upgrades.set(request.operationId, room.epoch);
    if (this.holdReply === from) {
      this.held = request.operationId;
      return undefined;
    }
    return reply({ epoch: room.epoch, revision: 0 });
  }

  /** 新しい世代に切り替える (移行、過去の版に戻す)。つながっている socket は、始めた端末を除いて 4409 で閉じる。 */
  replace(body: SharedDocument, from = -1) {
    const room = this.remote;
    room.body.destroy();
    for (const unit of room.units.values()) unit.doc.destroy();
    room.body = body;
    for (const kept of [room.units, room.owner, room.receipts, room.accepted, room.erased]) kept.clear();
    room.bodySeq = 0;
    room.epoch = Number(body.identity().epoch);
    for (const [socket, index] of [...this.sockets]) if (index !== from) socket.end(4409);
  }

  disconnect(peer: number) {
    this.offline.add(peer);
    for (const [socket, index] of [...this.sockets]) if (index === peer) socket.end(1006);
  }

  private broadcast(from: number, event: object) {
    for (const [socket, index] of this.sockets) {
      if ((this.echo || index !== from) && !this.offline.has(index) && socket.readyState === 1) socket.send(JSON.stringify(event));
    }
  }

  seed(target: SigmaDocument) {
    const initial = this.remote.fetch();
    const made = prepareInkCommit(initial, readSharedNotebook(initial), target);
    const answer = this.remote.commit(made.request);
    if (answer.status !== "ok") throw new Error("SEED_REFUSED");
    this.initialized = true;
  }

  /** 今の教材。受け付けた線が 1 本も失われていないことも確かめる。 */
  document() {
    if (this.error) throw this.error;
    return settleMergedNotebook(this.remote.check());
  }
}
/** 端末の置き場所。`BrowserSharedClient` を作り直しても残る (アプリを落として開き直す)。 */
export function memoryStore(ink = true) {
  const records = new Map<string, BrowserSharedRecord>();
  const texts = new Map<string, string>();
  const held = new Set<string>();
  /** 自分の教材として残したもの (`keepCopy`)。 */
  const copies: SigmaDocument[] = [];
  /** 次の書き込みで止まる (アプリが落ちた)。名前の一部で選ぶ。 */
  const crash: { at?: string } = {};
  const guard = (name: string) => {
    if (crash.at === undefined || !name.includes(crash.at)) return;
    crash.at = "";
    throw new Error("APP_STOPPED");
  };
  const store: SharedBrowserStore = {
    get: async (actor, id) => structuredClone(records.get(`${actor}/${id}`)),
    put: async (record) => {
      guard("record");
      records.set(`${record.actorId}/${record.sharedDocumentId}`, structuredClone(record));
    },
    acquire: async (actor, id) => {
      const key = `${actor}/${id}`;
      if (held.has(key)) throw new Error("DOCUMENT_ALREADY_OPEN");
      held.add(key);
      return () => { held.delete(key); };
    },
    ...(ink && { ink: (actor: string, id: string, epoch: number): InkStore => {
      const prefix = `${actor}/${id}/${epoch}/`;
      return {
        names: async () => [...texts.keys()].filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length)),
        read: async name => texts.get(prefix + name),
        write: async (name, text) => { guard(name); texts.set(prefix + name, text); },
        remove: async name => { guard(name); texts.delete(prefix + name); },
      };
    }, keepCopy: async (document: SigmaDocument) => { guard("copy"); copies.push(structuredClone(document)); } }),
  };
  return { store, records, texts, copies, crash, free: () => held.clear() };
}

class RoomSocket implements SharedSocketLike {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((message: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  private readonly end: RoomSocketEnd;
  constructor(private readonly room: InkRoom, index: number) {
    const ended = (code: number) => {
      if (this.readyState === 3) return;
      this.readyState = 3;
      room.sockets.delete(this.end);
      queueMicrotask(() => this.onclose?.({ code }));
    };
    const state = () => this.readyState;
    this.end = { get readyState() { return state(); }, send: data => { queueMicrotask(() => { if (this.readyState === 1) this.onmessage?.({ data }); }); }, end: ended };
    queueMicrotask(() => {
      if (this.readyState !== 0) return;
      if (room.offline.has(index)) { ended(1006); return; }
      this.readyState = 1;
      room.sockets.set(this.end, index);
      this.onopen?.();
    });
  }
  send() {}
  close() {
    this.readyState = 3;
    this.room.sockets.delete(this.end);
  }
}

/** 端末 1 台のつなぎ (`BrowserSharedClient` の request と links)。つながらない間は、答えではなく失敗になる。 */
export function roomLink(room: InkRoom, index: number) {
  const request = async <T>(route: string, body?: unknown): Promise<T> => {
    const answer = room.offline.has(index) ? undefined
      : room.answer(index, route, body === undefined ? undefined : JSON.parse(JSON.stringify(body)) as Record<string, unknown>);
    await Promise.resolve();
    if (!answer) throw new TypeError("network lost");
    const response = new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
    if (!response.ok) throw await responseError(response, route);
    return readResponseJson<T>(response, 48 * 1024 * 1024);
  };
  const links: SharedLinks = {
    socket: () => new RoomSocket(room, index),
    getAsset: async (_shared, id) => {
      const source = room.offline.has(index) ? undefined : room.assets.get(id);
      if (!source) throw new Error("NOT_FOUND");
      return source;
    },
    putAsset: async (_shared, id, source) => {
      if (room.offline.has(index)) throw new TypeError("network lost");
      room.assets.set(id, source);
    },
    account: () => async () => { throw new Error("NOT_FOUND"); },
  };
  return { request, links };
}
