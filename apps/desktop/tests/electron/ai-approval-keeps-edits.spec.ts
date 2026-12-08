import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { WebSocketServer } from "ws";
import { createBlankDocument } from "@/lib/blank-document";
import { getDefaultPageLayout, type OverlayShape, type SigmaDocument } from "@/features/document";
// Before the SigmaDoc schema: it reaches MathLive, which this Node process must load as the SSR build.
import "./node-mathlive";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { createAiEditSessionDocumentDraft, type AiEditSessionDraft } from "@/lib/ai/sigma-doc-edit-schema";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { fromBase64, toBase64 } from "@/features/collaboration/model/protocol";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { SharedDocumentJournal } from "../../electron/collaboration/journal";
import { CatalogCache } from "../../electron/collaboration/catalog-cache";
import { grabShapeFromBody } from "../e2e/body-overlay-entry";
import { openMaterial } from "./open-material";

/**
 * Edits made right before and right after approving an AI proposal stay.
 *
 * The editor refuses input while an approval writes the document. It kept refusing it until the
 * renderer had also re-read the library and the proposal list, after the approved document was
 * already on the page: keystrokes in that window vanished from the page and never reached the
 * document (local and shared materials). On the owner's Mac, the last step of shared-refused-edits
 * (type about 0.1 s after the approval) failed 3 runs in 4 this way. The window lasts as long as those
 * re-reads; here the library listing answers late, as in a large library, so the window is long
 * enough to type into on every run.
 *
 * A shape moved right before approving reaches the document 250 ms later. The approval committed it
 * only after taking the lock, which refused it, and the move was lost.
 *
 * In a shared material the server's approved change reaches the page before main answers the approval
 * (main still records the proposals). The lock was held until that answer, so text typed with the
 * figure already on the page was lost as well. The lock is let go when the app's own approval update
 * arrives. A connection lost while the server's answer is on its way brings the figure by the
 * reconnect's ordinary sync instead, which does not say it is the approval: the lock stays until the
 * answer, and the editor says that the input it refuses meanwhile was not kept.
 */

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120"><rect x="10" y="10" width="180" height="100" fill="none" stroke="#111111"/><text x="100" y="66" text-anchor="middle">図1</text></svg>';
const TYPED = "（承認の直後の追記）";
/** What the editor says when it refuses input while an approval holds it. */
const INPUT_REFUSED = "AIの編集を反映中のため、入力は取り込まれませんでした。終わってからもう一度入力してください。";
/** The figure placed in the document, not the proposal's preview of it. */
const PLACED_FIGURE = ".overlay-shape-image:not(.ai-diff-ghost-shape) img.overlay-image-shape";
/** How late the library listing answers once an approval has returned. */
const SLOW_LISTING_MS = 1500;
type ListingState = { approvedAt: number; listedAfterApproval: number };

/**
 * The approval's IPC is watched, and the renderer's library listing answers late once it has returned.
 * The renderer adopts the approved document and then re-reads the library: a listing after the
 * approval means the approved document is in the editor.
 */
async function slowLibraryListingAfterApproval(app: ElectronApplication): Promise<() => Promise<ListingState>> {
  await app.evaluate(({ ipcMain }, delay) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers;
    const state: ListingState = { approvedAt: 0, listedAfterApproval: 0 };
    (globalThis as typeof globalThis & { __approvalTyping?: ListingState }).__approvalTyping = state;
    const wrap = (channel: string, around: (original: (...args: unknown[]) => Promise<unknown>, args: unknown[]) => Promise<unknown>) => {
      const original = handlers.get(channel);
      if (!original) throw new Error(`MISSING_HANDLER ${channel}`);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (...args) => around(original, args));
    };
    wrap("storage:approve-mcp-edit-proposals", async (original, args) => {
      const result = await original(...args);
      state.approvedAt = Date.now();
      return result;
    });
    wrap("storage:list-files", async (original, args) => {
      if (state.approvedAt) {
        state.listedAfterApproval ||= Date.now();
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      return original(...args);
    });
  }, SLOW_LISTING_MS);
  return () => app.evaluate(() => ({ ...(globalThis as typeof globalThis & { __approvalTyping: ListingState }).__approvalTyping }));
}

/** Approves the figure, then types at the end of the paragraph as soon as the approved document is in the editor. */
async function approveAndTypeRightAway(page: Page, listing: () => Promise<ListingState>, body: ReturnType<Page["locator"]>) {
  const apply = page.getByRole("button", { name: "適用", exact: true }).first();
  await expect(apply).toBeVisible({ timeout: 30_000 });
  await apply.click();
  await expect.poll(async () => (await listing()).listedAfterApproval, { intervals: [20], timeout: 30_000 }).toBeGreaterThan(0);
  await body.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(TYPED);
  const { listedAfterApproval } = await listing();
  // Still inside the window this test is about: the renderer is still re-reading the library.
  expect(Date.now() - listedAfterApproval).toBeLessThan(SLOW_LISTING_MS);
  await expect(body).toContainText(TYPED);
  // The approval finishes, and the text stays on the page.
  await expect(page.locator("[data-ai-proposal-card]")).toHaveCount(0, { timeout: 30_000 });
  await expect(body).toContainText(TYPED);
  await expect(page.locator("img.overlay-image-shape").first()).toBeVisible();
}

type HeldApproval = { finishedAt: number; answeredAt: number };

/**
 * Main runs the approval to the end (the server's change, the proposals' records), but its answer to the
 * renderer waits until `release`. A shared material shows the approved change before the answer.
 */
async function holdApprovalAnswer(app: ElectronApplication): Promise<{ state: () => Promise<HeldApproval>; release: () => Promise<void> }> {
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers;
    const channel = "storage:approve-mcp-edit-proposals";
    const original = handlers.get(channel);
    if (!original) throw new Error(`MISSING_HANDLER ${channel}`);
    const state: HeldApproval = { finishedAt: 0, answeredAt: 0 };
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    (globalThis as typeof globalThis & { __heldApproval?: { state: HeldApproval; release: () => void } }).__heldApproval = { state, release };
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (...args) => {
      const result = await original(...args);
      state.finishedAt = Date.now();
      await released;
      state.answeredAt = Date.now();
      return result;
    });
  });
  type Held = typeof globalThis & { __heldApproval: { state: HeldApproval; release: () => void } };
  return {
    state: () => app.evaluate(() => ({ ...(globalThis as Held).__heldApproval.state })),
    release: () => app.evaluate(() => { (globalThis as Held).__heldApproval.release(); }),
  };
}

function launchEnv(profile: string, extra: Record<string, string> = {}): Record<string, string> {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
  return { ...env, SIGMA_STUDIO_USER_DATA_DIR: profile, ...extra };
}

async function seedProfile(): Promise<string> {
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-ai-approval-keeps-edits-"));
  // Seed before launch: first-run OS locale persistence can race a later IPC setter.
  await mkdir(path.join(profile, "data"), { recursive: true });
  await writeFile(path.join(profile, "data/settings.json"), JSON.stringify({ uiLocale: "ja" }));
  return profile;
}

async function proposeFigure(app: ElectronApplication, page: Page, client: Client, root: string, profile: string, fileId: string) {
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

const hasImage = (document: SigmaDocument | null | undefined) =>
  (document?.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).some((shape) => shape.type === "image");

test("text typed right after approving an AI proposal stays in a local material", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const root = path.resolve(__dirname, "../..");
  const profile = await seedProfile();
  const app = await electron.launch({ args: [root], cwd: root, env: launchEnv(profile) });
  const client = new Client({ name: "ai-approval-keeps-edits-local", version: "1" });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.desktopAPI));
    await page.evaluate(() => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
    });
    const document: SigmaDocument = {
      ...createBlankDocument("承認の直後の入力"),
      content: [{ type: "paragraph", id: "p_body", children: [{ type: "text", text: "教材の本文" }] }],
      pageLayout: getDefaultPageLayout(),
    };
    const fileId = (await page.evaluate((input) => window.desktopAPI!.storage.createFileFromDocument({ document: input }), document)).file.fileId;
    await openMaterial(page, fileId);
    await (await app.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1050));
    const body = page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first();
    await expect(body).toBeVisible();
    await proposeFigure(app, page, client, root, profile, fileId);
    const listing = await slowLibraryListingAfterApproval(app);

    await approveAndTypeRightAway(page, listing, body);
    await expect(body).toHaveText(`教材の本文${TYPED}`);
    // Saved with the approved figure, and still there after a reload.
    const saved = () => page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), fileId);
    await expect.poll(async () => JSON.stringify(await saved()), { timeout: 30_000 }).toContain(TYPED);
    expect(hasImage(await saved())).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("ai-approval-typing-local.png") });
    await page.reload();
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first()).toHaveText(`教材の本文${TYPED}`);
  } finally {
    await client.close().catch(() => {});
    await app.close().catch(() => {});
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
});

test("a shape moved right before approving an AI proposal keeps its move", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const root = path.resolve(__dirname, "../..");
  const profile = await seedProfile();
  const app = await electron.launch({ args: [root], cwd: root, env: launchEnv(profile) });
  const client = new Client({ name: "ai-approval-keeps-edits-shape", version: "1" });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.desktopAPI));
    await page.evaluate(() => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
    });
    const box = {
      id: "box", type: "geo", x: 300, y: 500, anchor: { type: "page" },
      props: { w: 90, h: 55, geo: "rectangle", fill: "solid", color: "black", labelColor: "black", dash: "solid", size: "m" },
    } as OverlayShape;
    const document: SigmaDocument = {
      ...createBlankDocument("承認の直前の図形"),
      content: [{ type: "paragraph", id: "p_body", children: [{ type: "text", text: "教材の本文" }] }],
      pageLayout: { ...getDefaultPageLayout(), overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [box] } } },
    };
    const fileId = (await page.evaluate((input) => window.desktopAPI!.storage.createFileFromDocument({ document: input }), document)).file.fileId;
    await openMaterial(page, fileId);
    await (await app.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1050));
    const shape = page.locator('.page-stack .overlay-shape[data-overlay-shape-id="box"]');
    await expect(shape).toBeVisible();
    await proposeFigure(app, page, client, root, profile, fileId);
    const apply = page.getByRole("button", { name: "適用", exact: true }).first();
    await expect(apply).toBeVisible({ timeout: 30_000 });
    const saved = async () => (await page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), fileId))!;
    const savedBox = async () => (await saved()).pageLayout!.overlay!.overlaySnapshot!.shapes.find((item) => item.id === "box")!;

    // Drag the shape 60 px to the right, then press 適用 at once (within the 250 ms the move waits).
    await grabShapeFromBody(page, shape);
    await expect(shape).toHaveClass(/selected/);
    const from = (await shape.boundingBox())!;
    const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 30, start.y, { steps: 3 });
    await page.mouse.move(start.x + 60, start.y, { steps: 3 });
    await page.mouse.up();
    const button = (await apply.boundingBox())!;
    await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);

    await expect(page.locator("[data-ai-proposal-card]")).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(async () => hasImage(await saved()), { timeout: 30_000 }).toBe(true);
    await expect.poll(async () => (await savedBox()).x, { timeout: 30_000 }).toBeGreaterThan(box.x + 30);
    await expect.poll(async () => (await shape.boundingBox())!.x).toBeGreaterThan(from.x + 30);
    await page.screenshot({ path: testInfo.outputPath("ai-approval-shape-moved.png") });
  } finally {
    await client.close().catch(() => {});
    await app.close().catch(() => {});
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
});

type SharedMaterial = {
  app: ElectronApplication; page: Page; body: ReturnType<Page["locator"]>; client: Client;
  root: string; profile: string; fileId: string; remote: SharedDocument;
  server: SharingServerControls;
};
type SharingServerControls = {
  /** The next approvals are written into the server's document at once, but answered only on `release`. */
  holdApprovalAnswers(): { written: Promise<void>; release(): void };
  /** Drops every socket, as a lost connection does: the app reconnects and syncs. */
  dropConnections(): void;
};

/**
 * Opens a shared material served by a fake sharing server (in this process), with a figure proposed by the
 * local MCP server and waiting to be approved.
 */
async function withSharedMaterial(name: string, run: (material: SharedMaterial) => Promise<void>): Promise<void> {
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
      content: [{ type: "paragraph", id: "p_body", children: [{ type: "text", text: "共有教材の本文" }] }],
      pageLayout: getDefaultPageLayout(),
    };
    let page: Page = await launch();
    const seeded = await page.evaluate(async (input) => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
      const api = window.desktopAPI!.storage;
      const created = await api.createFileFromDocument({ document: input });
      await api.saveWorkspace({ openFileIds: [created.file.fileId], activeFileId: created.file.fileId });
      return { fileId: created.file.fileId, workspaceId: created.file.workspaceId, document: (await api.loadDocument(created.file.fileId))! };
    }, document);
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
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await (await app!.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1050));
    const body = page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first();
    await expect(body).toBeVisible();
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    await proposeFigure(app!, page, client, root, profile, seeded.fileId);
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

test("text typed right after approving an AI proposal reaches the sharing server", async ({}, testInfo) => {
  test.setTimeout(180_000);
  await withSharedMaterial("ai-approval-keeps-edits-shared", async ({ app, page, body, remote }) => {
    const listing = await slowLibraryListingAfterApproval(app);
    await approveAndTypeRightAway(page, listing, body);
    await expect(body).toHaveText(`共有教材の本文${TYPED}`);
    // The sharing server has both the approved figure and the text typed after it.
    await expect.poll(() => JSON.stringify(remote.project()), { timeout: 30_000 }).toContain(TYPED);
    expect(hasImage(remote.project() as unknown as SigmaDocument)).toBe(true);
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: testInfo.outputPath("ai-approval-typing-shared.png") });
  });
});

test("text typed while a shared approval has not answered yet stays and reaches the sharing server", async ({}, testInfo) => {
  test.setTimeout(180_000);
  await withSharedMaterial("ai-approval-keeps-edits-held", async ({ app, page, body, remote }) => {
    const held = await holdApprovalAnswer(app);
    await page.getByRole("button", { name: "適用", exact: true }).first().click();
    // The server's approved change reaches the page first. Main has finished the approval but its answer is held.
    await expect(page.locator(PLACED_FIGURE).first()).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await held.state()).finishedAt, { timeout: 30_000 }).toBeGreaterThan(0);

    await body.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(TYPED);
    await expect(body).toContainText(TYPED);
    // The text is a shared edit like any other: it reaches the server while the approval still has not answered.
    await expect.poll(() => JSON.stringify(remote.project()), { timeout: 30_000 }).toContain(TYPED);
    expect((await held.state()).answeredAt).toBe(0);
    await page.screenshot({ path: testInfo.outputPath("ai-approval-held-typed.png") });

    // The answer comes back: adopting it and re-reading the lists keep the text.
    await held.release();
    await expect(page.locator("[data-ai-proposal-card]")).toHaveCount(0, { timeout: 30_000 });
    await expect(body).toHaveText(`共有教材の本文${TYPED}`);
    await expect(page.locator(PLACED_FIGURE).first()).toBeVisible();
    const project = remote.project() as unknown as SigmaDocument;
    expect(JSON.stringify(project)).toContain(TYPED);
    expect(hasImage(project)).toBe(true);
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: testInfo.outputPath("ai-approval-held-answered.png") });
  });
});

test("input refused after a reconnect's sync brought the approved figure, before the approval answered, is announced and can be typed again", async ({}, testInfo) => {
  test.setTimeout(180_000);
  await withSharedMaterial("ai-approval-keeps-edits-reconnect", async ({ page, body, remote, server }) => {
    const hold = server.holdApprovalAnswers();
    await page.getByRole("button", { name: "適用", exact: true }).first().click();
    // The server has written the approval; its answer is held, and this fixture sends nothing over the socket.
    await hold.written;
    expect(hasImage(remote.project() as unknown as SigmaDocument)).toBe(true);
    const placed = page.locator(PLACED_FIGURE);
    await expect(placed).toHaveCount(0);
    // The connection drops. The app reconnects and syncs: the figure comes as an ordinary remote change.
    server.dropConnections();
    await expect(placed.first()).toBeVisible({ timeout: 30_000 });

    // Nothing in that change says it is the approval, so the editor stays held until the answer (MISS.md
    // R35): the keystrokes are refused, and the editor says they were not kept.
    await body.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(TYPED);
    await expect(page.locator(".text-flow-edit-guard-notice")).toHaveText(INPUT_REFUSED);
    await expect(body).toHaveText("共有教材の本文");
    await page.screenshot({ path: testInfo.outputPath("ai-approval-reconnect-refused.png") });

    hold.release();
    await expect(page.locator("[data-ai-proposal-card]")).toHaveCount(0, { timeout: 30_000 });
    // Typed again once the approval has answered, the text stays and reaches the server.
    await body.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(TYPED);
    await expect(body).toHaveText(`共有教材の本文${TYPED}`);
    await expect(placed.first()).toBeVisible();
    await expect.poll(() => JSON.stringify(remote.project()), { timeout: 30_000 }).toContain(TYPED);
    expect(hasImage(remote.project() as unknown as SigmaDocument)).toBe(true);
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: testInfo.outputPath("ai-approval-reconnect-retyped.png") });
  });
});
