import { _electron as electron, expect, type ElectronApplication, type Page } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AiEditRunContext } from "../../electron/ai-edit-run-context";
import { homedir, tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { WebSocketServer } from "ws";
import { createBlankDocument } from "@/lib/blank-document";
import { getDefaultPageLayout, type SigmaDocument } from "@/features/document";
// Before the SigmaDoc schema: it reaches MathLive, which this Node process must load as the SSR build.
import "./node-mathlive";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { createAiEditSessionDocumentDraft, type AiEditSessionDraft } from "@/lib/ai/sigma-doc-edit-schema";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { fromBase64, toBase64 } from "@/features/collaboration/model/protocol";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { SharedDocumentJournal } from "../../electron/collaboration/journal";
import { CatalogCache } from "../../electron/collaboration/catalog-cache";

/**
 * A local material with an AI proposal waiting to be approved, and a shared material served by a fake
 * sharing server in this process. Used by the specs that check what typing does while the app replaces
 * the open document (`ai-approval-keeps-edits`, `replacement-keeps-typing`).
 */

export const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120"><rect x="10" y="10" width="180" height="100" fill="none" stroke="#111111"/><text x="100" y="66" text-anchor="middle">図1</text></svg>';
/** The figure placed in the document, not the proposal's preview of it. */
export const PLACED_FIGURE = ".overlay-shape-image:not(.ai-diff-ghost-shape) img.overlay-image-shape";

export function launchEnv(profile: string, extra: Record<string, string> = {}): Record<string, string> {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
  return { ...env, SIGMA_STUDIO_USER_DATA_DIR: profile, ...extra };
}

export async function seedProfile(prefix = "sigma-ai-approval-keeps-edits-"): Promise<string> {
  const profile = await mkdtemp(path.join(tmpdir(), prefix));
  // Seed before launch: first-run OS locale persistence can race a later IPC setter.
  await mkdir(path.join(profile, "data"), { recursive: true });
  await writeFile(path.join(profile, "data/settings.json"), JSON.stringify({ uiLocale: "ja" }));
  return profile;
}

export async function proposeFigure(app: ElectronApplication, page: Page, client: Client, root: string, profile: string, fileId: string) {
  await client.connect(new StdioClientTransport({
    command: await app.evaluate(() => process.execPath),
    args: [path.join(root, "dist-electron/sigma-doc-mcp-server.cjs")],
    env: { PATH: process.env.PATH ?? "", HOME: homedir(), ELECTRON_RUN_AS_NODE: "1", SIGMA_STUDIO_USER_DATA_DIR: profile },
    stderr: "pipe",
  }));
  const expectedRevision = (await page.evaluate(() => window.desktopAPI!.storage.listFiles())).find((file) => file.fileId === fileId)!.revision;
  const inserted = await client.callTool({ name: "insert_svg_image", arguments: { fileId, expectedRevision, targetId: "p_body", svg: SVG, name: "図1", w: 240 } });
  expect(inserted.isError, JSON.stringify(inserted)).not.toBe(true);
  await expect.poll(() => page.evaluate((id) => window.desktopAPI!.storage.listMcpEditProposals({ status: "pending" })
    .then((items) => items.filter((item) => item.fileId === id).length), fileId)).toBe(1);
}

type RunRequest = { runId: string; payload: { roomId: string; turnId: string } };
type ChatFixtureGlobal = typeof globalThis & { runRequests: RunRequest[]; runResolvers: Array<(result: unknown) => void> };

/**
 * Stands in for the AI provider (ChatGPT): every chat send is recorded, and answered when `proposeFigureFromChat`
 * says so. Call it before the page loads the material, with the chat preference set to this provider.
 */
export async function installChatProvider(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    const fixture = globalThis as ChatFixtureGlobal;
    fixture.runRequests = [];
    fixture.runResolvers = [];
    ipcMain.removeHandler("codex:get-status");
    ipcMain.handle("codex:get-status", () => ({ available: true, running: false, loggedIn: true, codexHome: "", codexBin: "codex", configuredCodexBin: null, account: { type: "chatgpt" }, error: null }));
    ipcMain.removeHandler("codex:list-models");
    ipcMain.handle("codex:list-models", () => ({ models: [{ id: "gpt-e2e-runtime", label: "UI fixture", isDefault: true, defaultReasoningEffort: "high", supportedReasoningEfforts: [{ id: "high" }] }] }));
    ipcMain.removeHandler("ai-edit:run");
    ipcMain.handle("ai-edit:run", (_event, runId: string, payload: { roomId: string; turnId: string }) => new Promise((resolve) => {
      fixture.runRequests.push({ runId, payload });
      fixture.runResolvers.push(resolve);
    }));
  });
}

/** The localStorage entry that makes the chat use the provider `installChatProvider` stands in for. */
export const CHAT_PROVIDER_PREFERENCE = ["sigma-studio:ai-edit-model-preferences", JSON.stringify({ provider: "chatgpt" })] as const;

/**
 * Sends a message of the sidebar chat about `blockId`, and the run proposes a figure there through the real
 * local MCP server (in the run's own context, as the desktop starts it). The proposal belongs to the chat's
 * turn, so once applied, the chat and the AI task dock offer 「元に戻す」.
 */
export async function proposeFigureFromChat(app: ElectronApplication, page: Page, client: Client, root: string, profile: string, fileId: string, blockId: string): Promise<void> {
  const sidebar = page.locator(".ai-sidebar-panel");
  if (!(await sidebar.first().isVisible())) {
    await page.getByRole("button", { name: "AI", exact: true }).click();
    await page.getByRole("menuitem", { name: "AIチャットを開く" }).click();
  }
  await expect(sidebar.first()).toBeVisible();
  const composer = sidebar.locator(".ai-chat-composer:not(.ai-chat-composer--inline)");
  const requests = () => app.evaluate(() => (globalThis as ChatFixtureGlobal).runRequests.length);
  const before = await requests();
  await page.locator(`.text-flow-editor [data-sigma-doc-id="${blockId}"]`).first().click();
  await expect(composer.locator(".ai-chat-chip")).toBeVisible();
  await composer.locator("textarea").fill("図を入れてください。");
  await composer.locator(".ai-chat-send-button").click();
  await expect.poll(requests).toBe(before + 1);
  const request = await app.evaluate((_electron, index) => (globalThis as ChatFixtureGlobal).runRequests[index]!, before);
  const revision = async () => (await page.evaluate(() => window.desktopAPI!.storage.listFiles())).find((file) => file.fileId === fileId)!.revision;
  const contextPath = path.join(profile, "data/ai-run-context", `chatgpt-${request.runId}.run-context.json`);
  await mkdir(path.dirname(contextPath), { recursive: true });
  const context: AiEditRunContext = { version: 1, runId: request.runId, provider: "chatgpt", fileId, fileRevision: await revision(),
    createdAt: new Date().toISOString(), selectedId: blockId, references: [], attachments: [], mentionedDocuments: [],
    roomId: request.payload.roomId, turnId: request.payload.turnId };
  await writeFile(contextPath, JSON.stringify(context));
  await client.connect(new StdioClientTransport({
    command: await app.evaluate(() => process.execPath),
    args: [path.join(root, "dist-electron/sigma-doc-mcp-server.cjs")],
    env: { PATH: process.env.PATH ?? "", HOME: homedir(), ELECTRON_RUN_AS_NODE: "1", SIGMA_STUDIO_USER_DATA_DIR: profile,
      SIGMA_STUDIO_RUN_CONTEXT_FILE: contextPath, SIGMA_STUDIO_MCP_PROVIDER: "chatgpt" },
    stderr: "pipe",
  }));
  const inserted = await client.callTool({ name: "insert_svg_image", arguments: { fileId, expectedRevision: await revision(), runId: request.runId, targetId: blockId, svg: SVG, name: "図1", w: 240 } });
  expect(inserted.isError, JSON.stringify(inserted)).not.toBe(true);
  const nextDocument = await page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), fileId);
  await app.evaluate((_electron, { position, nextDocument }) => {
    (globalThis as ChatFixtureGlobal).runResolvers[position]!({
      draft: { summary: "図を入れる案を作りました。", plan: [], operations: [], warnings: [] },
      nextDocument, operationResults: [], logs: [], repaired: false, changedIds: [], status: "answer", agentThreadId: "ui-fixture-thread", runtime: "codex-mcp",
    });
  }, { position: before, nextDocument });
  await expect.poll(() => page.evaluate((id) => window.desktopAPI!.storage.listMcpEditProposals({ status: "pending" })
    .then((items) => items.filter((item) => item.fileId === id).length), fileId)).toBe(1);
}

export const hasImage = (document: SigmaDocument | null | undefined) =>
  (document?.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).some((shape) => shape.type === "image");

export type SharedMaterial = {
  app: ElectronApplication; page: Page; body: ReturnType<Page["locator"]>; client: Client;
  root: string; profile: string; fileId: string; remote: SharedDocument;
  server: SharingServerControls;
};
export type SharingServerControls = {
  /** The next approvals are written into the server's document at once, but answered only on `release`. */
  holdApprovalAnswers(): { written: Promise<void>; release(): void };
  /** Drops every socket, as a lost connection does: the app reconnects and syncs. */
  dropConnections(): void;
};

/**
 * Opens a shared material served by a fake sharing server (in this process), with a figure proposed by the
 * local MCP server and waiting to be approved. With `proposal: "chat"`, nothing is proposed yet: the chat's
 * provider is stood in for (`installChatProvider`), for the test to propose from the chat. With
 * `proposal: "none"` there is no AI at all. `content` replaces the body, and must keep a block `p_body`.
 */
export async function withSharedMaterial(name: string, run: (material: SharedMaterial) => Promise<void>, options: { proposal?: "mcp" | "chat" | "none"; content?: SigmaDocument["content"] } = {}): Promise<void> {
  const root = path.resolve(__dirname, "../..");
  const profile = await seedProfile();
  const sharedId = "77777777-7777-4777-8777-777777777777";
  const actorId = "55555555-5555-4555-8555-555555555555";
  const directory = path.join(profile, "collaboration-v1");
  const remote = new SharedDocument();
  const uploaded = new Map<string, { type: string; bytes: Buffer }>();
  const receipts = new Map<string, number>();
  const approvals = new Map<string, { update: string; operationId: string; seq: number }>();
  let sequence = 0;
  let approvalHold: { written(): void; released: Promise<void> } | undefined;
  const server = createServer(async (request, response) => {
    const prefix = `/documents/${sharedId}`;
    const json = (value: unknown, status = 200) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (!request.url?.startsWith(prefix)) return json({ error: "FIXTURE_OFFLINE" }, 503);
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    if (request.url.startsWith(`${prefix}/assets/`)) {
      const id = request.url.split("/").at(-1)!;
      if (request.method === "PUT") { uploaded.set(id, { type: String(request.headers["content-type"]), bytes }); return json({ assetId: id }); }
      const asset = uploaded.get(id);
      if (!asset) return json({ error: "MISSING_ASSET" }, 404);
      return response.writeHead(200, { "Content-Type": asset.type }).end(asset.bytes);
    }
    const body = bytes.length ? JSON.parse(bytes.toString()) as Record<string, unknown> : {};
    if (request.url === `${prefix}/members`) return json([{ user_id: actorId, role: "editor", email: "editor@example.com" }]);
    if (request.url === `${prefix}/sync`)
      return json({ update: toBase64(remote.difference(fromBase64(String(body.vector)))), role: "editor", epoch: 1, protocol: 1 });
    if (request.url === `${prefix}/snapshot`) return json({ state: toBase64(remote.snapshot()), role: "editor", epoch: 1, protocol: 1 });
    if (request.url === `${prefix}/updates`) {
      const acks = (body.operations as { operationId: string; update: string }[]).map((operation) => {
        let seq = receipts.get(operation.operationId);
        if (seq === undefined) {
          remote.applyUpdate(fromBase64(operation.update));
          receipts.set(operation.operationId, seq = ++sequence);
        }
        return { operationId: operation.operationId, seq };
      });
      return json({ acks });
    }
    if (request.url === `${prefix}/approve` && Array.isArray(body.drafts ?? (body.draft ? [body.draft] : null))) {
      const known = approvals.get(String(body.operationId));
      if (known) return json(known);
      // The server replays the approved drafts on its document and writes the result, as `room.ts` does.
      const before = remote.project();
      let next = parseSigmaDocument(before);
      for (const draft of (body.drafts ?? [body.draft]) as AiEditSessionDraft[])
        next = createAiEditSessionDocumentDraft(next, null, draft).nextDocument;
      const candidate = new SharedDocument(remote.snapshot());
      candidate.change(before, JSON.parse(JSON.stringify(next)) as ObjectValue);
      const update = candidate.difference(remote.vector());
      candidate.destroy();
      remote.applyUpdate(update);
      const result = { update: toBase64(update), operationId: String(body.operationId), seq: ++sequence };
      approvals.set(result.operationId, result);
      const hold = approvalHold;
      if (hold) { hold.written(); await hold.released; }
      return json(result);
    }
    response.writeHead(404).end();
  });
  const sockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    if (request.url !== `/documents/${sharedId}/socket`) { socket.destroy(); return; }
    sockets.handleUpgrade(request, socket, head, (client) => sockets.emit("connection", client, request));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("FIXTURE_PORT_REQUIRED");
  const endpoint = `http://127.0.0.1:${address.port}`;
  const env = launchEnv(profile, {
    NODE_ENV: "development", SIGMA_COLLABORATION_URL: endpoint, SIGMA_SUPABASE_URL: endpoint, SIGMA_SUPABASE_ANON_KEY: "sb_publishable_fixture",
  });
  let app: ElectronApplication | undefined;
  const client = new Client({ name, version: "1" });
  const launch = async () => {
    const nativeKeyring = process.platform === "linux"
      ? { executablePath: createRequire(path.join(root, "package.json"))("electron") as string }
      : {};
    app = await electron.launch({ ...nativeKeyring, args: [root], cwd: root, env });
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.desktopAPI?.collaboration));
    return page;
  };
  try {
    const document: SigmaDocument = {
      ...createBlankDocument("共有教材の承認"),
      content: options.content ?? [{ type: "paragraph", id: "p_body", children: [{ type: "text", text: "共有教材の本文" }] }],
      pageLayout: getDefaultPageLayout(),
    };
    let page: Page = await launch();
    const seeded = await page.evaluate(async ({ input, chatPreference }) => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
      if (chatPreference) localStorage.setItem(chatPreference[0], chatPreference[1]);
      const api = window.desktopAPI!.storage;
      const created = await api.createFileFromDocument({ document: input });
      await api.saveWorkspace({ openFileIds: [created.file.fileId], activeFileId: created.file.fileId });
      return { fileId: created.file.fileId, workspaceId: created.file.workspaceId, document: (await api.loadDocument(created.file.fileId))! };
    }, { input: document, chatPreference: options.proposal === "chat" ? CHAT_PROVIDER_PREFERENCE : null });
    const encrypted = await app!.evaluate(({ safeStorage }, tokens) => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("SECURE_STORAGE_REQUIRED");
      return safeStorage.encryptString(JSON.stringify(tokens)).toString("base64");
    }, { access_token: "fixture", refresh_token: "fixture", expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, user: { id: actorId } });
    await app!.close(); app = undefined;
    remote.initialize(JSON.parse(JSON.stringify(seeded.document)) as ObjectValue, { sharedDocumentId: sharedId, epoch: 1 });
    await SharedDocumentJournal.create(path.join(directory, "documents", sharedId), {
      sharedDocumentId: sharedId, epoch: 1, protocol: 1, localFileId: seeded.fileId, docId: seeded.document.docId,
    }, new SharedDocument(remote.snapshot()));
    await writeFile(path.join(directory, "registry.json"), JSON.stringify({ version: 1, files: {
      [seeded.fileId]: { sharedDocumentId: sharedId, actorId, role: "editor", operationId: crypto.randomUUID(), initialized: true },
    } }));
    await writeFile(path.join(directory, "auth.enc"), encrypted, { mode: 0o600 });
    const cache = await CatalogCache.open(directory, actorId);
    const nodeId = "66666666-6666-4666-8666-666666666666";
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

    page = await launch();
    if (options.proposal === "chat") {
      // The chat asks for the provider's status when the page loads: load it again once the stand-in answers.
      await installChatProvider(app!);
      await page.reload();
    }
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await (await app!.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1050));
    const body = page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first();
    await expect(body).toBeVisible();
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    if ((options.proposal ?? "mcp") === "mcp") await proposeFigure(app!, page, client, root, profile, seeded.fileId);
    const controls: SharingServerControls = {
      holdApprovalAnswers: () => {
        let markWritten!: () => void;
        let answer!: () => void;
        const written = new Promise<void>((resolve) => { markWritten = resolve; });
        approvalHold = { written: markWritten, released: new Promise<void>((resolve) => { answer = resolve; }) };
        return { written, release: () => { approvalHold = undefined; answer(); } };
      },
      dropConnections: () => sockets.clients.forEach((socket) => socket.terminate()),
    };
    await run({ app: app!, page, body, client, root, profile, fileId: seeded.fileId, remote, server: controls });
  } finally {
    await client.close().catch(() => {});
    await app?.close().catch(() => {});
    sockets.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    remote.destroy();
    // The app's background agents can still be writing into the profile right after it closes.
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
}
