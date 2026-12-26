import "../electron/node-mathlive";
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { CollaborationSessions } from "../../electron/collaboration/sessions";
import { LocalSigmaDocStore } from "../../electron/local-sigma-doc-store";
import type { CollaborationBridge } from "../../src/features/collaboration/model/bridge";
import { SharedDocument } from "../../src/features/collaboration/model/shared-document";
import { fromBase64, toBase64, type OperationIdentity } from "../../src/features/collaboration/model/protocol";
import { RendererDocumentSession } from "../../src/features/collaboration/renderer/session";
import type { ObjectValue } from "../../src/features/collaboration/model/value";
import { createBlankDocument } from "../../src/lib/blank-document";

test.skip(process.env.SIGMA_WEB_E2E !== "1", "Run pnpm run web:build before the shared Web tests.");

const desktop = randomUUID(), web = randomUUID(), id = randomUUID();
const title = "再接続の確認";
const prefix = `/documents/${id}`;
const capabilities = Object.fromEntries(["read", "editDocument", "createChildren", "rename", "move", "deleteDescendants", "invite", "manageEditorViewer", "appointAdmin", "stopRootShare", "deleteRootShare", "restoreDocument", "startHierarchyShare"].map(key => [key, true]));
const expected = ["alpha A", "beta B"];
const blocks = (document: { content?: unknown }) => (document.content as ObjectValue[]).map(block =>
  (block.children as ObjectValue[]).map(child => child.text).join(""));
type Operation = OperationIdentity & { update: string };

// Synthetic identities and room, real browser, IndexedDB, desktop sessions and journal.
// This is not the Electron shell, OAuth, deployed Worker or a test against user data.
class Room {
  document!: SharedDocument;
  epoch = 0;
  readonly server = createServer((req, res) => void this.reply(req, res).catch(error => res.destroy(error)));
  connected = false;
  readonly attempts: Operation[] = [];
  readonly accepted = new Map<string, number>();
  waiting = false;
  readonly join = Promise.withResolvers<void>();
  private readonly sockets: WebSocketRoute[] = [];
  desktopOffline = false;
  webOffline = false;
  dropped = 0;
  webSyncs = 0;
  offlineRequests = 0;
  site = "";

  constructor(readonly saved: string) { this.begin("alpha", "beta"); }

  private begin(left: string, right: string) {
    const initial = createBlankDocument(title);
    initial.content = [
      { type: "paragraph", id: "left", children: [{ type: "text", text: left }] },
      { type: "paragraph", id: "right", children: [{ type: "text", text: right }] },
    ];
    this.document?.destroy();
    this.document = new SharedDocument();
    this.document.initialize(JSON.parse(JSON.stringify(initial)), { sharedDocumentId: id, epoch: ++this.epoch });
  }

  /** Someone puts an earlier version back: the room goes on with another document, and ends the connections to the former one. */
  async restore(left: string, right: string) {
    this.begin(left, right);
    for (const socket of this.sockets.splice(0)) await socket.close({ code: 4409, reason: "EPOCH_CHANGED" });
  }

  async start(page: Page) {
    // Hold the handshake, not a UI timer. A connected room would push a peer
    // change. No such push is possible while this Web visitor is still joining.
    await page.routeWebSocket(url => url.pathname === `/api/collaboration${prefix}/socket` && url.searchParams.get("actor") === web, async socket => {
      this.waiting = true;
      await this.join.promise;
      this.connected = true;
      this.sockets.push(socket);
    });
    await new Promise<void>(resolve => this.server.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("NO_PORT");
    this.site = `http://127.0.0.1:${address.port}`;
    const out = path.resolve(__dirname, "../../out");
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== this.site) return route.abort();
      if (url.pathname.startsWith("/api/")) return route.continue();
      const asset = path.resolve(out, "." + (url.pathname === "/" ? "/index.html" : url.pathname));
      if (!asset.startsWith(out + path.sep)) return route.abort();
      return route.fulfill({ path: asset }).catch(() => route.fulfill({ status: 404 }));
    });
  }

  private async reply(request: IncomingMessage, response: ServerResponse) {
    const json = (value: unknown, status = 200) => {
      response.writeHead(status, { "Content-Type": "application/json", "X-Sigma-Actor": web }).end(JSON.stringify(value));
    };
    if (request.url === "/api/auth/session") return json({ user: { actorId: web, displayName: "Web" } });
    const viaWeb = request.url?.startsWith("/api/collaboration/");
    const actor = viaWeb ? request.headers["x-sigma-actor"] : request.headers.authorization?.slice("Bearer ".length);
    if (actor !== (viaWeb ? web : desktop)) return json({ error: "AUTH_REQUIRED" }, 401);
    if (this.desktopOffline && actor === desktop) { this.offlineRequests++; return response.destroy(); }
    if (this.webOffline && viaWeb) return response.destroy();
    const route = request.url?.replace(/^\/api\/collaboration/, "");
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    if (route === "/catalog/delta") return json({ revision: 1, nodes: [{ id: "catalog", kind: "document", parentId: null, isShareRoot: true, ownerId: desktop, createdBy: desktop, name: title, sharedDocumentId: id, state: "active", role: "editor", capabilities, titleVersion: 1, revision: 1 }], tombstones: [] });
    if (route === `${prefix}/snapshot`) return json({ state: toBase64(this.document.snapshot()), epoch: this.epoch, role: "editor" });
    if (body.epoch !== this.epoch) return json({ error: "EPOCH_CHANGED" }, 409);
    if (route === `${prefix}/sync`) {
      if (viaWeb) this.webSyncs++;
      return json({ update: toBase64(this.document.difference(fromBase64(body.vector))), epoch: this.epoch, role: "editor" });
    }
    if (route !== `${prefix}/updates`) return json({ error: "NOT_FOUND" }, 404);
    const operations: Operation[] = body.operations;
    if (operations.some(op => op.actorId !== actor)) return json({ error: "WRONG_ACTOR" }, 400);
    this.attempts.push(...operations);
    for (const op of operations) {
      if (this.accepted.has(op.operationId)) continue;
      this.document.applyUpdate(fromBase64(op.update));
      this.accepted.set(op.operationId, this.accepted.size + 1);
      await writeFile(this.saved, this.document.snapshot());
    }
    // Drop only the first desktop response AFTER the room has durably accepted the edit.
    if (actor === desktop && !this.dropped) { this.dropped++; return response.destroy(); }
    return json({ acks: operations.map(({ operationId }) => ({ operationId, seq: this.accepted.get(operationId) })) });
  }

  async close() {
    this.join.resolve();
    this.server.closeAllConnections();
    await new Promise<void>(resolve => this.server.close(() => resolve()));
    this.document.destroy();
  }
}

// Exercise the app's disk and network paths directly. Only the account is supplied by the fixture.
async function openDesktop(root: string, room: Room) {
  let renderer: RendererDocumentSession | undefined;
  const sessions = new CollaborationSessions(root, new LocalSigmaDocStore(root), event => renderer?.receive(event));
  const account = new AbortController();
  Object.defineProperty(sessions, "auth", { value: {
    initialize: async () => {}, cancelSignIn: () => {}, user: () => ({ id: desktop }),
    accountSignal: () => account.signal, authorization: async () => `Bearer ${desktop}`, config: { apiUrl: room.site },
  } });
  try {
    await sessions.initialize();
    await sessions.openCatalogDocument("file", id);
    const bridge: Pick<CollaborationBridge, "update" | "repair" | "flush" | "presence"> = {
      update: sessions.update.bind(sessions), repair: sessions.repair.bind(sessions),
      flush: sessions.flush.bind(sessions), presence: async () => {},
    };
    renderer = new RendererDocumentSession(sessions.describe("file"), bridge as CollaborationBridge);
    return { sessions, renderer, close: async () => { renderer?.destroy(); renderer = undefined; await sessions.close(); } };
  } catch (error) { await sessions.close(); throw error; }
}

async function browserRecord(page: Page) {
  const record = await page.evaluate(key => new Promise<{ state: string; outbox: unknown[] }>((resolve, reject) => {
    const req = indexedDB.open("sigma-studio-shared");
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const read = req.result.transaction("journals").objectStore("journals").get(key);
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(read.error);
      req.result.close();
    };
  }), `${web}/${id}`);
  const local = new SharedDocument(fromBase64(record.state));
  try { return { blocks: blocks(local.project()), pending: record.outbox.length }; }
  finally { local.destroy(); }
}

test("a Web reader catches an offline desktop edit accepted during handshake despite a lost save reply", async ({ page }) => {
  test.setTimeout(60_000);
  const root = await mkdtemp(path.join(tmpdir(), "sigma-web-reconnect-"));
  const room = new Room(path.join(root, "accepted.yjs"));
  let peer: Awaited<ReturnType<typeof openDesktop>> | undefined;
  try {
    await room.start(page);
    peer = await openDesktop(root, room);
    await peer.sessions.flush("file", true);
    room.desktopOffline = true;
    const before = peer.renderer.project(), next = structuredClone(before);
    next.content[0] = { type: "paragraph", id: "left", children: [{ type: "text", text: expected[0] }] };
    peer.renderer.change(before, next);
    expect(await peer.renderer.writesSaved()).toBe(true);
    await peer.sessions.flush("file");
    await expect(peer.sessions.flush("file", true)).rejects.toThrow("NETWORK_UNAVAILABLE");
    expect(room.offlineRequests).toBeGreaterThan(0);
    expect(peer.sessions.describe("file").detail?.pendingOperations).toBe(1);
    await peer.close();
    peer = undefined;
    expect(blocks(room.document.project())).toEqual(["alpha", "beta"]);

    await page.goto(room.site);
    const open = page.getByRole("button", { name: title, exact: true });
    const paragraph = (id: string) => page.locator(`.page-flow [data-sigma-doc-id="${id}"]`).first();
    await open.click();
    await expect(paragraph("left")).toHaveText("alpha");
    await expect.poll(() => room.waiting, { message: "browser requested its socket" }).toBe(true);
    await paragraph("right").click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(" B");
    const onlyWeb = ["alpha", expected[1]];
    await expect.poll(() => blocks(room.document.project())).toEqual(onlyWeb);
    await expect.poll(() => browserRecord(page)).toEqual({ blocks: onlyWeb, pending: 0 });

    peer = await openDesktop(root, room);
    expect(blocks(peer.renderer.project())).toEqual([expected[0], "beta"]);
    room.desktopOffline = false;
    await expect(peer.sessions.flush("file", true, true)).rejects.toThrow("NETWORK_UNAVAILABLE");
    expect(room.dropped).toBe(1);
    expect(blocks(room.document.project())).toEqual(expected);
    expect(peer.sessions.describe("file").detail?.pendingOperations).toBe(1);
    await peer.sessions.flush("file", true, true);
    expect(peer.sessions.describe("file").detail?.pendingOperations).toBe(0);
    const attempts = room.attempts.filter(op => op.actorId === desktop);
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toEqual(attempts[0]);
    expect(room.accepted.size).toBe(2);
    expect(blocks(peer.renderer.project())).toEqual(expected);
    const persisted = new SharedDocument(await readFile(room.saved));
    const authoritative = blocks(persisted.project());
    try { expect(authoritative).toEqual(expected); }
    finally { persisted.destroy(); }

    // No socket could carry A's change, nor is there any user action after the handshake.
    expect(room.connected).toBe(false);
    await expect(paragraph("left")).toHaveText("alpha");
    const syncs = room.webSyncs;
    room.join.resolve();
    await expect(paragraph("left")).toHaveText(expected[0]);
    await expect(paragraph("right")).toHaveText(expected[1]);
    await expect.poll(() => browserRecord(page)).toEqual({ blocks: expected, pending: 0 });
    expect(room.connected).toBe(true);
    // Other legitimate flushes (such as the editor's autosave) can also pull.
    // Count user operations separately from the number of HTTP requests.
    expect(room.webSyncs).toBeGreaterThan(syncs);
    expect(room.attempts.map(op => op.actorId)).toEqual([web, desktop, desktop]);
    expect([...room.accepted]).toEqual([[room.attempts[0].operationId, 1], [attempts[0].operationId, 2]]);
    await page.screenshot({ path: test.info().outputPath("web-after-join.png") });
    await peer.close();
    peer = undefined;
    room.desktopOffline = true;
    peer = await openDesktop(root, room);
    expect(blocks(peer.renderer.project())).toEqual(expected);
    expect(peer.sessions.describe("file").detail?.pendingOperations).toBe(0);
    await page.reload();
    await open.click();
    for (const [index, id] of ["left", "right"].entries()) await expect(paragraph(id)).toHaveText(expected[index]);
    await expect.poll(() => browserRecord(page)).toEqual({ blocks: expected, pending: 0 });
    expect(room.attempts.map(op => op.actorId)).toEqual([web, desktop, desktop]);
    expect(room.accepted.size).toBe(2);
    expect(room.dropped).toBe(1);
    await writeFile(test.info().outputPath("reconnect-observations.json"), JSON.stringify({
      expected, authoritative, desktopRestart: blocks(peer.renderer.project()), webReload: await browserRecord(page),
      offlineRequests: room.offlineRequests, droppedReplies: room.dropped,
      attempts: room.attempts.map(({ actorId, operationId }) => ({
        actor: actorId === desktop ? "desktop" : "web", operationId, seq: room.accepted.get(operationId),
      })),
    }, null, 2));
  } finally {
    await peer?.close();
    await room.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("edits that a browser could not send before the material went on to another version come out as a file", async ({ page }) => {
  const root = await mkdtemp(path.join(tmpdir(), "sigma-web-version-"));
  const room = new Room(path.join(root, "accepted.yjs"));
  try {
    await room.start(page);
    room.join.resolve();
    const open = page.getByRole("button", { name: title, exact: true });
    const paragraph = (id: string) => page.locator(`.page-flow [data-sigma-doc-id="${id}"]`).first();
    const save = page.getByRole("button", { name: "ファイルに保存" });
    const file = async (nth = 0) => {
      const [download] = await Promise.all([page.waitForEvent("download"), save.nth(nth).click()]);
      return { name: download.suggestedFilename(), blocks: blocks(JSON.parse(await readFile(await download.path(), "utf8"))) };
    };
    const writeUnsent = async (before: string) => {
      await expect(paragraph("right")).toHaveText(before);
      room.webOffline = true;
      await paragraph("right").click();
      await page.keyboard.press("End");
      await page.keyboard.insertText(" B");
      await expect.poll(async () => (await browserRecord(page)).pending).toBe(1);
    };
    const name = `${title} のコピー.sigma`;

    // The page was closed in between. This record of a former version is what the material did not open with any more.
    await page.goto(room.site);
    await open.click();
    await writeUnsent("beta");
    await page.goto("about:blank");
    await room.restore("alpha 2", "beta 2");
    room.webOffline = false;
    await page.goto(room.site);
    await open.click();
    await expect(paragraph("right")).toHaveText("beta 2");
    await expect(page.getByRole("status").filter({ hasText: "送れなかった編集を" })).toBeVisible();
    expect(await file()).toEqual({ name, blocks: ["alpha", expected[1]] });
    await expect.poll(() => browserRecord(page)).toEqual({ blocks: ["alpha 2", "beta 2"], pending: 0 });

    // The page is open when the version changes.
    await writeUnsent("beta 2");
    await room.restore("alpha 3", "beta 3");
    room.webOffline = false;
    await expect(page.getByRole("alert").filter({ hasText: "共有教材が新しい版に変わりました" })).toContainText("送れていない編集は、新しい版には入りません。");
    await page.getByRole("button", { name: "新しい版を開く" }).click();
    await expect(paragraph("right")).toHaveText("beta 3");

    // Both are still in this browser when it comes back, and nothing of them reached the room.
    await page.reload();
    await expect(save).toHaveCount(2);
    expect([await file(0), await file(1)]).toEqual([{ name, blocks: ["alpha 2", "beta 2 B"] }, { name, blocks: ["alpha", expected[1]] }]);
    expect(room.attempts).toEqual([]);
    expect(blocks(room.document.project())).toEqual(["alpha 3", "beta 3"]);
  } finally {
    await room.close();
    await rm(root, { recursive: true, force: true });
  }
});
