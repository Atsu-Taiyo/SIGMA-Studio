import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import * as Y from "yjs";
import type { SigmaDocument } from "../../src/features/document";
import { prepareInkCommit, readSharedNotebook, type InkCommitRequest } from "../../src/features/collaboration/model/ink-commit";
import { withoutStrokesOfRemovedPages } from "../../src/features/collaboration/model/ink-pages";
import { fromBase64, MAX_DOCUMENT_BYTES, toBase64 } from "../../src/features/collaboration/model/protocol";
import { SharedDocument } from "../../src/features/collaboration/model/shared-document";
import { settleMergedNotebook } from "../../src/lib/notebook";
import { InkServer } from "./ink-server-role";

/**
 * 共有サーバーの役 (`InkServer`) に、端末が呼ぶ HTTP の経路と WebSocket を付けたもの。端末は `actors` の番号で数え、
 * Authorization の Bearer に入れたその 1 つで名乗る。
 */
export class HttpInkRoom {
  readonly remote: InkServer;
  readonly offline = new Set<number>();
  readonly viewers = new Set<number>();
  /** 共有から外された人の端末。 */
  readonly removed = new Set<number>();
  readonly sockets = new Map<WebSocket, number>();
  readonly refused: string[] = [];
  readonly received: string[] = [];
  /** Every request for the material: the number of the device, and what it asked for. */
  readonly asked: [number, string][] = [];
  readonly accepted: string[][] = [];
  readonly replayed: string[] = [];
  /** この端末への、受け付けた書き込みの答えを届けない (`held` にその operationId)。 */
  holdReply?: number;
  held?: string;
  /** What a request is on its way for before the service takes it. */
  way?: (index: number, action: string) => Promise<unknown> | undefined;
  /** What a new connection of a device waits for before the service's first word on it. What others write reaches it meanwhile. */
  greeting?: (index: number) => Promise<unknown> | undefined;
  /** まとまりを読む要求が失敗する端末 (本文は socket で届く)。 */
  readonly withoutInk = new Set<number>();
  versions = ["2.0", "2.1"];
  creations = 0;
  initialized = false;
  error?: unknown;
  endpoint = "";
  /** 共有サーバーは、書いた端末にも自分の更新を送る。 */
  protected readonly echo: boolean = true;
  private readonly ws = new WebSocketServer({ noServer: true });
  private readonly from = (header: string | undefined) => this.actors.findIndex(id => header === "Bearer " + id);
  private readonly http = createServer(async (request, response) => {
    const reply = (body: unknown, status = 200) => { response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body)); };
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(Buffer.from(part));
    try {
      const index = this.from(request.headers.authorization), route = request.url ?? "";
      await this.way?.(index, route.slice(("/documents/" + this.id + "/").length));
      this.answer(index, route, parts.length ? JSON.parse(Buffer.concat(parts).toString()) : {}, reply);
    } catch (error) {
      this.error = error;
      reply({ error: "FIXTURE_FAILURE" }, 500);
    }
  });

  constructor(document: SigmaDocument, readonly id: string, readonly actors: readonly string[]) {
    this.remote = new InkServer(document, id);
  }

  /** `reply` を呼ばないのは、サーバーは受け付けたが答えが端末に届かないとき。 */
  private answer(index: number, route: string, body: Record<string, unknown>, reply: (body: unknown, status?: number) => void): void {
    if (route === "/health") return reply({ protocol: 1, revision: "fixture" });
    if (route === "/contract") return reply({ protocol: 1, sigmaDocVersions: this.versions });
    if (index < 0 || this.offline.has(index)) return reply({ error: "OFFLINE" }, 503);
    if (route === "/documents") {
      this.creations++;
      return reply({ id: this.id, epoch: 1 });
    }
    const prefix = "/documents/" + this.id + "/";
    if (!route.startsWith(prefix)) return reply({ error: "OFFLINE" }, 503);
    const action = route.slice(prefix.length);
    const role = this.viewers.has(index) ? "viewer" : "editor";
    const room = this.remote;
    if (action === "initialize") {
      if (!this.initialized) {
        room.body.destroy();
        room.body = new SharedDocument(fromBase64(String(body.state), MAX_DOCUMENT_BYTES));
        if (room.placed().length || room.body.project().ink) throw new Error("INITIAL_BODY_CONTAINS_INK");
        this.initialized = true;
      }
      return reply({});
    }
    this.asked.push([index, action]);
    if (this.removed.has(index)) return reply({ error: "MEMBERSHIP_REQUIRED" }, 403);
    if (["sync", "updates", "chunks", "ink/commit"].includes(action) && body.epoch !== room.epoch) return reply({ error: "EPOCH_CHANGED" }, 409);
    if (action === "sync") return reply({ update: toBase64(room.body.difference(fromBase64(String(body.vector)))), role, epoch: room.epoch, protocol: 1 });
    if (action === "snapshot") return reply({ state: toBase64(room.body.snapshot()), role, epoch: room.epoch, revision: room.bodySeq, protocol: 1 });
    if (action === "chunks" && this.withoutInk.has(index)) return reply({ error: "UNAVAILABLE" }, 503);
    if (action === "chunks") return reply({ ...room.chunks(body as Parameters<InkServer["chunks"]>[0]), role });
    if (action === "backups") return reply([]);
    if (action === "members") return reply(this.actors.map(user_id => ({ user_id, role })));
    if (role === "viewer") return reply({ error: "READ_ONLY" }, 403);
    if (action === "upgrade") {
      if (body.epoch !== room.epoch + 1) return reply({ error: "EPOCH_CHANGED" }, 409);
      room.upgrade();
      this.leaveEpoch();
      return reply({ epoch: room.epoch, revision: 0 });
    }
    if (action === "updates") {
      const operations = body.operations as { operationId: string; update: string; kind: string }[], acks: { operationId: string; seq: number }[] = [];
      const take = (update: string, identity: { operationId: string; kind: string }) => {
        const refusal = room.updates(fromBase64(update, MAX_DOCUMENT_BYTES));
        if (!refusal) this.broadcast(index, { type: "update", update, identity: { actorId: this.actors[index], operationId: identity.operationId, kind: identity.kind } });
        return refusal;
      };
      // 続けて送られた書き込みは、最後まで足した本文だけを検査してまとめて入れ、1 つの更新として新しい ID で配る。
      // それが読めなければ 1 つずつ入れる。前から順に、入れられた所まで残る。
      const together = operations.length > 1 && toBase64(Y.mergeUpdates(operations.map(({ update }) => fromBase64(update, MAX_DOCUMENT_BYTES))));
      if (together && !take(together, { operationId: randomUUID(), kind: "manual" }))
        return reply({ acks: operations.map(({ operationId }) => ({ operationId, seq: room.bodySeq })) });
      for (const operation of operations) {
        const refusal = take(operation.update, operation);
        if (refusal) return reply({ error: "INVALID_REQUEST", reason: refusal.error, operationId: operation.operationId }, 400);
        acks.push({ operationId: operation.operationId, seq: room.bodySeq });
      }
      return reply({ acks });
    }
    if (action !== "ink/commit") return reply({}, 404);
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
      if (commit.body) this.broadcast(index, { type: "update", update: commit.body, identity: {
        actorId: this.actors[index], operationId: commit.operationId, kind: commit.kind,
      } });
      for (const chunk of commit.chunks) this.broadcast(index, {
        type: "inkUpdate", chunkId: chunk.id, update: chunk.update, seq: room.units.get(chunk.id)!.seq,
      });
    }
    // The server has committed. Never deliver its acknowledgement to the process about to die.
    if (this.holdReply === index) this.held = commit.operationId;
    else reply(result.accepted);
  }

  async listen() {
    this.http.on("upgrade", (request, socket, head) => {
      const index = this.from(request.headers.authorization);
      if (index < 0 || this.offline.has(index)) return socket.destroy();
      this.ws.handleUpgrade(request, socket, head, async client => {
        const ready = { type: "ready", clientId: randomUUID(), role: this.viewers.has(index) ? "viewer" : "editor", epoch: this.remote.epoch, protocol: 1 };
        this.sockets.set(client, index);
        client.on("close", () => this.sockets.delete(client));
        await this.greeting?.(index);
        if (client.readyState === 1) client.send(JSON.stringify(ready));
      });
    });
    await new Promise<void>(resolve => this.http.listen(0, "127.0.0.1", resolve));
    const address = this.http.address();
    if (!address || typeof address === "string") throw new Error("FIXTURE_PORT_REQUIRED");
    this.endpoint = "http://127.0.0.1:" + address.port;
  }

  private leaveEpoch() {
    for (const socket of this.sockets.keys()) socket.close(4409, "EPOCH_CHANGED");
  }

  /** Someone who is on none of the devices here takes the material back to an earlier version. */
  restore(version: ReturnType<InkServer["version"]>) {
    this.remote.restore(version);
    this.leaveEpoch();
  }

  /** The material is moved to a format that the apps here cannot read. */
  newerFormat(version: string) {
    this.remote.upgrade();
    this.remote.body.doc.getMap("document").set("version", version);
    this.leaveEpoch();
  }

  disconnect(peer: number) {
    this.offline.add(peer);
    for (const [socket, index] of this.sockets) if (index === peer) socket.terminate();
  }

  private broadcast(from: number, event: object) {
    for (const [socket, index] of this.sockets) {
      if ((this.echo || index !== from) && !this.offline.has(index) && socket.readyState === 1) socket.send(JSON.stringify(event));
    }
  }

  seed(target: SigmaDocument) {
    const initial = this.remote.fetch();
    const made = prepareInkCommit(initial, readSharedNotebook(initial), target);
    if (this.remote.commit(made.request).status !== "ok") throw new Error("SEED_REFUSED");
    this.initialized = true;
  }

  /** 端末が見せる今の教材。受け付けた線が 1 本も失われていないことも確かめる。 */
  document() {
    if (this.error) throw this.error;
    return settleMergedNotebook(withoutStrokesOfRemovedPages(this.remote.check(), this.remote.body));
  }

  async close() {
    for (const socket of this.sockets.keys()) socket.terminate();
    this.ws.close();
    this.http.closeAllConnections();
    await new Promise<void>(resolve => this.http.close(() => resolve()));
    this.remote.body.destroy();
    for (const unit of this.remote.units.values()) unit.doc.destroy();
  }
}
