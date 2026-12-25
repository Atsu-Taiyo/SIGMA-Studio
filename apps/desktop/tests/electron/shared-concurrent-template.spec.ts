import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { WebSocketServer } from "ws";
import { createBlankDocument } from "@/lib/blank-document";
import { getDefaultPageLayout, type OverlayShape, type SigmaDocument } from "@/features/document";
import { createGraph3DSpecPreset } from "@/features/drawing";
import { createTableShapeProps } from "@/components/editor/overlay-canvas/shapes/table";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { fromBase64, toBase64 } from "@/features/collaboration/model/protocol";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { SharedDocumentJournal } from "../../electron/collaboration/journal";
import { CatalogCache } from "../../electron/collaboration/catalog-cache";
import { handleSessionPrompts } from "./session-prompts";

type Graph3DShape = Extract<OverlayShape, { type: "graph3dShape" }>;
const figures = (document: unknown) => (((document as SigmaDocument).pageLayout?.overlay?.overlaySnapshot?.shapes ?? [])
  .filter((shape): shape is Graph3DShape => shape.type === "graph3dShape"));
const parts = (shape: Graph3DShape) => shape.props.spec.objects.length + shape.props.spec.parameters.length + shape.props.spec.regions.length;

/**
 * 2 台が同じひな形の立体を、相手の分が届く前に入れる。立体の部品はひな形の固定の ID
 * (`solid_revolution`・`parameter_s` など) を持っていて、共有文書は ID ごとに 1 つの実体なので、
 * 片方の立体の部品が丸ごと消えていた。サーバーは断らず、記録にも何も出なかった (MISS.md R32)。
 *
 * この窓の利用者は画面から 3D 教材を描く。もう 1 台は、この窓の立体が届く前の状態から同じひな形を
 * 入れて、その更新を偽サーバーへ送る (サーバーは本物と同じく開いている接続へ流す。R5)。
 * 両方の立体が部品ごと、サーバー・画面・この窓の手元の記録の 3 つに残ることを確かめる。
 */
test("two devices drawing the same 3D template at once both keep every part", async () => {
  test.setTimeout(240_000);
  const root = path.resolve(__dirname, "../..");
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-shared-concurrent-template-"));
  const sharedId = "78787878-7878-4878-8878-787878787878";
  const actorId = "44444444-4444-4444-8444-444444444444";
  const directory = path.join(profile, "collaboration-v1");
  const remote = new SharedDocument();
  const epoch = 1;
  let sequence = 0;
  const assets = new Map<string, { type: string; bytes: Buffer }>();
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
    // A 3D figure uploads its preview picture.
    if (request.url.startsWith(`${prefix}/assets/`)) {
      const id = request.url.split("/").at(-1)!;
      if (request.method === "PUT") { assets.set(id, { type: String(request.headers["content-type"]), bytes }); json({ assetId: id }); return; }
      const asset = assets.get(id);
      if (!asset) { json({ error: "MISSING_ASSET" }, 404); return; }
      response.writeHead(200, { "Content-Type": asset.type }).end(asset.bytes);
      return;
    }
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
    // A figure is already on the page, so both devices write into the figures they already share.
    const document: SigmaDocument = {
      ...createBlankDocument("立体を同時に入れる教材"),
      content: [{ type: "paragraph", id: "p_body", children: [{ type: "text", text: "本文" }] }],
      pageLayout: {
        ...getDefaultPageLayout(),
        overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [{
          id: "table_on_page", type: "tableShape", x: 360, y: 40, props: createTableShapeProps("plain", 160, 80),
        }] } },
      },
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
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first()).toHaveText("本文");
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => [...sockets.clients].some((client) => client.readyState === 1), { timeout: 30_000 }).toBe(true);

    // The other device last synced here, before this window's figure.
    const peerBase = remote.snapshot();

    // 1. This window draws a 3D figure from the toolbar (the revolution template).
    await page.getByRole("button", { name: "3D教材", exact: true }).click();
    const surface = (await page.locator(".overlay-canvas-editor.inserting").first().boundingBox())!;
    await page.mouse.move(surface.x + 120, surface.y + 360);
    await page.mouse.down();
    await page.mouse.move(surface.x + 420, surface.y + 620, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.press("Escape");
    await expect.poll(() => figures(remote.project()).length, { timeout: 30_000 }).toBe(1);
    const [drawn] = figures(remote.project());
    expect(parts(drawn)).toBeGreaterThan(0);

    // 2. The other device puts the same template in without having seen it, and syncs.
    const peer = new SharedDocument(peerBase);
    const vector = peer.vector();
    const before = peer.project();
    const after = JSON.parse(JSON.stringify(before)) as SigmaDocument;
    const otherId = "graph3d_from_other_device_7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
    after.pageLayout!.overlay!.overlaySnapshot!.shapes.push({
      id: otherId, type: "graph3dShape", x: 60, y: 700,
      props: { w: 300, h: 240, spec: createGraph3DSpecPreset("revolution", buildGraph3DPresetNames(createTranslator("ja", "shape"))) },
    });
    peer.change(before, JSON.parse(JSON.stringify(after)) as ObjectValue);
    const other = figures(peer.project()).find(({ id }) => id === otherId)!;
    expect(parts(other)).toBeGreaterThan(0);
    const update = peer.difference(vector);
    peer.destroy();
    // The server projects it on its own copy first (it validates the schema there as well).
    remote.prepareUpdate(update, () => {}).destroy();
    remote.applyUpdate(update);
    for (const client of sockets.clients) client.send(JSON.stringify({
      type: "update", update: toBase64(update),
      identity: { actorId: "55555555-5555-4555-8555-555555555555", operationId: crypto.randomUUID(), kind: "manual" },
    }));

    // 3. The server keeps both figures with all of their parts.
    const kept = figures(remote.project());
    expect(kept).toHaveLength(2);
    expect(kept.find(({ id }) => id === drawn.id)).toEqual(drawn);
    expect(kept.find(({ id }) => id === other.id)).toEqual(other);

    // 4. This window shows both, and its own record has both with their parts.
    await expect(page.locator(".overlay-shape-graph3dShape")).toHaveCount(2, { timeout: 30_000 });
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    await app!.close(); app = undefined;
    const journal = await SharedDocumentJournal.open(path.join(directory, "documents", sharedId));
    // This window also made the preview picture the other figure came without, so compare the figures' contents.
    const recorded = figures(journal.document.project());
    expect(recorded.find(({ id }) => id === drawn.id)?.props.spec).toEqual(drawn.props.spec);
    expect(recorded.find(({ id }) => id === other.id)?.props.spec).toEqual(other.props.spec);
    journal.document.destroy();

    // 5. Reopened, the window still has both.
    page = await launch();
    await expect(page.locator(".overlay-shape-graph3dShape")).toHaveCount(2, { timeout: 30_000 });
  } finally {
    await app?.close().catch(() => {});
    sockets.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    remote.destroy();
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
});
