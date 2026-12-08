import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { WebSocketServer } from "ws";
import { createBlankDocument } from "@/lib/blank-document";
import { getDefaultPageLayout, type OverlayAsset, type OverlayShape, type SigmaDocument } from "@/features/document";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { fromBase64, toBase64 } from "@/features/collaboration/model/protocol";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { SharedDocumentJournal } from "../../electron/collaboration/journal";
import { CatalogCache } from "../../electron/collaboration/catalog-cache";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120"><rect x="10" y="10" width="180" height="100" fill="none" stroke="#111111"/><text x="100" y="66" text-anchor="middle">図1</text></svg>';
type FigureDraft = {
  operations: { operation?: string; overlayShape: OverlayShape; assets?: Record<string, OverlayAsset> }[];
  mutationOperations?: unknown[];
};
/** What this device typed, which the server's rules refuse (as a server older than the app refuses a new form). */
const DEVICE_ONLY = "（端末だけの追記）";
const REASON = "custom@content.#.children";
const TITLE = "共有教材の同期";
const COPY_TITLE = `${TITLE} のコピー`;
const SYNC_REFUSED = "この端末の前の編集が共有サーバーに断られて届いていないため、承認できませんでした。共有の詳細から直せます。";

/**
 * MISS.md R21: when the sync server's rules differ from the app's, it refuses the document's unsent edits
 * (400 INVALID_REQUEST) and every later edit waits behind them. The app resent them every minute, forever,
 * and the document could not sync or approve AI proposals again. Now it tries them once as one update,
 * stops resending, and the sharing details say why and offer the way out: keep this device's version as a
 * copy and follow the server's version. The previous record stays on disk.
 */
test("edits the server's rules refuse stop being resent, and can be kept as a copy while the document follows the server", async ({}, testInfo) => {
  test.setTimeout(300_000);
  const root = path.resolve(__dirname, "../..");
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-shared-refused-edits-"));
  // Seed before launch: first-run OS locale persistence can race a later IPC setter.
  await mkdir(path.join(profile, "data"), { recursive: true });
  await writeFile(path.join(profile, "data/settings.json"), JSON.stringify({ uiLocale: "ja" }));
  const sharedId = "77777777-7777-4777-8777-777777777777";
  const actorId = "55555555-5555-4555-8555-555555555555";
  const directory = path.join(profile, "collaboration-v1");
  const ledgerEvents = async () => (await readFile(path.join(profile, "data", "logs", "ledger.log"), "utf8").catch(() => ""))
    .split("\n").filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
  const remote = new SharedDocument();
  const uploaded = new Map<string, { type: string; bytes: Buffer }>();
  const receipts = new Map<string, { hash: string; seq: number }>();
  let updateRequests = 0;
  let refusals = 0;
  let sequence = 0;
  let failNextSnapshot = false;
  const approvals = new Map<string, { update: string; operationId: string; seq: number }>();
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
    if (request.url === `${prefix}/snapshot`) {
      // The first try of "keep a copy" is interrupted here, after the copy is made.
      if (failNextSnapshot) { failNextSnapshot = false; return json({ error: "FIXTURE_UNAVAILABLE" }, 503); }
      return json({ state: toBase64(remote.snapshot()), role: "editor", epoch: 1, protocol: 1 });
    }
    if (request.url === `${prefix}/updates`) {
      updateRequests++;
      const acks: { operationId: string; seq: number }[] = [];
      for (const operation of body.operations as { operationId: string; update: string }[]) {
        const update = fromBase64(operation.update);
        const hash = createHash("sha256").update(update).digest("hex");
        const receipt = receipts.get(operation.operationId);
        if (receipt) { acks.push({ operationId: operation.operationId, seq: receipt.seq }); continue; }
        try {
          remote.prepareUpdate(update, (document) => { if (JSON.stringify(document).includes(DEVICE_ONLY)) throw new Error("RULE"); }).destroy();
        } catch {
          // The deployed server names the refused operation; those before it in the batch are applied.
          refusals++;
          return json({ error: "INVALID_REQUEST", reason: REASON, operationId: operation.operationId }, 400);
        }
        remote.applyUpdate(update);
        receipts.set(operation.operationId, { hash, seq: ++sequence });
        acks.push({ operationId: operation.operationId, seq: sequence });
      }
      return json({ acks });
    }
    if (request.url === `${prefix}/approve` && Array.isArray(body.drafts ?? (body.draft ? [body.draft] : null))) {
      const known = approvals.get(String(body.operationId));
      if (known) return json(known);
      // The server replays the approved drafts; this fixture knows only the figure insertion it is sent.
      const before = remote.project();
      const next = structuredClone(before) as unknown as SigmaDocument;
      const overlay = next.pageLayout!.overlay ??= {};
      const snapshot = overlay.overlaySnapshot ??= { version: 1, shapes: [], assets: {} };
      for (const draft of (body.drafts ?? [body.draft]) as FigureDraft[]) {
        if (draft.mutationOperations?.length) throw new Error("FIXTURE_UNEXPECTED_MUTATION");
        for (const operation of draft.operations) {
          if (operation.operation !== "insertOverlayShape") throw new Error(`FIXTURE_UNEXPECTED_${operation.operation}`);
          snapshot.shapes.push({ ...operation.overlayShape, anchor: operation.overlayShape.anchor ?? { type: "page" } });
          Object.assign(snapshot.assets, operation.assets ?? {});
        }
      }
      const candidate = new SharedDocument(remote.snapshot());
      candidate.change(before, JSON.parse(JSON.stringify(next)) as ObjectValue);
      const update = candidate.difference(remote.vector());
      candidate.destroy();
      remote.applyUpdate(update);
      const result = { update: toBase64(update), operationId: String(body.operationId), seq: ++sequence };
      approvals.set(result.operationId, result);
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
  const env: Record<string, string> = {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    NODE_ENV: "development", SIGMA_STUDIO_USER_DATA_DIR: profile,
    SIGMA_COLLABORATION_URL: endpoint, SIGMA_SUPABASE_URL: endpoint, SIGMA_SUPABASE_ANON_KEY: "sb_publishable_fixture",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
  let app: ElectronApplication | undefined;
  const client = new Client({ name: "shared-refused-edits", version: "1" });
  const launch = async () => {
    const nativeKeyring = process.platform === "linux"
      ? { executablePath: createRequire(path.join(root, "package.json"))("electron") as string }
      : {};
    app = await electron.launch({ ...nativeKeyring, args: [root], cwd: root, env });
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.desktopAPI?.collaboration));
    return page;
  };
  const open = async () => {
    const page = await launch();
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await (await app!.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1050));
    return page;
  };
  try {
    const document: SigmaDocument = {
      ...createBlankDocument(TITLE),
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
    }, { access_token: "fixture", refresh_token: "fixture", expires_at: Math.floor(Date.now() / 1000) + 3600,
      expires_in: 3600, user: { id: actorId } });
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

    page = await open();
    const body = page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first();
    await expect(body).toBeVisible();
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });

    // 1. This device types what the server's rules refuse, then more. Every unsent edit waits behind it.
    await body.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(DEVICE_ONLY);
    await page.keyboard.insertText("（その後の追記）");
    await expect.poll(() => refusals, { timeout: 30_000 }).toBeGreaterThan(0);
    await expect(page.getByRole("status", { name: "端末保存済み・サーバーが受け付けません" })).toBeVisible({ timeout: 30_000 });
    // Each new edit is tried once more (it may undo what is refused): wait until the stop covers all of them.
    const unsent = () => page.evaluate((id) => window.desktopAPI!.collaboration!.info()
      .then((info) => info.sessions.find((item) => item.binding.localFileId === id)?.detail?.pendingOperations), seeded.fileId);
    await expect.poll(async () => {
      const held = (await ledgerEvents()).filter((entry) => entry.event === "shared-document-edits-held").at(-1);
      return held !== undefined && held.pending === await unsent();
    }, { timeout: 60_000 }).toBe(true);
    // Retries pull remote changes but no longer send the refused edits.
    const requests = updateRequests;
    await page.waitForTimeout(15_000);
    expect(updateRequests).toBe(requests);
    expect(JSON.stringify(remote.project())).not.toContain(DEVICE_ONLY);

    // 2. An AI proposal cannot be approved behind them: the card says why and where to fix it.
    await client.connect(new StdioClientTransport({
      command: await app!.evaluate(() => process.execPath),
      args: [path.join(root, "dist-electron/sigma-doc-mcp-server.cjs")],
      env: { PATH: process.env.PATH ?? "", HOME: homedir(), ELECTRON_RUN_AS_NODE: "1", SIGMA_STUDIO_USER_DATA_DIR: profile },
      stderr: "pipe",
    }));
    const expectedRevision = (await page.evaluate(() => window.desktopAPI!.storage.listFiles())).find((file) => file.fileId === seeded.fileId)!.revision;
    const inserted = await client.callTool({
      name: "insert_svg_image",
      arguments: { fileId: seeded.fileId, expectedRevision, targetId: "p_body", svg: SVG, name: "図1", w: 240 },
    });
    expect(inserted.isError, JSON.stringify(inserted)).not.toBe(true);
    const pending = () => page.evaluate((id) => window.desktopAPI!.storage.listMcpEditProposals({ status: "pending" })
      .then((items) => items.filter((item) => item.fileId === id)), seeded.fileId);
    await expect.poll(async () => (await pending()).length).toBe(1);
    const apply = page.getByRole("button", { name: "適用", exact: true }).first();
    await expect(apply).toBeVisible({ timeout: 30_000 });
    await apply.click();
    const cardError = page.locator("[data-ai-proposal-bar-details] [role=alert]").first();
    await expect(cardError).toContainText(`${SYNC_REFUSED}編集内容は端末に保存されています。サーバーの返答: INVALID_REQUEST（${REASON}）`, { timeout: 30_000 });
    expect(updateRequests).toBe(requests);
    await expect(apply).toBeEnabled({ timeout: 30_000 });
    await page.screenshot({ path: testInfo.outputPath("refused-edits-approval.png") });

    // 3. The status opens the sharing details: the server's reply, which edit it refused, and the way out.
    await page.getByRole("button", { name: "同期を止めている理由を確認" }).click();
    const sharing = page.getByRole("dialog", { name: "共有の詳細", exact: true });
    const refusal = sharing.locator("[data-sync-refusal]");
    await expect(refusal).toBeVisible();
    await expect(refusal).toContainText("共有サーバーがこの端末の未同期の編集を受け付けないため、送り直しを止めています。");
    await expect(refusal).toContainText(`サーバーの返答: INVALID_REQUEST（${REASON}）`);
    await expect(refusal).toContainText(/断られた編集: 未同期の編集 \d+件のうち 1件目/);
    // The reply has no spaces to wrap at; it still wraps inside the dialog.
    expect(await refusal.evaluate((element) => {
      const dialog = element.closest("[role=dialog]")!.getBoundingClientRect();
      return [...element.querySelectorAll("*")].every((child) => child.getBoundingClientRect().right <= dialog.right + 0.5);
    })).toBe(true);
    await page.waitForTimeout(500);
    await page.screenshot({ path: testInfo.outputPath("refused-edits-details.png") });

    // 4. Keeping the copy is interrupted after the copy is made: nothing switches, and trying again makes no
    //    second copy.
    const copies = () => page.evaluate((title) => window.desktopAPI!.storage.listFiles()
      .then((files) => files.filter((file) => file.title === title)), COPY_TITLE);
    failNextSnapshot = true;
    const keep = refusal.getByRole("button", { name: "この端末の版をコピーに残して、サーバーの版に戻す" });
    await keep.click();
    await expect(sharing.getByText("操作を完了できませんでした。接続と権限を確認して、もう一度お試しください。")).toBeVisible({ timeout: 30_000 });
    expect(await copies()).toHaveLength(1);
    await expect(refusal).toBeVisible();
    await keep.click();
    await expect(sharing.locator("[data-kept-copy]")).toHaveText(`この端末の版を「${COPY_TITLE}」に残し、サーバーの版に戻しました。`, { timeout: 30_000 });
    await expect(sharing.locator("[data-sync-refusal]")).toHaveCount(0, { timeout: 30_000 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: testInfo.outputPath("refused-edits-kept.png") });
    await sharing.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });

    // The copy has every unsent edit; the shared document is the server's version.
    const copied = await copies();
    expect(copied).toHaveLength(1);
    const copy = JSON.stringify(await page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), copied[0].fileId));
    expect(copy).toContain(DEVICE_ONLY);
    expect(copy).toContain("（その後の追記）");
    // The open editor shows the server's version without reopening the document.
    // It is exactly what the editor opened with, which the editor must not take for "already shown".
    await expect(body).toHaveText("共有教材の本文", { timeout: 30_000 });
    const followed = (await ledgerEvents()).filter((entry) => entry.event === "shared-document-followed-server");
    expect(followed).toEqual([expect.objectContaining({ fileId: seeded.fileId, copyFileId: copied[0].fileId, retiredJournal: sharedId })]);
    // The previous record stays on disk, with its unsent edits.
    const old = await SharedDocumentJournal.open(path.join(directory, "documents", sharedId));
    expect(old.outbox().length).toBeGreaterThan(0);
    expect(JSON.stringify(old.document.project())).toContain(DEVICE_ONLY);
    old.document.destroy();

    // 5. The same proposal is approved now, and new edits sync.
    await expect(apply).toBeEnabled();
    await apply.click();
    await expect.poll(async () => (await pending()).length, { timeout: 30_000 }).toBe(0);
    await expect.poll(() => ((remote.project() as unknown as SigmaDocument).pageLayout?.overlay?.overlaySnapshot?.shapes ?? [])
      .filter((shape) => shape.type === "image").length).toBe(1);
    const synced = page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first();
    await synced.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText("（戻した後の追記）");
    await expect.poll(() => JSON.stringify(remote.project()), { timeout: 30_000 }).toContain("（戻した後の追記）");
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(".document-tab-save-dot").first()).toHaveClass(/\bsaved\b/, { timeout: 30_000 });
    await page.screenshot({ path: testInfo.outputPath("refused-edits-followed.png") });

    // 6. After a restart the document opens on the server's version with the new edit; nothing old is resent,
    //    and the previous record and the copy are still there.
    const sentBeforeRestart = updateRequests;
    await client.close();
    await app!.close(); app = undefined;
    page = await open();
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first()).toContainText("（戻した後の追記）", { timeout: 60_000 });
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first()).not.toContainText(DEVICE_ONLY);
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    await page.evaluate((id) => window.desktopAPI!.collaboration!.flush(id, true), seeded.fileId);
    expect(updateRequests).toBe(sentBeforeRestart);
    await access(path.join(directory, "documents", sharedId, "snapshot.json"));
    await access(path.join(directory, "documents", sharedId, "retired.json"));
    expect(await copies()).toHaveLength(1);
  } finally {
    await client.close().catch(() => {});
    await app?.close().catch(() => {});
    sockets.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    remote.destroy();
    // The app's background agents can still be writing into the profile right after it closes.
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
});
