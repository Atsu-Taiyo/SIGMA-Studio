import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { WebSocketServer } from "ws";
import { createBlankDocument } from "@/lib/blank-document";
import { getDefaultPageLayout, type SigmaDocument } from "@/features/document";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { fromBase64, toBase64 } from "@/features/collaboration/model/protocol";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { SharedDocumentJournal } from "../../electron/collaboration/journal";
import { CatalogCache } from "../../electron/collaboration/catalog-cache";
import { handleSessionPrompts } from "./session-prompts";

/**
 * ほかの参加者が共有教材の版を戻すと、この画面も自分で戻った中身へ移り、そのまま書き続けられる。送れていない
 * 編集があるときだけ編集を止め、止めた理由と、編集をコピーに残してから開く入口を状態表示の場所に言葉で出す
 * (MISS.md R44)。以前は、送れていない編集が無くても止まったままだった。
 *
 * 偽サーバーは本物の Worker と同じく、復元で世代 (epoch) を進め、開いている接続を 4409 で閉じ、
 * 古い世代の同期を EPOCH_CHANGED で断る (MISS.md R5)。
 */
test("when another participant restores a shared material, the editor goes on to it by itself, and keeps what it could not send in a copy first", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const root = path.resolve(__dirname, "../..");
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-shared-restored-"));
  const sharedId = "77777777-7777-4777-8777-777777777777";
  const actorId = "44444444-4444-4444-8444-444444444444";
  const directory = path.join(profile, "collaboration-v1");
  let remote = new SharedDocument();
  let epoch = 1;
  let sequence = 0;
  /** 編集を受け取れない (送った側には未送信のまま残る)。 */
  let refusing = false;
  const server = createServer(async (request, response) => {
    const prefix = `/documents/${sharedId}`;
    const json = (value: unknown, status = 200) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (!request.url?.startsWith(prefix)) {
      json({ error: "FIXTURE_OFFLINE" }, 503);
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    const body = bytes.length ? JSON.parse(bytes.toString()) : {};
    const action = request.url.slice(prefix.length + 1);
    if (action === "sync" && body.vector) {
      if (body.epoch !== epoch) { json({ error: "EPOCH_CHANGED" }, 409); return; }
      json({ update: toBase64(remote.difference(fromBase64(body.vector))), role: "editor", epoch, protocol: 1 });
    } else if (action === "updates" && Array.isArray(body.operations)) {
      if (body.epoch !== undefined && body.epoch !== epoch) { json({ error: "EPOCH_CHANGED" }, 409); return; }
      if (refusing) { json({ error: "FIXTURE_OFFLINE" }, 503); return; }
      json({ acks: body.operations.map((operation: { operationId: string; update: string }) => {
        remote.applyUpdate(fromBase64(operation.update));
        return { operationId: operation.operationId, seq: ++sequence };
      }) });
    } else if (action === "snapshot" && request.method === "GET") {
      json({ state: toBase64(remote.snapshot()), role: "editor", epoch, protocol: 1 });
    } else if (action === "backups" && request.method === "GET") {
      json([]);
    } else if (action === "members" && request.method === "GET") {
      json([{ user_id: actorId, role: "editor", email: "editor@example.test" }]);
    } else response.writeHead(404).end();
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
  const launch = async () => {
    const nativeKeyring = process.platform === "linux"
      ? { executablePath: createRequire(path.join(root, "package.json"))("electron") as string }
      : {};
    app = await electron.launch({ ...nativeKeyring, args: [root], cwd: root, env });
    const page = await app.firstWindow();
    await handleSessionPrompts(page);
    await page.waitForFunction(() => Boolean(window.desktopAPI?.collaboration));
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await (await app.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1050));
    return page;
  };
  try {
    const document: SigmaDocument = {
      ...createBlankDocument("戻される共有教材"),
      content: [{ type: "paragraph", id: "p_body", children: [{ type: "text", text: "戻される前の本文" }] }],
      pageLayout: getDefaultPageLayout(),
    };
    let page: Page = await launch();
    const seeded = await page.evaluate(async (input) => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      await window.desktopAPI!.settings!.setUiLocale!("ja");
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
    }, remote);
    await writeFile(path.join(directory, "registry.json"), JSON.stringify({ version: 1, files: {
      [seeded.fileId]: { sharedDocumentId: sharedId, actorId, role: "editor", operationId: crypto.randomUUID(), initialized: true },
    } }));
    await writeFile(path.join(directory, "auth.enc"), encrypted, { mode: 0o600 });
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

    page = await launch();
    const bodyOf = (window: Page) => window.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first();
    const body = bodyOf(page);
    const saved = page.getByRole("status", { name: "クラウド保存済み" });
    const movedNotice = page.getByRole("button", { name: "共有教材が新しい版に変わりました" });
    const title = page.getByRole("textbox", { name: "教材タイトル" });
    /** ほかの参加者が版を戻す: サーバーの世代が進み、開いている接続は 4409 で閉じられる。 */
    const restore = (text: string) => {
      epoch++;
      const restored = new SharedDocument();
      restored.initialize(JSON.parse(JSON.stringify({
        ...seeded.document, content: [{ type: "paragraph", id: "p_body", children: [{ type: "text", text }] }],
      })) as ObjectValue, { sharedDocumentId: sharedId, epoch });
      remote.destroy();
      remote = restored;
      for (const client of sockets.clients) client.close(4409, "EPOCH_CHANGED");
    };
    const connected = () => expect.poll(() => [...sockets.clients].some((client) => client.readyState === 1), { timeout: 30_000 }).toBe(true);
    await expect(body).toHaveText(/戻される前の本文/);
    await expect(saved).toBeVisible({ timeout: 30_000 });
    await connected();
    await body.click();
    await page.keyboard.press("End");
    await page.keyboard.type("を直した");
    await expect.poll(() => JSON.stringify(remote.project())).toContain("戻される前の本文を直した");
    await expect(saved).toBeVisible({ timeout: 30_000 });

    // 1. 送れていない編集が無ければ、何も押さなくても戻った中身が開く。カーソルは本文に残り、続けて打った字が
    //    共有サーバーへ届く。知らせは出ない。
    restore("ほかの参加者が戻した本文");
    await expect(body).toHaveText(/ほかの参加者が戻した本文/, { timeout: 30_000 });
    await expect(title).toBeEnabled();
    await page.keyboard.type("（追記）");
    await expect(body).toContainText("（追記）");
    await expect(saved).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => JSON.stringify(remote.project())).toContain("（追記）");
    await expect(movedNotice).toHaveCount(0);

    // 2. 送れない間に書いた編集があると、移らずに止まる。止まった理由が状態表示の場所に言葉で出て、押せる。
    await connected();
    refusing = true;
    await page.keyboard.type("（未送信）");
    await expect(page.getByRole("status", { name: "オフライン" })).toBeVisible({ timeout: 30_000 });
    restore("もう一度戻した本文");
    await expect(movedNotice).toBeVisible({ timeout: 60_000 });
    await expect(movedNotice).toHaveText("共有教材が新しい版に変わりました");
    await expect(title).toBeDisabled();
    await expect(body).toContainText("（未送信）");
    await page.screenshot({ path: testInfo.outputPath("restored-by-other-notice.png") });

    // 3. 押すと共有の詳細が開く。いちばん上に、この端末の版をコピーに残してから新しい版を開くボタンがある。
    await movedNotice.click();
    const details = page.getByRole("dialog", { name: "共有の詳細" });
    await expect(details).toContainText("この端末から送れていない編集は、新しい版には入りません。");
    await expect(details).toHaveCSS("opacity", "1");
    await page.screenshot({ path: testInfo.outputPath("restored-by-other-details.png") });
    refusing = false;
    await details.getByRole("button", { name: "この端末の版をコピーに残して、新しい版を開く" }).click();
    await expect(body).toHaveText(/もう一度戻した本文/, { timeout: 30_000 });
    await expect(details).toContainText("この端末の版を「戻される共有教材 のコピー」に残し、新しい版を開きました");
    await details.getByRole("button", { name: "閉じる" }).click();
    await expect(saved).toBeVisible({ timeout: 30_000 });
    await expect(movedNotice).toHaveCount(0);
    await expect(title).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath("restored-by-other-reopened.png") });

    // 4. コピーには未送信の編集がすべて入っていて、共有教材には送られていない。開き直しても同じ。
    const copyText = await page.evaluate(async (shared) => {
      const api = window.desktopAPI!.storage;
      const copy = (await api.listFiles()).find((file) => file.fileId !== shared && file.title.includes("のコピー"));
      return copy ? JSON.stringify((await api.loadDocument(copy.fileId))!.content) : "";
    }, seeded.fileId);
    expect(copyText).toContain("（追記）");
    expect(copyText).toContain("（未送信）");
    expect(JSON.stringify(remote.project())).not.toContain("（未送信）");
    await app!.close(); app = undefined;
    page = await launch();
    await expect(bodyOf(page)).toHaveText(/もう一度戻した本文/, { timeout: 30_000 });
    await expect(page.getByRole("button", { name: "共有教材が新しい版に変わりました" })).toHaveCount(0);
  } finally {
    await app?.close().catch(() => {});
    sockets.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    remote.destroy();
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
});
