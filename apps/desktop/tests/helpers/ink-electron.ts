import { _electron as electron, expect, type ElectronApplication, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { WebSocketServer } from "ws";
import type { SigmaDocument } from "@/features/document";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { fromBase64, MAX_DOCUMENT_BYTES } from "@/features/collaboration/model/protocol";
import { settleMergedNotebook } from "@/lib/notebook";
import { SharedDocumentJournal } from "../../electron/collaboration/journal";
import { CatalogCache } from "../../electron/collaboration/catalog-cache";
import { handleSessionPrompts } from "../electron/session-prompts";
import { openMaterial } from "../electron/open-material";
import type { RoomSocketEnd } from "./ink-room";
// Playwright transpiles tests to require(). Resolve the same DOM-free MathLive
// entry that the desktop main bundle selects through the node/import conditions.
const hook = registerHooks({
  resolve(specifier, context, next) {
    return next(specifier, specifier === "mathlive" ? { ...context, conditions: ["node", "import"] } : context);
  },
});
const load = createRequire(__filename);
const { InkRoom }: typeof import("./ink-room") = load("./ink-room");
const { readSharedNotebook }: typeof import("@/features/collaboration/model/ink-commit") =
  load("../../src/features/collaboration/model/ink-commit");
hook.deregister();

const root = path.resolve(__dirname, "../..");
const executablePath = createRequire(path.join(root, "package.json"))("electron") as string;
export const actors = [randomUUID(), randomUUID()];
export const sharedId = randomUUID();

export class NotebookRoom extends InkRoom {
  endpoint = "";
  protected readonly echo = false;
  private readonly ws = new WebSocketServer({ noServer: true });
  private readonly http = createServer(async (request, response) => {
    const from = actors.findIndex(id => request.headers.authorization === "Bearer " + id);
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(Buffer.from(part));
    const answer = this.answer(from, request.url ?? "", parts.length ? JSON.parse(Buffer.concat(parts).toString()) : undefined);
    if (answer) response.writeHead(answer.status, { "Content-Type": "application/json" }).end(JSON.stringify(answer.body));
  });

  constructor(empty: SigmaDocument) {
    super(empty, sharedId, actors);
  }

  async listen() {
    this.http.on("upgrade", (request, socket, head) => {
      const index = actors.findIndex(id => request.headers.authorization === "Bearer " + id);
      if (index < 0 || this.offline.has(index)) return socket.destroy();
      this.ws.handleUpgrade(request, socket, head, client => {
        const end: RoomSocketEnd = {
          get readyState() { return client.readyState; },
          send: data => client.send(data),
          end: code => { if (code === 1006) client.terminate(); else client.close(code); },
        };
        this.sockets.set(end, index);
        client.on("close", () => this.sockets.delete(end));
      });
    });
    await new Promise<void>(resolve => this.http.listen(0, "127.0.0.1", resolve));
    const address = this.http.address();
    if (!address || typeof address === "string") throw new Error("FIXTURE_PORT_REQUIRED");
    this.endpoint = "http://127.0.0.1:" + address.port;
  }

  async close() {
    for (const socket of this.sockets.keys()) socket.end(1006);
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
