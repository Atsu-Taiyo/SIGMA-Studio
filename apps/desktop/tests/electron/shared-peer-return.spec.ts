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
import { richText } from "@/features/collaboration/model/rich-text";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { SharedDocumentJournal } from "../../electron/collaboration/journal";
import { CatalogCache } from "../../electron/collaboration/catalog-cache";
import { handleSessionPrompts } from "./session-prompts";

/**
 * 編集面は、作られたときの中身をもう一度入れ直さない (もう入っているから)。その近道は中身が一度でも
 * 変わったら終わる。続いていると、共同編集者が打った字を消すなどして、開いたときと同じ中身へ戻る変更が
 * 画面に届かない。古い画面のまま次の 1 文字を打つと、消えたはずの字ごと全員の教材へ書き戻していた
 * (版を戻して、開いたときの版へもう一度戻したときに見つかった)。
 *
 * 偽サーバーは本物と同じく、ほかの参加者の変更を開いている接続へ流す (MISS.md R5)。
 */
test("a peer edit that brings the text back to what this window opened with reaches the screen, and typing keeps it", async () => {
  test.setTimeout(240_000);
  const root = path.resolve(__dirname, "../..");
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-shared-peer-return-"));
  const sharedId = "77777777-7777-4777-8777-777777777777";
  const actorId = "44444444-4444-4444-8444-444444444444";
  const directory = path.join(profile, "collaboration-v1");
  const remote = new SharedDocument();
  const epoch = 1;
  let sequence = 0;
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
    sockets.handleUpgrade(request, socket, head, (client) => {
      client.send(JSON.stringify({ type: "ready", clientId: crypto.randomUUID(), role: "editor", epoch, protocol: 1 }));
      sockets.emit("connection", client, request);
    });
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
      ...createBlankDocument("共同編集の教材"),
      content: [{ type: "paragraph", id: "p_body", children: [{ type: "text", text: "開いたときの本文" }] }],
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
    const body = page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first();
    await expect(body).toHaveText("開いたときの本文");
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => [...sockets.clients].some((client) => client.readyState === 1), { timeout: 30_000 }).toBe(true);

    const peerId = "55555555-5555-4555-8555-555555555555";
    const peerEdit = (edit: (text: ReturnType<typeof richText>) => void) => {
      const vector = remote.vector();
      remote.doc.transact(() => edit(richText(remote.getRichFragment("p_body", "children")!)));
      const update = toBase64(remote.difference(vector));
      for (const client of sockets.clients) client.send(JSON.stringify({
        type: "update", update, identity: { actorId: peerId, operationId: crypto.randomUUID(), kind: "manual" },
      }));
    };
    const remoteText = () => JSON.stringify(remote.project()).match(/"text":"([^"]*)"/)?.[1];

    // 1. ほかの参加者が字を打つ。画面に届く。
    peerEdit((text) => text.insert(text.length, "X"));
    await expect(body).toHaveText("開いたときの本文X", { timeout: 30_000 });

    // 2. その参加者が字を消す。開いたときと同じ中身へ戻るが、それも画面に届く。
    peerEdit((text) => text.delete(text.length - 1, 1));
    await expect(body).toHaveText("開いたときの本文", { timeout: 30_000 });

    // 3. ここで書き足しても、消えた字は戻らない。
    await body.click();
    await page.keyboard.press("End");
    await page.keyboard.type("！");
    await expect(body).toHaveText("開いたときの本文！");
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    await expect.poll(remoteText, { timeout: 30_000 }).toBe("開いたときの本文！");

    // 4. 開き直しても同じ。
    await app!.close(); app = undefined;
    page = await launch();
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first()).toHaveText("開いたときの本文！", { timeout: 30_000 });
  } finally {
    await app?.close().catch(() => {});
    sockets.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    remote.destroy();
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
});
