import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { createBlankDocument } from "@/lib/blank-document";
import type { SigmaDocument } from "@/features/document";
import type { CollaborationBridge, CollaborationEvent } from "@/features/collaboration/model/bridge";
import type { CatalogNode, CatalogNodeId, SharedDocumentId } from "@/features/collaboration/model/catalog";
import { fromBase64, toBase64 } from "@/features/collaboration/model/protocol";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { LISTED_TIME_RESOLUTION_MS, type SyncProtocolRules, type SyncProtocolTraceEvent } from "@/features/collaboration/model/sync-protocol";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { RendererDocumentSession } from "@/features/collaboration/renderer/session";
import { LocalSigmaDocStore } from "../local-sigma-doc-store";
import { CatalogCache } from "./catalog-cache";
import { DesktopSharedCatalog } from "./catalog";
import { catalogSessionsPort } from "./catalog-port";
import { CollaborationSessions } from "./sessions";

vi.mock("electron", () => ({ safeStorage: {}, shell: {} }));

/**
 * Two devices edit one shared material: at once, with one of them offline, with it closed, and across a restart.
 * Both end with every edit, and each lists an updated time that covers the edits it has seen (MISS.md R40).
 *
 * Main's real `CollaborationSessions` and `DesktopSharedCatalog` run against a loopback server that, like the real
 * one, takes edits by id once, passes each to the open connections and keeps the catalog apart from the content.
 * Everything that happens is written down in the moves of the protocol model (`formal/shared-sync`): the devices'
 * through `CollaborationSessions.protocolTrace`, the server's here. With `SIGMA_SYNC_TRACE_DIR` set, the traces are
 * saved there, and CI replays them through the proven model (`lake exe check-trace`).
 */
const directories: string[] = [];
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const HOUR = 3_600_000;
const paragraph = (id: string, text: string) => ({ type: "paragraph", id, children: [{ type: "text", text }] });
const textOf = (document: { content?: unknown }, id: string) =>
  (((document.content as ObjectValue[]).find((block) => block.id === id)!.children as ObjectValue[])[0]?.text as string | undefined) ?? "";
function withText(document: SigmaDocument, id: string, text: string): SigmaDocument {
  const next = structuredClone(document) as unknown as ObjectValue;
  (next.content as ObjectValue[]).find((block) => block.id === id)!.children = [{ type: "text", text }];
  return next as unknown as SigmaDocument;
}

/** The sharing server: one material, the accounts that may open it, and the trace of what it did. */
class SharingServer {
  readonly node: CatalogNode;
  readonly document = new SharedDocument();
  readonly devices = new Map<string, string>();
  /** Accounts whose network is gone: no answer, no connection. */
  readonly offline = new Set<string>();
  /** Accounts whose next passed edit arrives cut short, so that it cannot be read. */
  readonly garbled = new Set<string>();
  endpoint = "";
  private revision = 1;
  private catalogAt = 0;
  private readonly receipts = new Set<string>();
  private readonly server = createServer((request, response) => void this.answer(request, response));
  private readonly sockets = new WebSocketServer({ noServer: true });
  private readonly accounts = new Map<WebSocket, string>();
  constructor(private readonly rules: SyncProtocolRules, private readonly trace: SyncProtocolTraceEvent[]) {
    const sharedDocumentId = randomUUID() as SharedDocumentId;
    // Shared an hour ago: a list that misses an edit shows another minute.
    const sharedAt = new Date(Date.now() - HOUR).toISOString();
    this.node = {
      id: randomUUID() as CatalogNodeId, kind: "document", parentId: null, ownerId: randomUUID(), createdBy: randomUUID(), name: "共有の教材",
      sharedDocumentId, state: "active", isShareRoot: true, role: "editor", titleVersion: 1, revision: this.revision, createdAt: sharedAt, updatedAt: sharedAt,
      capabilities: { read: true, editDocument: true, createChildren: false, rename: true, move: true, deleteDescendants: true, invite: false, manageEditorViewer: false,
        appointAdmin: false, stopRootShare: false, deleteRootShare: false, restoreDocument: false, startHierarchyShare: false },
    };
    const document = JSON.parse(JSON.stringify({ ...createBlankDocument("共有の教材"), content: [paragraph("p_a", ""), paragraph("p_b", "")] })) as ObjectValue;
    this.document.initialize(document, { sharedDocumentId, epoch: 1 });
  }
  join(account: string, device: string): void {
    this.devices.set(account, device);
  }
  /** The account's network goes away: its connection drops and its requests fail. */
  disconnect(account: string): void {
    this.offline.add(account);
    for (const [socket, owner] of this.accounts) if (owner === account) socket.terminate();
  }
  reconnect(account: string): void {
    this.offline.delete(account);
  }
  project(): SigmaDocument {
    return JSON.parse(JSON.stringify(this.document.project())) as SigmaDocument;
  }
  async listen(): Promise<void> {
    this.server.on("upgrade", (request, socket, head) => {
      const account = String(request.headers.authorization).replace("Bearer ", "");
      if (!this.devices.has(account) || this.offline.has(account) || !request.url?.startsWith(`/documents/${this.node.sharedDocumentId}/socket`)) {
        socket.destroy();
        return;
      }
      this.sockets.handleUpgrade(request, socket, head, (client) => {
        this.accounts.set(client, account);
        client.on("close", () => this.accounts.delete(client));
        client.send(JSON.stringify({ type: "ready", clientId: randomUUID(), role: "editor", epoch: 1, protocol: 1 }));
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("FIXTURE_PORT_REQUIRED");
    this.endpoint = `http://127.0.0.1:${address.port}`;
    cleanups.push(() => this.close());
  }
  private async close(): Promise<void> {
    for (const socket of this.sockets.clients) socket.terminate();
    await new Promise<void>((resolve) => this.sockets.close(() => resolve()));
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    this.document.destroy();
  }
  private async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const json = (value: unknown, status = 200): void => { response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value)); };
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const account = String(request.headers.authorization).replace("Bearer ", "");
    if (this.offline.has(account)) { response.destroy(); return; }
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown> : {};
    if (request.url === "/health") return json({ protocol: 1 });
    const device = this.devices.get(account);
    if (!device) return json({ error: "FORBIDDEN" }, 403);
    if (request.url === "/catalog/capabilities")
      return json({ hierarchySharingEnabled: true, canStartDocumentShare: true, documentShareSource: "entitlement", canStartHierarchyShare: true, hierarchyShareSource: "entitlement" });
    if (request.url === "/catalog/delta") {
      // The device reads the catalog's time as it is now.
      this.trace.push({ at: Date.now(), action: "poll", device });
      return json({ revision: this.revision, nodes: [{ ...this.node }], tombstones: [] });
    }
    const [, id, action] = /^\/documents\/([0-9a-f-]{36})\/([a-z]+)/.exec(request.url ?? "") ?? [];
    if (id !== this.node.sharedDocumentId) return json({ error: "NOT_FOUND" }, 404);
    if (action === "snapshot") return json({ state: toBase64(this.document.snapshot()), role: "editor", epoch: 1, protocol: 1 });
    if (action === "sync") return json({ update: toBase64(this.document.difference(fromBase64(String(body.vector)))), role: "editor", epoch: 1, protocol: 1 });
    if (action === "members" || action === "backups") return json([]);
    if (action !== "updates") return json({ error: "NOT_FOUND" }, 404);
    const operations = body.operations as { operationId: string; update: string; kind: string }[];
    for (const { operationId, update, kind } of operations) this.accept(account, device, operationId, update, kind);
    return json({ acks: operations.map(({ operationId }, index) => ({ operationId, seq: index + 1 })) });
  }
  /** Takes an edit once (`receipts`), as the real room does, and passes it to every open connection. */
  private accept(account: string, device: string, operationId: string, update: string, kind: string): void {
    if (this.receipts.has(operationId)) return;
    this.receipts.add(operationId);
    this.document.applyUpdate(fromBase64(update));
    const now = Date.now();
    this.trace.push({ at: now, action: "accept", device, op: operationId });
    // The change the sharing server is asked for: the catalog's time moves with the content, at most once a throttle.
    if (this.rules.serverTouch && this.catalogAt + this.rules.throttle <= now) {
      this.catalogAt = now;
      this.node.updatedAt = new Date(now).toISOString();
      this.node.revision = ++this.revision;
    }
    const message = (bytes: string) => JSON.stringify({ type: "update", update: bytes, seq: this.receipts.size, identity: { actorId: account, operationId, kind } });
    for (const socket of this.sockets.clients) {
      if (socket.readyState !== 1) continue;
      const owner = this.accounts.get(socket)!;
      if (!this.garbled.delete(owner)) socket.send(message(update));
      else socket.send(message(toBase64(fromBase64(update).subarray(0, 12))));
    }
  }
}

/** One person's app: main's sessions and catalog in its own data folder, and one window on the material. */
class Device {
  readonly account = randomUUID();
  sessions!: CollaborationSessions;
  catalog!: DesktopSharedCatalog;
  window?: RendererDocumentSession;
  fileId = "";
  private directory = "";
  private recordsContentTime = true;
  constructor(private readonly server: SharingServer, readonly name: string, private readonly trace: SyncProtocolTraceEvent[], private readonly block: string) {
    server.join(this.account, name);
  }
  /** Starts the app (again, on the same data after `quit`), with this account signed in, and reads the catalog. */
  async start(recordContentTime = true): Promise<void> {
    this.recordsContentTime = recordContentTime;
    vi.stubEnv("SIGMA_COLLABORATION_URL", "");
    if (!this.directory) {
      this.directory = await fs.mkdtemp(path.join(os.tmpdir(), `sigma-sync-trace-${this.name}-`));
      directories.push(this.directory);
    }
    const local = new LocalSigmaDocStore(this.directory);
    await local.initializeWorkspace({ initialDocument: createBlankDocument("local") });
    this.sessions = new CollaborationSessions(this.directory, local, (event: CollaborationEvent) => this.window?.receive(event), "0.553.0");
    const { account, server } = this;
    Object.defineProperty(this.sessions, "auth", { value: {
      initialize: async () => {}, user: () => ({ id: account }), cancelSignIn: () => {},
      accountSignal: () => new AbortController().signal, authorization: async () => `Bearer ${account}`, config: { apiUrl: server.endpoint },
    } });
    this.sessions.protocolTrace = (move) => {
      if (move.fileId && move.fileId !== this.fileId) return;
      this.trace.push({ at: move.at, action: move.action, device: this.name, ...(move.operationId ? { op: move.operationId } : {}) });
    };
    await this.sessions.initialize();
    this.catalog = new DesktopSharedCatalog(this.sessions.directory, local, catalogSessionsPort(this.sessions), () => {});
    // Before this change: the catalog took no time from the sessions.
    if (!recordContentTime) this.sessions.onContentChange = () => {};
    local.setLibraryAuthority(this.catalog.authority());
    await this.catalog.refresh();
    this.fileId = (await CatalogCache.open(this.sessions.directory, account)).navigationId(server.node);
  }
  /** Opens the material in a window: it connects and catches up. */
  async open(): Promise<void> {
    await this.sessions.openCatalogDocument(this.fileId, this.server.node.sharedDocumentId!);
    const info = this.sessions.describe(this.fileId);
    const bridge = {
      update: (fileId: string, update: string, operationId: string, kind: "manual" | "undo" | "redo", epoch: number, journal?: string) =>
        this.sessions.update(fileId, update, operationId, kind, epoch, journal),
      repair: (fileId: string, update: string, operationId: string, epoch: number, journal?: string) => this.sessions.repair(fileId, update, operationId, epoch, journal),
      presence: async () => {},
      flush: (fileId: string) => this.sessions.flush(fileId, true),
    } as unknown as CollaborationBridge;
    this.window?.destroy();
    this.window = new RendererDocumentSession({ ...info, binding: { ...info.binding, localFileId: this.fileId } }, bridge);
    await this.sessions.view(this.fileId);
  }
  /** Closes the material's window: the connection goes, the journal stays. */
  async close(): Promise<void> {
    await this.sessions.view(null);
  }
  /** The person types in their paragraph; main saves it and sends it when it can. Returns when it was typed. */
  async type(text: string): Promise<number> {
    const before = this.window!.project();
    const at = Date.now();
    this.window!.change(before, withText(before, this.block, text));
    expect(await this.window!.writesSaved()).toBe(true);
    for (let round = 0; round < 2; round++) await this.sessions.flush(this.fileId, true).catch(() => {});
    return at;
  }
  /** Sends what waits, after the network came back: the next retry does the same. */
  async sync(): Promise<void> {
    for (let round = 0; round < 2; round++) await this.sessions.flush(this.fileId, true).catch(() => {});
  }
  /** The updated time the list shows for the material now (ms), written to the trace. */
  async listed(): Promise<number> {
    const file = (await this.catalog.searchOverview()).files.find((item) => item.fileId === this.fileId)!;
    const value = Date.parse(file.updatedAt);
    this.trace.push({ at: Date.now(), action: "listed", device: this.name, value });
    return value;
  }
  sees(block: string): string {
    return textOf(this.window!.project(), block);
  }
  /** Quits the app once what it keeps of the list is on disk. */
  async quit(): Promise<void> {
    const shown = Math.floor((await this.listed()) / LISTED_TIME_RESOLUTION_MS);
    if (this.recordsContentTime) await vi.waitFor(async () => {
      const saved = (await CatalogCache.open(this.sessions.directory, this.account)).data.mappings[this.server.node.id].editedAt;
      expect(Math.floor(Date.parse(saved ?? "") / LISTED_TIME_RESOLUTION_MS)).toBeGreaterThanOrEqual(shown);
    });
    this.window?.destroy();
    this.window = undefined;
    await this.sessions.close();
  }
}

async function play(name: string, rules: SyncProtocolRules, recordContentTime = true) {
  const trace: SyncProtocolTraceEvent[] = [];
  const server = new SharingServer(rules, trace);
  await server.listen();
  const a = new Device(server, "A", trace, "p_a");
  const b = new Device(server, "B", trace, "p_b");
  cleanups.push(async () => {
    for (const device of [a, b]) {
      device.window?.destroy();
      await device.sessions?.close();
    }
  });
  const shared = Date.parse(server.node.updatedAt!);
  for (const device of [a, b]) {
    await device.start(recordContentTime);
    await device.open();
  }
  const times: Record<string, number> = { shared };

  // 1. Both have it open; A types. B sees it at once; both list the edit.
  times.a1 = await a.type("Aの1");
  await vi.waitFor(() => expect(b.sees("p_a")).toBe("Aの1"));
  times.listedA1 = await a.listed();
  times.listedB1 = await b.listed();

  // 2. B's network goes. Both type; B's edit waits on B, A's goes to the server only.
  server.disconnect(b.account);
  await vi.waitFor(() => expect(trace.some((event) => event.device === "B" && event.action === "disconnect")).toBe(true));
  times.b1 = await b.type("Bの1");
  times.a2 = await a.type("Aの2");
  times.listedOfflineB = await b.listed();
  expect(b.sees("p_a")).toBe("Aの1");

  // 3. B is back: it catches up and sends what waited. Each sees the other's edit.
  server.reconnect(b.account);
  await b.sync();
  await vi.waitFor(() => expect(b.sees("p_a")).toBe("Aの2"));
  await vi.waitFor(() => expect(a.sees("p_b")).toBe("Bの1"));
  times.listedBackA = await a.listed();
  times.listedBackB = await b.listed();

  // 4. B closes the material; A types after the server's throttle. B reads the catalog, then opens it again.
  await b.close();
  await new Promise((resolve) => setTimeout(resolve, rules.throttle + 50));
  times.a3 = await a.type("Aの3");
  await b.catalog.refresh();
  times.listedClosedB = await b.listed();
  await b.open();
  await vi.waitFor(() => expect(b.sees("p_a")).toBe("Aの3"));

  // 5. A's edit reaches B's open window cut short: B takes it at the next retry, not after the minute between syncs.
  server.garbled.add(b.account);
  await a.type("Aの4");
  const garbledAt = Date.now();
  await vi.waitFor(() => expect(b.sees("p_a")).toBe("Aの4"), { timeout: 20_000, interval: 200 });
  times.garbledTaken = Date.now() - garbledAt;
  await a.type("Aの3");
  await vi.waitFor(() => expect(b.sees("p_a")).toBe("Aの3"));

  // 6. B restarts: its list keeps what it showed, and the material is as the server has it.
  times.beforeRestartB = await b.listed();
  await b.quit();
  await b.start(recordContentTime);
  times.afterRestartB = await b.listed();
  await b.open();
  await a.sync();
  await b.sync();

  // Nothing is lost: both devices and the server hold every edit.
  for (const device of [a, b]) {
    expect(device.sees("p_a")).toBe("Aの3");
    expect(device.sees("p_b")).toBe("Bの1");
    expect(device.sessions.project(device.fileId)).toEqual(server.project());
  }
  const header = JSON.stringify({ rules });
  const text = [header, ...trace.map((event) => JSON.stringify(event))].join("\n") + "\n";
  const out = process.env.SIGMA_SYNC_TRACE_DIR;
  if (out) {
    await fs.mkdir(out, { recursive: true });
    await fs.writeFile(path.join(out, `${name}.jsonl`), text);
  }
  return { times, trace };
}

const minute = (ms: number) => Math.floor(ms / LISTED_TIME_RESOLUTION_MS);

it("lists each device's own edits and those it received open, without the server's catalog moving (this repository)", async () => {
  const { times, trace } = await play("device-only", { recordEditTime: true, serverTouch: false, throttle: 0 });
  expect(times.listedA1).toBeGreaterThanOrEqual(times.a1);
  expect(times.listedB1).toBeGreaterThanOrEqual(times.a1);
  expect(times.listedOfflineB).toBeGreaterThanOrEqual(times.b1);
  expect(times.listedBackA).toBeGreaterThanOrEqual(times.b1);
  expect(times.listedBackB).toBeGreaterThanOrEqual(times.b1);
  // What the server does not say: A's edit while B had the material closed is not B's to date.
  expect(times.listedClosedB).toBeLessThan(times.a3);
  expect(minute(times.afterRestartB)).toBe(minute(times.beforeRestartB));
  // A retry comes every 5 seconds; the sync of an open material, every minute.
  expect(times.garbledTaken).toBeLessThan(15_000);
  // The moves the protocol model knows, all of them made.
  const actions = new Set(trace.map((event) => event.action));
  for (const action of ["restart", "edit", "accept", "ack", "connect", "disconnect", "push", "sync", "poll", "listed"]) expect(actions).toContain(action);
}, 60_000);

it("lists a peer's edit to a closed material once the server's catalog moves with the content (a change to the sharing server)", async () => {
  const { times } = await play("fixed", { recordEditTime: true, serverTouch: true, throttle: 300 });
  expect(times.listedClosedB).toBeGreaterThanOrEqual(times.a3);
  expect(minute(times.afterRestartB)).toBe(minute(times.beforeRestartB));
}, 60_000);

it("lists the time of sharing after edits when the catalog takes no time from the sessions (the trace check must refuse it)", async () => {
  // As before this change. CI expects `check-trace` to refuse this trace: the checker is not satisfied by anything.
  const { times } = await play("stale", { recordEditTime: true, serverTouch: false, throttle: 0 }, false);
  expect(times.listedA1).toBe(times.shared);
  expect(times.listedB1).toBe(times.shared);
  expect(times.afterRestartB).toBe(times.shared);
}, 60_000);
