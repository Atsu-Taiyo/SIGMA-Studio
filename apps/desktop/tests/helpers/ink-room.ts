import * as Y from "yjs";
import type { SigmaDocument } from "../../src/features/document";
import type { SharedLinks, SharedSocketLike } from "../../src/features/collaboration/browser/client";
import type { BrowserSharedRecord, SharedBrowserStore } from "../../src/features/collaboration/browser/journal";
import type { InkStore } from "../../src/features/collaboration/client/ink-store";
import { readResponseJson, responseError } from "../../src/features/collaboration/client/transport";
import type { CollaborationProfile, CollaborationProfileRecord } from "../../src/features/collaboration/model/bridge";
import { prepareInkCommit, readSharedNotebook, type InkCommitRequest } from "../../src/features/collaboration/model/ink-commit";
import { withoutStrokesOfRemovedPages } from "../../src/features/collaboration/model/ink-pages";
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
export type Person = Partial<Omit<CollaborationProfileRecord, "userId">>;
/** 部屋の側から見た socket。 */
export interface RoomSocketEnd { readonly readyState: number; send(data: string): void; end(code: number): void }

export class InkRoom<Socket extends RoomSocketEnd = RoomSocketEnd> {
  readonly remote: InkServer;
  readonly offline = new Set<number>();
  readonly viewers = new Set<number>();
  /** 共有から外された人の端末。 */
  readonly removed = new Set<number>();
  readonly sockets = new Map<Socket, number>();
  /** いまつながっている socket ごとの、サーバーが付けた名前と、選んでいる所。 */
  private readonly present = new Map<Socket, { clientId: string; state: unknown }>();
  readonly refused: string[] = [];
  readonly received: string[] = [];
  readonly accepted: string[][] = [];
  readonly replayed: string[] = [];
  /** 教材への要求: 端末の番号と、経路の最後。 */
  readonly asked: [number, string][] = [];
  readonly assets = new Map<string, string>();
  /** この端末への、受け付けた書き込みの答えを届けない (`held` にその operationId)。 */
  holdReply?: number;
  held?: string;
  /** まとまりを読む要求が失敗する端末 (本文は socket で届く)。 */
  readonly withoutInk = new Set<number>();
  versions: string[] | undefined = ["2.0", "2.1", "2.2"];
  /** 移行の要求の、受け取った順の項目の名前。 */
  readonly upgrading: string[][] = [];
  /** 移行の要求が届いたところで、決める前に起きること。 */
  beforeUpgrade?: () => void;
  /** 端末の新しい接続で、サーバーが最初の言葉の前に待つもの。その間も、ほかの人が書いたものは届く。 */
  greeting?: (index: number) => Promise<unknown> | undefined;
  creations = 0;
  initialized = false;
  error?: unknown;
  /** 共有サーバーは、書いた端末にも自分の更新を送る。 */
  protected readonly echo: boolean = true;
  private upgrades = new Map<string, number>();

  /** `people`: 共有サーバーが知っている、その人の名前とアイコン。 */
  constructor(document: SigmaDocument, readonly id: string, readonly actors: readonly string[], readonly people: ReadonlyMap<string, Person> = new Map()) {
    this.remote = new InkServer(document, id);
  }

  /** この部屋の教材は1つだけ。教材ごとの部屋を持つのは `ShareService`。 */
  readonly room: (id: string) => InkRoom = () => this;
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
      this.asked.push([from, action]);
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
    if (this.removed.has(from)) return reply({ error: "MEMBERSHIP_REQUIRED" }, 403);
    if (action === "snapshot") return reply({ ...now, state: toBase64(room.body.snapshot()) });
    if (action === "backups") return reply([]);
    if (action === "members") return reply(this.actors.map(user_id => ({ user_id, role })));
    if (body.epoch !== room.epoch && action !== "upgrade") return reply({ error: "EPOCH_CHANGED" }, 409);
    if (action === "sync") return reply({ ...now, update: toBase64(room.body.difference(fromBase64(String(body.vector)))) });
    if (action === "chunks" && this.withoutInk.has(from)) return reply({ error: "UNAVAILABLE" }, 503);
    if (action === "chunks") return reply({ ...(body.have ? room.changes(body as unknown as Parameters<InkServer["changes"]>[0]) : room.chunks(body as Parameters<InkServer["chunks"]>[0])), role });
    if (role === "viewer") return reply({ error: "READ_ONLY" }, 403);
    if (action === "updates") {
      const operations = body.operations as { operationId: string; update: string; kind: string }[], acks: { operationId: string; seq: number }[] = [];
      const take = (update: string, identity: { operationId: string; kind: string }) => {
        const refusal = room.updates(fromBase64(update, MAX_DOCUMENT_BYTES));
        if (!refusal) this.broadcast(from, { type: "update", update, identity: { actorId: this.actors[from], operationId: identity.operationId, kind: identity.kind } });
        return refusal;
      };
      // 続けて送られた書き込みは、最後まで足した本文だけを検査してまとめて入れ、1 つの更新として新しい ID で配る。
      // それが読めなければ 1 つずつ入れる。前から順に、入れられた所まで残る。
      const together = operations.length > 1 && toBase64(Y.mergeUpdates(operations.map(({ update }) => fromBase64(update, MAX_DOCUMENT_BYTES))));
      if (together && !take(together, { operationId: crypto.randomUUID(), kind: "manual" }))
        return reply({ acks: operations.map(({ operationId }) => ({ operationId, seq: room.bodySeq })) });
      for (const operation of operations) {
        const refusal = take(operation.update, operation);
        if (refusal) return reply({ error: "INVALID_REQUEST", reason: refusal.error, operationId: operation.operationId }, 400);
        acks.push({ operationId: operation.operationId, seq: room.bodySeq });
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

  /**
   * 教材を新しい世代にする (docs/sigma-doc-schema.md「共有」)。2.0 からは送られた状態で 2.1 か 2.2 にし、
   * 2.1 からは版の指定だけを受けて、今の本文とまとまりをそのまま 2.2 にする (`InkServer.upgrade`)。
   */
  private upgrade(from: number, request: UpgradeRequest, reply: (value: unknown, status?: number) => RoomAnswer): RoomAnswer | undefined {
    this.upgrading.push(Object.keys(request));
    this.beforeUpgrade?.();
    const room = this.remote;
    const refuse = (error: string, status = 409) => reply({ error }, status);
    const done = this.upgrades.get(request.operationId);
    if (done !== undefined) return done === room.epoch ? reply({ epoch: done, revision: 0 }) : refuse("EPOCH_CHANGED");
    if (request.epoch !== room.epoch + 1) return refuse("EPOCH_CHANGED");
    const { version } = room.body.project(), sent = "state" in request;
    if (version === "2.2" || version === "2.1" && sent) return refuse("ALREADY_UPGRADED");
    if (version === "2.0" && !sent) return refuse("INVALID_REQUEST", 400);
    if (request.fromRevision !== room.bodySeq) return refuse("REVISION_MISMATCH");
    if (sent) {
      const body = new SharedDocument(fromBase64(request.state, MAX_DOCUMENT_BYTES));
      if (!this.versions?.includes(String(body.project().version))) return refuse("SCHEMA_MISMATCH");
      const same = areSigmaDocumentsEquivalent(parseSigmaDocument({ ...body.project(), version: "2.0" }), parseSigmaDocument(room.body.project()));
      if (!same || request.chunks.length) return refuse("UPGRADE_CHANGES_CONTENT");
      this.replace(body);
    } else {
      if (!this.versions?.includes(request.version)) return refuse("INVALID_REQUEST", 400);
      room.upgrade();
      this.started();
    }
    this.upgrades.set(request.operationId, room.epoch);
    if (this.holdReply === from) {
      this.held = request.operationId;
      return undefined;
    }
    return reply({ epoch: room.epoch, revision: 0 });
  }

  /** 本文を新しい世代のものに置き換える (2.0 からの移行、過去の版に戻す)。 */
  replace(body: SharedDocument) {
    const room = this.remote;
    room.body.destroy();
    for (const unit of room.units.values()) unit.doc.destroy();
    room.body = body;
    for (const kept of [room.units, room.owner, room.receipts, room.accepted, room.erased]) kept.clear();
    room.epoch = Number(body.identity().epoch);
    this.started();
  }

  /** Someone who is on none of the devices here takes the material back to an earlier version, its ink too. */
  restore(version: ReturnType<InkServer["version"]>) {
    this.remote.restore(version);
    this.started();
  }

  /** The material is moved to a format that the apps here cannot read. */
  newerFormat(version: string) {
    this.remote.upgrade();
    this.remote.body.doc.getMap("document").set("version", version);
    this.started();
  }

  /** 新しい世代は 0 から数える。つながっている socket は、始めた端末のものも 4409 で閉じる。 */
  private started() {
    this.remote.bodySeq = 0;
    for (const unit of this.remote.units.values()) unit.seq = 0;
    for (const socket of [...this.sockets.keys()]) socket.end(4409);
  }

  /**
   * 端末がつながる。最初の言葉 (`ready`) は、つながった時の世代を言う。
   * 端末がつながる・切れる・選ぶ所を変えるたびに、つながっている全員が、いま開いている全員を知る。
   */
  join(socket: Socket, index: number) {
    const clientId = crypto.randomUUID();
    const ready = JSON.stringify({ type: "ready", clientId, role: this.viewers.has(index) ? "viewer" : "editor", epoch: this.remote.epoch, protocol: 1 });
    this.sockets.set(socket, index);
    this.present.set(socket, { clientId, state: null });
    const greet = () => {
      if (!this.sockets.has(socket)) return;
      if (socket.readyState === 1) socket.send(ready);
      this.tellRoster();
    };
    const waits = this.greeting?.(index);
    if (waits) void waits.then(greet); else greet();
  }
  leave(socket: Socket) {
    if (!this.sockets.delete(socket)) return;
    this.present.delete(socket);
    this.tellRoster();
  }
  hear(socket: Socket, data: string) {
    const { type, state = null } = JSON.parse(data) as { type: string; state?: unknown }, one = this.present.get(socket);
    if (type !== "awareness" || !one) return;
    one.state = state;
    this.tellRoster();
  }
  private profile(actorId: string): CollaborationProfile {
    const person = this.people.get(actorId), displayName = person?.displayName ?? person?.providerDisplayName;
    return { actorId, email: `${actorId.slice(-2)}@example.test`, ...(displayName ? { displayName } : {}),
      ...(person?.providerAvatarUrl ? { avatarUrl: person.providerAvatarUrl } : {}), ...(person?.avatarVersion ? { avatarVersion: person.avatarVersion } : {}) };
  }
  private tellRoster() {
    const participants = [...this.sockets].map(([socket, index]) => ({ ...this.present.get(socket)!, actorId: this.actors[index],
      role: this.viewers.has(index) ? "viewer" : "editor", profile: this.profile(this.actors[index]) }));
    for (const [socket, index] of this.sockets) {
      if (!this.offline.has(index) && socket.readyState === 1) socket.send(JSON.stringify({ type: "roster", ownClientId: this.present.get(socket)!.clientId, participants }));
    }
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

  /** 端末が見せる今の教材。受け付けた線が 1 本も失われていないことも確かめる。 */
  document() {
    if (this.error) throw this.error;
    return settleMergedNotebook(withoutStrokesOfRemovedPages(this.remote.check(), this.remote.body));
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
      room.leave(this.end);
      queueMicrotask(() => this.onclose?.({ code }));
    };
    const state = () => this.readyState;
    this.end = { get readyState() { return state(); }, send: data => { queueMicrotask(() => { if (this.readyState === 1) this.onmessage?.({ data }); }); }, end: ended };
    queueMicrotask(() => {
      if (this.readyState !== 0) return;
      if (room.offline.has(index)) { ended(1006); return; }
      this.readyState = 1;
      room.join(this.end, index);
      this.onopen?.();
    });
  }
  send(data: string) { if (this.readyState === 1) this.room.hear(this.end, data); }
  close() {
    this.readyState = 3;
    this.room.leave(this.end);
  }
}

/** 端末 1 台のつなぎ (`BrowserSharedClient` の request と links)。つながらない間は、答えではなく失敗になる。 */
export function roomLink(service: Pick<InkRoom, "answer" | "offline" | "room">, index: number) {
  const request = async <T>(route: string, body?: unknown): Promise<T> => {
    const answer = service.offline.has(index) ? undefined
      : service.answer(index, route, body === undefined ? undefined : JSON.parse(JSON.stringify(body)) as Record<string, unknown>);
    await Promise.resolve();
    if (!answer) throw new TypeError("network lost");
    const response = new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
    if (!response.ok) throw await responseError(response, route);
    return readResponseJson<T>(response, 48 * 1024 * 1024);
  };
  const links: SharedLinks = {
    socket: shared => new RoomSocket(service.room(shared), index),
    getAsset: async (shared, id) => {
      const source = service.offline.has(index) ? undefined : service.room(shared).assets.get(id);
      if (!source) throw new Error("NOT_FOUND");
      return source;
    },
    putAsset: async (shared, id, source) => {
      if (service.offline.has(index)) throw new TypeError("network lost");
      service.room(shared).assets.set(id, source);
    },
    account: () => async () => { throw new Error("NOT_FOUND"); },
  };
  return { request, links };
}
