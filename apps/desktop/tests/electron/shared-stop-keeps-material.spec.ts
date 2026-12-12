import { handleSessionPrompts } from "./session-prompts";
import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { WebSocketServer } from "ws";
import { createBlankDocument } from "@/lib/blank-document";
import { getDefaultPageLayout } from "@/features/document";
import type { CatalogNode, CatalogNodeId, SharedCapabilities, SharedDocumentId } from "@/features/collaboration/model/catalog";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { fromBase64, toBase64 } from "@/features/collaboration/model/protocol";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { CatalogCache } from "../../electron/collaboration/catalog-cache";

/** A 1×1 PNG: small, but a real image the page can decode. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const capabilities: SharedCapabilities = {
  read: true, editDocument: true, createChildren: true, rename: true, move: true, deleteDescendants: true,
  invite: true, manageEditorViewer: true, appointAdmin: true, stopRootShare: true, deleteRootShare: true,
  restoreDocument: true, startHierarchyShare: true,
};

/**
 * MISS R28: a material made inside a workspace I share has no row in this PC's library, so stopping its share
 * removed it from my own list too. The real main, preload, catalog, sessions and journals run against a
 * loopback sharing server: the open material stays, keeps taking edits as a private one, and survives a restart.
 *
 * Before that the material is renamed from its title field (#548): the catalog, which names it in the library and
 * inactive tabs, ends on the last confirmed name, also when an earlier rename is slow or a rename fails.
 */
test("keeps a renamed shared material on this PC after its share is stopped", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const root = path.resolve(__dirname, "../..");
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-shared-stop-"));
  const directory = path.join(profile, "collaboration-v1");
  const actorId = randomUUID();
  let revision = 3;
  const renames: string[] = [];
  let answerRename = async () => true;
  const base = { ownerId: actorId, createdBy: actorId, role: "owner" as const, titleVersion: 1, revision, capabilities, state: "active" as const };
  const home: CatalogNode = { ...base, id: randomUUID() as CatalogNodeId, kind: "workspace", parentId: null, name: "共同のワークスペース", sharedDocumentId: null, isShareRoot: true };
  const sharedDocumentId = randomUUID() as SharedDocumentId;
  const material: CatalogNode = { ...base, id: randomUUID() as CatalogNodeId, kind: "document", parentId: home.id, name: "共有カタログの教材", sharedDocumentId, isShareRoot: false };
  const nodes = new Map<string, CatalogNode>([[home.id, home], [material.id, material]]);
  const shared = new SharedDocument();
  const pageLayout = getDefaultPageLayout();
  pageLayout.overlay = { overlaySnapshot: { version: 1,
    shapes: [{ id: "figure", type: "image", x: 120, y: 160, props: { assetId: "asset_figure", w: 160, h: 120 } }],
    assets: { asset_figure: { id: "asset_figure", type: "image", props: { w: 160, h: 120, name: "figure.png", isAnimated: false, mimeType: "image/png", src: "sigma-doc-storage://img_shared", fileSize: PNG.byteLength } } },
  } } as never;
  shared.initialize(JSON.parse(JSON.stringify({ ...createBlankDocument("停止する教材"), pageLayout, content: [{ type: "paragraph", id: "p_body", children: [{ type: "text", text: "共有中の本文" }] }] })) as ObjectValue, { sharedDocumentId, epoch: 1 });

  const server = createServer(async (request, response) => {
    const json = (value: unknown, status = 200) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    let text = "";
    for await (const chunk of request) text += chunk;
    const body = text ? JSON.parse(text) : {};
    const url = request.url ?? "";
    if (url === "/catalog/capabilities") return json({ hierarchySharingEnabled: true, canStartDocumentShare: true, documentShareSource: "entitlement", canStartHierarchyShare: true, hierarchyShareSource: "entitlement" });
    if (url === "/catalog/delta") return json({ revision, nodes: [...nodes.values()], tombstones: (body.knownIds as string[] ?? []).filter((id) => !nodes.has(id)).map((id) => ({ id, deleted: true, revision })) });
    if (url === `/catalog/nodes/${material.id}/rename`) {
      renames.push(body.name);
      if (!await answerRename()) return json({ error: "INTERNAL_ERROR" }, 500);
      const previous = nodes.get(material.id)!;
      nodes.set(material.id, { ...previous, name: body.name, titleVersion: previous.titleVersion + 1, revision: ++revision });
      return json({ ok: true });
    }
    if (url === `/catalog/nodes/${material.id}/stop`) { nodes.delete(material.id); revision++; return json({ ok: true }); }
    // A stopped document refuses everything, as the real server does.
    if (!url.startsWith(`/documents/${sharedDocumentId}/`) || !nodes.has(material.id)) return json({ error: "DOCUMENT_UNAVAILABLE" }, 403);
    const action = url.split("/")[3];
    if (action === "assets") { response.writeHead(200, { "Content-Type": "image/png" }).end(PNG); return; }
    if (action === "snapshot") return json({ state: toBase64(shared.snapshot()), role: "owner", epoch: 1 });
    if (action === "sync") return json({ update: toBase64(shared.difference(fromBase64(body.vector))), role: "owner", epoch: 1, protocol: 1 });
    if (action === "updates") return json({ acks: (body.operations as { operationId: string; update: string }[]).map((operation, index) => {
      shared.applyUpdate(fromBase64(operation.update));
      return { operationId: operation.operationId, seq: index + 1 };
    }) });
    return json({ error: "NOT_FOUND" }, 404);
  });
  const sockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    if (!nodes.has(material.id)) { socket.destroy(); return; }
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
  let app: ElectronApplication | undefined;
  const launch = async () => {
    const nativeKeyring = process.platform === "linux" ? { executablePath: createRequire(path.join(root, "package.json"))("electron") as string } : {};
    app = await electron.launch({ ...nativeKeyring, args: [root], cwd: root, env });
    const page = await app.firstWindow();
    await handleSessionPrompts(page);
    await page.waitForFunction(() => Boolean(window.desktopAPI?.sharedCatalog));
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    return page;
  };
  try {
    let page = await launch();
    await expect(page.locator(".page-flow .ProseMirror").first()).toBeVisible();
    const workspaceId = await page.evaluate(async () => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      const overview = await window.desktopAPI!.storage.getWorkspaceOverview();
      if (overview.state !== "ready") throw new Error("NO_LIBRARY");
      return overview.overview.activeWorkspaceId;
    });
    const encrypted = await app!.evaluate(({ safeStorage }, tokens) => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("SECURE_STORAGE_REQUIRED");
      return safeStorage.encryptString(JSON.stringify(tokens)).toString("base64");
    }, { access_token: "fixture", refresh_token: "fixture", expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, user: { id: actorId } });
    await app!.close(); app = undefined;
    await writeFile(path.join(directory, "auth.enc"), encrypted, { mode: 0o600 });
    const fileId = `file_${randomUUID()}`;
    const cache = await CatalogCache.open(directory, actorId);
    cache.data.mappings[home.id] = { nodeId: home.id, local: { kind: "workspace", workspaceId }, workspaceId, bodyCached: false };
    cache.data.mappings[material.id] = { nodeId: material.id, local: { kind: "document", fileId }, bodyCached: false };
    cache.data.workspaceState = { openFileIds: [fileId], activeFileId: fileId };
    await cache.save();

    page = await launch();
    const imageShown = () => page.locator("img.overlay-image-shape").first()
      .evaluate((element) => (element as HTMLImageElement).complete && (element as HTMLImageElement).naturalWidth > 0).catch(() => false);
    const body = () => page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first();
    await expect(body()).toContainText("共有中の本文", { timeout: 60_000 });

    const titleInput = page.getByRole("textbox", { name: "教材タイトル" });
    await titleInput.focus();
    await titleInput.blur();
    const rename = async (title: string) => { await titleInput.fill(title); await titleInput.blur(); };
    const catalogName = () => nodes.get(material.id)?.name;
    const bodyTitle = () => (shared.project().metadata as { title?: string }).title;
    const listedName = () => page.evaluate(async (id) => (await window.desktopAPI!.storage.listFiles()).find((file) => file.fileId === id)?.title, fileId);
    await rename("最初の名前");
    await expect.poll(catalogName).toBe("最初の名前");
    await expect.poll(listedName).toBe("最初の名前");
    expect(renames).toEqual(["最初の名前"]);

    // The name goes back before the first rename answers. The list still shows the old name then, so comparing
    // with it would leave the material on one name and the catalog on the other.
    const answer = Promise.withResolvers<void>();
    answerRename = async () => { await answer.promise; return true; };
    await rename("途中の名前");
    await expect.poll(() => renames.at(-1)).toBe("途中の名前");
    await rename("最初の名前");
    await expect.poll(bodyTitle).toBe("最初の名前");
    expect(renames).toEqual(["最初の名前", "途中の名前"]);
    answer.resolve();
    await expect.poll(() => renames).toEqual(["最初の名前", "途中の名前", "最初の名前"]);
    await expect.poll(listedName).toBe("最初の名前");
    expect(catalogName()).toBe("最初の名前");
    expect(bodyTitle()).toBe("最初の名前");

    // Only the rename fails: the material is saved, and the name that did not arrive is shown until a retry takes it.
    answerRename = async () => false;
    await rename("名前を変えた教材");
    const renameFailure = page.getByRole("status").filter({ hasText: "教材名の共有に失敗" });
    await expect(renameFailure).toBeVisible();
    await expect(renameFailure).toHaveAttribute("title", /「名前を変えた教材」/);
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    expect(bodyTitle()).toBe("名前を変えた教材");
    expect(catalogName()).toBe("最初の名前");
    await page.screenshot({ path: testInfo.outputPath("00-rename-failed.png") });
    await renameFailure.getByRole("button", { name: "再試行" }).click();
    await expect.poll(() => renames.slice(3)).toEqual(["名前を変えた教材", "名前を変えた教材"]);
    await expect(renameFailure.getByRole("button", { name: "再試行" })).toBeEnabled();
    answerRename = async () => true;
    await renameFailure.getByRole("button", { name: "再試行" }).click();
    await expect(renameFailure).toBeHidden();
    expect(catalogName()).toBe("名前を変えた教材");
    await expect.poll(listedName).toBe("名前を変えた教材");

    await app!.close(); app = undefined;
    page = await launch();
    await expect(body()).toContainText("共有中の本文", { timeout: 60_000 });
    await expect(page.getByRole("textbox", { name: "教材タイトル" })).toHaveValue("名前を変えた教材");
    expect(await listedName()).toBe("名前を変えた教材");

    await page.evaluate((target) => window.desktopAPI!.sharedCatalog!.end(target, "stop"), { kind: "document" as const, catalogNodeId: material.id, sharedDocumentId });

    const listed = (await page.evaluate(() => window.desktopAPI!.storage.listFiles())).find((file) => file.fileId === fileId);
    expect(listed?.title).toBe("名前を変えた教材");
    expect(listed?.sharing).toBeUndefined();
    expect(listed?.workspaceId).not.toBe(workspaceId);
    await expect(body()).toContainText("共有中の本文");
    await expect.poll(imageShown, { timeout: 30_000 }).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("01-after-stop.png") });

    // The open tab goes on as a private material.
    const editor = page.locator(".page-flow .ProseMirror").first();
    await expect(editor).toHaveAttribute("contenteditable", "true", { timeout: 15_000 });
    const guide = page.getByRole("dialog", { name: "使い方を見てみませんか？" });
    if (await guide.waitFor({ timeout: 10_000 }).then(() => true, () => false)) await guide.getByRole("button", { name: "閉じる" }).click();
    await body().click();
    await page.keyboard.press("End");
    await page.keyboard.insertText("（停止後の追記）");
    await expect(body()).toContainText("停止後の追記");
    await expect.poll(() => page.evaluate(async (id) => JSON.stringify(await window.desktopAPI!.storage.loadDocument(id)), fileId), { timeout: 30_000 }).toContain("停止後の追記");
    expect(JSON.stringify(shared.project())).not.toContain("停止後の追記");
    // The private material carries the image itself, not a reference only the ended share could answer.
    expect(await page.evaluate(async (id) => JSON.stringify(await window.desktopAPI!.storage.loadDocument(id)), fileId)).not.toContain("sigma-doc-storage://");

    await app!.close(); app = undefined;
    page = await launch();
    expect(await page.evaluate(async (id) => JSON.stringify(await window.desktopAPI!.storage.loadDocument(id)), fileId)).toContain("停止後の追記");
    await expect(body()).toContainText("停止後の追記", { timeout: 60_000 });
    await expect.poll(imageShown, { timeout: 30_000 }).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("02-after-restart.png") });
  } finally {
    await app?.close().catch(() => {});
    for (const client of sockets.clients) client.terminate();
    await new Promise<void>((resolve) => sockets.close(() => resolve()));
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    shared.destroy();
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
});
