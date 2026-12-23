import { _electron as electron, expect, type ElectronApplication, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import type { SigmaDocument } from "@/features/document";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { fromBase64, MAX_DOCUMENT_BYTES, toBase64 } from "@/features/collaboration/model/protocol";
import type { InkCommitRequest } from "@/features/collaboration/model/ink-commit";
import { settleMergedNotebook } from "@/lib/notebook";
import { SharedDocumentJournal } from "../../electron/collaboration/journal";
import { CatalogCache } from "../../electron/collaboration/catalog-cache";
import { handleSessionPrompts } from "../electron/session-prompts";
import { openMaterial } from "../electron/open-material";
// Playwright transpiles tests to require(). Resolve the same DOM-free MathLive
// entry that the desktop main bundle selects through the node/import conditions.
const hook = registerHooks({
  resolve(specifier, context, next) {
    return next(specifier, specifier === "mathlive" ? { ...context, conditions: ["node", "import"] } : context);
  },
});
const load = createRequire(__filename);
const { InkServer }: typeof import("./ink-server-role") = load("./ink-server-role");
const { prepareInkCommit, readSharedNotebook }: typeof import("@/features/collaboration/model/ink-commit") =
  load("../../src/features/collaboration/model/ink-commit");
hook.deregister();

const root = path.resolve(__dirname, "../..");
const executablePath = createRequire(path.join(root, "package.json"))("electron") as string;
export const actors = [randomUUID(), randomUUID()];
export const sharedId = randomUUID();

export class NotebookRoom {
  readonly remote: InstanceType<typeof InkServer>;
  readonly offline = new Set<number>();
  readonly viewers = new Set<number>();
  readonly sockets = new Map<WebSocket, number>();
  readonly refused: string[] = [];
  readonly received: string[] = [];
  readonly accepted: string[][] = [];
  readonly replayed: string[] = [];
  holdReply?: number;
  held?: string;
  versions = ["2.0", "2.1"];
  creations = 0;
  initialized = false;
  error?: unknown;
  endpoint = "";
  private readonly ws = new WebSocketServer({ noServer: true });
  private readonly http = createServer(async (request, response) => {
    const reply = (body: unknown, status = 200) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    try {
      const index = actors.findIndex(id => request.headers.authorization === "Bearer " + id);
      const route = request.url ?? "";
      if (route === "/health") return reply({ protocol: 1, revision: "fixture" });
      if (route === "/contract") return reply({ protocol: 1, sigmaDocVersions: this.versions });
      if (index < 0 || this.offline.has(index)) return reply({ error: "OFFLINE" }, 503);
      if (route === "/documents") {
        this.creations++;
        return reply({ id: sharedId, epoch: 1 });
      }
      const prefix = "/documents/" + sharedId + "/";
      if (!route.startsWith(prefix)) return reply({ error: "OFFLINE" }, 503);
      const parts: Buffer[] = [];
      for await (const part of request) parts.push(Buffer.from(part));
      const body = parts.length ? JSON.parse(Buffer.concat(parts).toString()) : {};
      const action = route.slice(prefix.length);
      const role = this.viewers.has(index) ? "viewer" : "editor";
      const room = this.remote;
      if (action === "initialize") {
        if (!this.initialized) {
          room.body.destroy();
          room.body = new SharedDocument(fromBase64(body.state, MAX_DOCUMENT_BYTES));
          if (room.placed().length || room.body.project().ink) throw new Error("INITIAL_BODY_CONTAINS_INK");
          this.initialized = true;
        }
        return reply({});
      }
      if (action === "sync") return reply({ update: toBase64(room.body.difference(fromBase64(body.vector))), role, epoch: 1, protocol: 1 });
      if (action === "snapshot") return reply({ state: toBase64(room.body.snapshot()), role, epoch: 1, protocol: 1 });
      if (action === "chunks") return reply({ ...room.chunks(body), role });
      if (action === "backups") return reply([]);
      if (action === "members") return reply(actors.map(user_id => ({ user_id, role })));
      if (role === "viewer") return reply({ error: "READ_ONLY" }, 403);
      if (action === "updates") {
        const acks = [];
        for (const operation of body.operations) {
          const refusal = room.updates(fromBase64(operation.update, MAX_DOCUMENT_BYTES));
          if (refusal) return reply({ error: "INVALID_REQUEST", reason: refusal.error, operationId: operation.operationId }, 400);
          acks.push({ operationId: operation.operationId, seq: room.bodySeq });
          this.broadcast(index, { type: "update", update: operation.update, identity: {
            actorId: actors[index], operationId: operation.operationId, kind: operation.kind,
          } });
        }
        return reply({ acks });
      }
      if (action === "ink/commit") {
        const commit = body as InkCommitRequest;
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
            actorId: actors[index], operationId: commit.operationId, kind: commit.kind,
          } });
          for (const chunk of commit.chunks) this.broadcast(index, {
            type: "inkUpdate", chunkId: chunk.id, update: chunk.update, seq: room.units.get(chunk.id)!.seq,
          });
        }
        // The server has committed. Never deliver its acknowledgement to the process about to die.
        if (this.holdReply === index) {
          this.held = commit.operationId;
          return;
        }
        return reply(result.accepted);
      }
      return reply({}, 404);
    } catch (error) {
      this.error = error;
      return reply({ error: "FIXTURE_FAILURE" }, 500);
    }
  });

  constructor(empty: SigmaDocument) {
    this.remote = new InkServer(empty, sharedId);
  }

  async listen() {
    this.http.on("upgrade", (request, socket, head) => {
      const index = actors.findIndex(id => request.headers.authorization === "Bearer " + id);
      if (index < 0 || this.offline.has(index)) return socket.destroy();
      this.ws.handleUpgrade(request, socket, head, client => {
        this.sockets.set(client, index);
        client.on("close", () => this.sockets.delete(client));
      });
    });
    await new Promise<void>(resolve => this.http.listen(0, "127.0.0.1", resolve));
    const address = this.http.address();
    if (!address || typeof address === "string") throw new Error("FIXTURE_PORT_REQUIRED");
    this.endpoint = "http://127.0.0.1:" + address.port;
  }

  disconnect(peer: number) {
    this.offline.add(peer);
    for (const [socket, index] of this.sockets) if (index === peer) socket.terminate();
  }

  private broadcast(from: number, event: object) {
    for (const [socket, index] of this.sockets) {
      if (index !== from && !this.offline.has(index) && socket.readyState === 1) socket.send(JSON.stringify(event));
    }
  }

  seed(target: SigmaDocument) {
    const initial = this.remote.fetch();
    const made = prepareInkCommit(initial, readSharedNotebook(initial), target);
    expect(this.remote.commit(made.request).status).toBe("ok");
    this.initialized = true;
  }

  document() {
    if (this.error) throw this.error;
    return settleMergedNotebook(this.remote.check());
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

export class NotebookPeer {
  app?: ElectronApplication;
  page!: Page;
  profile = "";
  file = "";
  workspaceId = "";
  private get directory() { return path.join(this.profile, "collaboration-v1"); }
  private get journal() { return path.join(this.directory, "documents", sharedId); }
  constructor(readonly room: NotebookRoom, readonly index: number) {}

  async launch() {
    const env: Record<string, string> = {
      ...Object.fromEntries(Object.entries(process.env).filter((pair): pair is [string, string] => pair[1] !== undefined)),
      NODE_ENV: "development", SIGMA_STUDIO_USER_DATA_DIR: this.profile, SIGMA_COLLABORATION_URL: this.room.endpoint,
      SIGMA_SUPABASE_URL: this.room.endpoint, SIGMA_SUPABASE_ANON_KEY: "sb_publishable_fixture",
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.SIGMA_STUDIO_DEV_SERVER_URL;
    this.app = await electron.launch({ executablePath, args: [root], cwd: root, env });
    const page = this.page = await this.app.firstWindow();
    await handleSessionPrompts(page);
    await page.waitForFunction(() => Boolean(window.desktopAPI?.collaboration));
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await (await this.app.browserWindow(page)).evaluate(win => win.setContentSize(1400, 1050));
  }

  async seed(input: SigmaDocument) {
    this.profile = await mkdtemp(path.join(tmpdir(), "sigma-notebook-peer-"));
    await this.launch();
    const seeded = await this.page.evaluate(async document => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      localStorage.setItem("sigma-notebook-tools", JSON.stringify({ tool: "pen", paperOnly: true }));
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      const api = window.desktopAPI!.storage;
      const { file } = await api.createFileFromDocument({ document });
      return { fileId: file.fileId, workspaceId: file.workspaceId, document: (await api.loadDocument(file.fileId))! };
    }, input);
    // Let the renderer record the seeded tab before stopping. Its startup write
    // can otherwise replace a direct saveWorkspace with the untitled material.
    await openMaterial(this.page, seeded.fileId);
    this.file = seeded.fileId;
    this.workspaceId = seeded.workspaceId;
    const actorId = actors[this.index];
    const encrypted = await this.app!.evaluate(({ safeStorage }, tokens) => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("SECURE_STORAGE_REQUIRED");
      return safeStorage.encryptString(JSON.stringify(tokens)).toString("base64");
    }, { access_token: actorId, refresh_token: "fixture", expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, user: { id: actorId } });
    await this.stop();
    await mkdir(this.directory, { recursive: true });
    await writeFile(path.join(this.directory, "auth.enc"), encrypted, { mode: 0o600 });
    return seeded.document;
  }

  async bind(createJournal = true) {
    const document = this.room.document();
    const actorId = actors[this.index];
    const directory = this.directory;
    const seeded = { fileId: this.file, workspaceId: this.workspaceId, document };
    if (createJournal) {
      const body = new SharedDocument(this.room.remote.body.snapshot());
      await SharedDocumentJournal.create(this.journal, {
        sharedDocumentId: sharedId, epoch: 1, protocol: 1, localFileId: this.file, docId: document.docId,
      }, body);
      body.destroy();
      await writeFile(path.join(directory, "registry.json"), JSON.stringify({ version: 1, files: {
        [this.file]: { sharedDocumentId: sharedId, actorId, role: "editor", operationId: randomUUID(), initialized: true },
      } }));
    }
    const cache = await CatalogCache.open(directory, actorId);
    const nodeId = "33333333-3333-4333-8333-333333333333";
    cache.data.nodes[nodeId] = {
      id: nodeId as never, kind: "document", parentId: null, ownerId: actorId, createdBy: actorId,
      name: seeded.document.metadata.title, sharedDocumentId: sharedId as never, state: "active", isShareRoot: true,
      role: "editor", titleVersion: 1, revision: 1,
      capabilities: { read: true, editDocument: true, createChildren: false, rename: true, move: true, deleteDescendants: true,
        invite: true, manageEditorViewer: true, appointAdmin: true, stopRootShare: true, deleteRootShare: true,
        restoreDocument: true, startHierarchyShare: false },
    };
    cache.data.mappings[nodeId] = { nodeId: nodeId as never, local: { kind: "document", fileId: seeded.fileId },
      workspaceId: seeded.workspaceId, bodyCached: true, docId: seeded.document.docId };
    cache.data.workspaceState = { openFileIds: [seeded.fileId], activeFileId: seeded.fileId };
    await cache.save();
  }

  async sync() {
    await this.page.evaluate(id => window.desktopAPI!.collaboration!.flush(id, true), this.file);
  }

  async saved() {
    return this.page.evaluate(id => window.desktopAPI!.storage.loadDocument(id), this.file);
  }

  async pending() {
    return this.page.evaluate(async id => (await window.desktopAPI!.collaboration!.inkState!(id))?.pending.length, this.file);
  }

  async recorded() {
    const journal = await SharedDocumentJournal.open(this.journal);
    const cache = JSON.parse(await readFile(path.join(this.journal, "ink", "accepted.json"), "utf8"));
    const units = new Map<string, SharedDocument>(cache.chunks.map((chunk: { id: string; state: string }) =>
      [chunk.id, new SharedDocument(fromBase64(chunk.state, MAX_DOCUMENT_BYTES))]));
    try {
      expect(journal.pendingCount()).toBe(0);
      return settleMergedNotebook(readSharedNotebook({ body: journal.document, units }));
    } finally {
      journal.document.destroy();
      for (const unit of units.values()) unit.destroy();
    }
  }

  async kill() {
    const process = this.app!.process();
    const stopped = new Promise<string | null>(resolve => process.once("exit", (_code, signal) => resolve(signal)));
    expect(process.kill("SIGKILL")).toBe(true);
    expect(await stopped).toBe("SIGKILL");
    this.app = undefined;
  }

  async stop() {
    await this.app?.close();
    this.app = undefined;
  }

  async dispose() {
    await this.stop().catch(() => {});
    if (this.profile) await rm(this.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
