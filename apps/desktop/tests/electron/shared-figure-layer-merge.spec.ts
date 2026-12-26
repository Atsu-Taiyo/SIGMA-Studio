import { closeRunningFigureFixture } from "./close-running-figure-fixture";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { createBlankDocument } from "@/lib/blank-document";
import { getDefaultPageLayout, type Graph3DSpec, type OverlayGraph3DShape, type OverlayShape, type OverlaySnapshot, type SigmaDocument } from "@/features/document";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { fromBase64, toBase64 } from "@/features/collaboration/model/protocol";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { SharedDocumentJournal } from "../../electron/collaboration/journal";
import { CatalogCache } from "../../electron/collaboration/catalog-cache";
import { grabShapeFromBody } from "../e2e/body-overlay-entry";
import { holdGraph3DPictures } from "./graph3d-held-pictures";
import { denseGraph3DSpec, graph3DMaterial } from "./pdf-dense-graph3d.fixture";
import { handleSessionPrompts } from "./session-prompts";

/**
 * 2 台で同じ共有教材を開き、片方 (A) が図形を 1 つ編集している途中に、もう片方 (B) が図形を
 * 足して動かす。A の次の書き込みが、B の足した図形を消し、動かした図形を元の位置へ戻していた
 * (図形の層が編集中は外の変更を取り込まず、書くときに自分の写しで一覧を丸ごと置き換えていた。
 * MISS.md R33)。立体の直接編集・テキスト入力・3D 設定のグリッド切り替えの 3 つで確かめる。
 *
 * 偽サーバーは本物と同じく、受け取った更新をほかの端末の接続へ流す (R5)。
 */
const ROOT = path.resolve(__dirname, "../..");
const SHARED_ID = "79797979-7979-4979-8979-797979797979";
const NODE_ID = "36363636-3636-4636-8636-363636363636";
const ACTORS = ["46464646-4646-4646-8646-464646464646", "56565656-5656-4656-8656-565656565656"] as const;
const RECT: OverlayShape = {
  id: "rect_on_page", type: "geo", x: 600, y: 300,
  props: { w: 120, h: 80, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" },
} as OverlayShape;
const DOCUMENT: SigmaDocument = {
  ...createBlankDocument("図形を2台で同時に編集する教材"),
  content: [{ type: "paragraph", id: "p_body", children: [{ type: "text", text: "本文" }] }],
  pageLayout: { ...getDefaultPageLayout(), overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [RECT] } } },
};
const UNDO = process.platform === "darwin" ? "Meta+z" : "Control+z";
const REDO = process.platform === "darwin" ? "Meta+Shift+z" : "Control+Shift+z";

interface Relay {
  endpoint: string;
  remote: SharedDocument;
  /** The images uploaded to the material, by their id. */
  assets: Map<string, { type: string; bytes: Buffer }>;
  /** Open sockets, one per device. */
  connected(): number;
  close(): Promise<void>;
}

function startRelay(viewer?: string): Promise<Relay> {
  const roleOf = (id: string) => id === viewer ? "viewer" : "editor";
  const remote = new SharedDocument();
  let sequence = 0;
  const assets: Relay["assets"] = new Map();
  const owners = new Map<WebSocket, string | undefined>();
  const server = createServer(async (request, response) => {
    const prefix = `/documents/${SHARED_ID}`;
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
    const role = roleOf(actorOf(request.headers));
    if (action === "sync" && body.vector) {
      json({ update: toBase64(remote.difference(fromBase64(body.vector))), role, epoch: 1, protocol: 1 });
    } else if (action === "updates" && Array.isArray(body.operations)) {
      if (role === "viewer") { json({ error: "READ_ONLY" }, 403); return; }
      const actorId = actorOf(request.headers);
      json({ acks: body.operations.map((operation: { operationId: string; update: string; kind?: string }) => {
        remote.applyUpdate(fromBase64(operation.update));
        for (const [client, owner] of owners) {
          if (owner !== request.headers.authorization && client.readyState === WebSocket.OPEN) client.send(JSON.stringify({
            type: "update", update: operation.update,
            identity: { actorId, operationId: operation.operationId, kind: operation.kind ?? "manual" },
          }));
        }
        return { operationId: operation.operationId, seq: ++sequence };
      }) });
    } else if (action === "snapshot" && request.method === "GET") {
      json({ state: toBase64(remote.snapshot()), role, epoch: 1, protocol: 1 });
    } else if (action === "backups" && request.method === "GET") {
      json([]);
    } else if (action === "members" && request.method === "GET") {
      json(ACTORS.map((userId, index) => ({ user_id: userId, role: roleOf(userId), email: `device${index}@example.test` })));
    } else response.writeHead(404).end();
  });
  const sockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    if (request.url !== `/documents/${SHARED_ID}/socket`) { socket.destroy(); return; }
    sockets.handleUpgrade(request, socket, head, (client) => {
      owners.set(client, request.headers.authorization);
      client.on("close", () => owners.delete(client));
      client.send(JSON.stringify({ type: "ready", clientId: crypto.randomUUID(), role: "editor", epoch: 1, protocol: 1 }));
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("FIXTURE_PORT_REQUIRED");
    resolve({
      endpoint: `http://127.0.0.1:${address.port}`,
      remote,
      assets,
      connected: () => [...owners.keys()].filter((client) => client.readyState === WebSocket.OPEN).length,
      close: async () => {
        sockets.close();
        await new Promise<void>((done) => server.close(() => done()));
        remote.destroy();
      },
    });
  }));
}

function actorOf(headers: IncomingHttpHeaders): string {
  return ACTORS.find((actorId) => headers.authorization?.includes(actorId)) ?? ACTORS[0];
}

/** The shapes on the page as the server holds them. */
function serverShapes(relay: Relay): OverlayShape[] {
  return (relay.remote.project() as unknown as SigmaDocument).pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
}

interface Device { actorId: string; profile: string; app?: ElectronApplication; page?: Page }

async function launch(device: Device, endpoint: string): Promise<Page> {
  const env: Record<string, string> = {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    NODE_ENV: "development", SIGMA_STUDIO_USER_DATA_DIR: device.profile,
    SIGMA_COLLABORATION_URL: endpoint, SIGMA_SUPABASE_URL: endpoint, SIGMA_SUPABASE_ANON_KEY: "sb_publishable_fixture",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
  const nativeKeyring = process.platform === "linux"
    ? { executablePath: createRequire(path.join(ROOT, "package.json"))("electron") as string }
    : {};
  device.app = await electron.launch({ ...nativeKeyring, args: [ROOT], cwd: ROOT, env });
  const page = device.page = await device.app.firstWindow();
  await handleSessionPrompts(page);
  await page.waitForFunction(() => Boolean(window.desktopAPI?.collaboration));
  await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
  await (await device.app.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1050));
  return page;
}

/** Puts the material in this device's library and signs it in, then quits. */
async function seed(device: Device, endpoint: string) {
  const page = await launch(device, endpoint);
  const seeded = await page.evaluate(async (input) => {
    localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
    localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
    await window.desktopAPI!.settings!.setUiLocale!("ja");
    const api = window.desktopAPI!.storage;
    const created = await api.createFileFromDocument({ document: input });
    await api.saveWorkspace({ openFileIds: [created.file.fileId], activeFileId: created.file.fileId });
    return { fileId: created.file.fileId, workspaceId: created.file.workspaceId, document: (await api.loadDocument(created.file.fileId))! };
  }, DOCUMENT);
  const encrypted = await device.app!.evaluate(({ safeStorage }, tokens) => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("SECURE_STORAGE_REQUIRED");
    return safeStorage.encryptString(JSON.stringify(tokens)).toString("base64");
  }, { access_token: `fixture-${device.actorId}`, refresh_token: "fixture", expires_at: Math.floor(Date.now() / 1000) + 3600,
    expires_in: 3600, user: { id: device.actorId } });
  await closeRunningFigureFixture(device.app!);
  device.app = undefined;
  return { ...seeded, encrypted };
}

/** Binds this device's copy to the shared material, as after sharing it and syncing once. */
async function bind(device: Device, seeded: Awaited<ReturnType<typeof seed>>, remote: SharedDocument, role: "viewer" | "editor" = "editor") {
  const directory = path.join(device.profile, "collaboration-v1");
  await SharedDocumentJournal.create(path.join(directory, "documents", SHARED_ID), {
    sharedDocumentId: SHARED_ID, epoch: 1, protocol: 1, localFileId: seeded.fileId, docId: seeded.document.docId,
  }, remote);
  await writeFile(path.join(directory, "registry.json"), JSON.stringify({ version: 1, files: {
    [seeded.fileId]: { sharedDocumentId: SHARED_ID, actorId: device.actorId, role, operationId: crypto.randomUUID(), initialized: true },
  } }));
  await writeFile(path.join(directory, "auth.enc"), seeded.encrypted, { mode: 0o600 });
  const cache = await CatalogCache.open(directory, device.actorId);
  cache.data.nodes[NODE_ID] = {
    id: NODE_ID as never, kind: "document", parentId: null, ownerId: ACTORS[0], createdBy: ACTORS[0],
    name: seeded.document.metadata.title, sharedDocumentId: SHARED_ID as never, state: "active", isShareRoot: true,
    role, titleVersion: 1, revision: 1,
    capabilities: { read: true, editDocument: role === "editor", createChildren: false, rename: true, move: true, deleteDescendants: true,
      invite: true, manageEditorViewer: true, appointAdmin: true, stopRootShare: true, deleteRootShare: true,
      restoreDocument: true, startHierarchyShare: false },
  };
  cache.data.mappings[NODE_ID] = { nodeId: NODE_ID as never, local: { kind: "document", fileId: seeded.fileId },
    workspaceId: seeded.workspaceId, bodyCached: true, docId: seeded.document.docId };
  cache.data.workspaceState = { openFileIds: [seeded.fileId], activeFileId: seeded.fileId };
  await cache.save();
}

/** Two devices with the shared material open and connected. `figures` is what it has on the page. */
async function withTwoDevices(run: (a: Page, b: Page, relay: Relay) => Promise<void>, figures?: OverlaySnapshot, options: { footer?: OverlaySnapshot; viewer?: boolean } = {}) {
  test.setTimeout(300_000);
  const relay = await startRelay(options.viewer ? ACTORS[1] : undefined);
  const devices: Device[] = await Promise.all(ACTORS.map(async (actorId) => ({
    actorId, profile: await mkdtemp(path.join(tmpdir(), "sigma-shared-figure-layer-")),
  })));
  try {
    const seeded = await Promise.all(devices.map((device) => seed(device, relay.endpoint)));
    const { document } = seeded[0];
    if (options.footer) document.pageLayout!.footer = { ...document.pageLayout!.footer!, enabled: true, overlay: { overlaySnapshot: options.footer } };
    if (figures) document.pageLayout!.overlay = { overlaySnapshot: figures };
    for (const asset of Object.values(figures?.assets ?? {})) {
      // As sharing a material uploads its images.
      const id = crypto.randomUUID();
      relay.assets.set(id, { type: asset.props.mimeType!, bytes: Buffer.from(asset.props.src.split(",")[1]!, "base64") });
      asset.props.src = `sigma-doc-storage://${id}`;
    }
    relay.remote.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: SHARED_ID, epoch: 1 });
    await Promise.all(devices.map((device, index) => bind(device, seeded[index], relay.remote, options.viewer && index === 1 ? "viewer" : "editor")));
    const [a, b] = await Promise.all(devices.map((device) => launch(device, relay.endpoint)));
    for (const page of [a, b]) {
      await expect(page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first()).toHaveText("本文");
      if (page !== b || !options.viewer) await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    }
    await expect.poll(() => relay.connected(), { timeout: 30_000 }).toBe(2);
    await run(a, b, relay);
  } finally {
    await Promise.all(devices.map((device) => device.app && closeRunningFigureFixture(device.app).catch(() => {})));
    await relay.close();
    await Promise.all(devices.map((device) => rm(device.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {})));
  }
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

/**
 * The figure shows the picture the server holds for it, and the picture was read: one that could not be is visible as
 * well, by its name. A picture that came after the material opened has the count of its arrivals after its id.
 */
async function expectPictureShown(page: Page, figureId: string, picture: string) {
  const image = page.locator(`[data-overlay-shape-id="${figureId}"] img`).first();
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => ({
    picture: element.getAttribute("src")?.replace(/\?ready=\d+$/, ""), read: element.complete && element.naturalWidth > 0,
  }))).toEqual({ picture, read: true });
}

/** A draws a new figure with a toolbar button and stays in its editing mode. */
async function draw(page: Page, button: string) {
  await page.getByRole("button", { name: button, exact: true }).click();
  const surface = (await page.locator(".overlay-canvas-editor.inserting").first().boundingBox())!;
  await drag(page, { x: surface.x + 120, y: surface.y + 360 }, { x: surface.x + 420, y: surface.y + 620 });
}

/**
 * B moves the rectangle already on the page (30 to the right) and draws a new one, and both reach
 * the server and A. Returns the new rectangle's id.
 */
async function editOnOtherDevice(b: Page, a: Page, relay: Relay): Promise<string> {
  await grabShapeFromBody(b, b.locator(`.overlay-shape[data-overlay-shape-id="${RECT.id}"]`).first());
  await expect(b.locator(`.overlay-canvas-editor .overlay-shape.selected[data-overlay-shape-id="${RECT.id}"]`)).toBeVisible();
  for (let step = 0; step < 3; step += 1) await b.keyboard.press("Shift+ArrowRight");
  await b.keyboard.press("Escape");
  await b.getByRole("button", { name: "図形", exact: true }).first().click();
  await b.getByRole("menuitem", { name: "四角形", exact: true }).click();
  const canvas = (await b.locator(".overlay-canvas-editor").first().boundingBox())!;
  await drag(b, { x: canvas.x + 80, y: canvas.y + 720 }, { x: canvas.x + 220, y: canvas.y + 800 });
  await b.keyboard.press("Escape");
  await expect.poll(() => {
    const shapes = serverShapes(relay);
    return { moved: shapes.find((shape) => shape.id === "rect_on_page")?.x, added: shapes.filter((shape) => shape.type === "geo").length };
  }).toEqual({ moved: RECT.x + 30, added: 2 });
  const added = serverShapes(relay).find((shape) => shape.type === "geo" && shape.id !== RECT.id)!.id;
  // A's socket received both (the relay sends as it accepts); give A's window the time to render.
  await a.waitForTimeout(2_000);
  return added;
}

/** What B did is still on the server after A wrote, and A shows it. */
async function expectOtherDeviceEditsKept(a: Page, relay: Relay, added: string) {
  const shapes = serverShapes(relay);
  expect(shapes.map((shape) => shape.id)).toContain(added);
  expect(shapes.find((shape) => shape.id === RECT.id)?.x).toBe(RECT.x + 30);
  await expect(a.locator(`[data-overlay-shape-id="${added}"]`).first()).toBeAttached();
}

const graph3D = (relay: Relay) => serverShapes(relay).find((shape): shape is Extract<OverlayShape, { type: "graph3dShape" }> => shape.type === "graph3dShape");

const footerSnapshot = (): OverlaySnapshot => ({
  version: 1, assets: {}, shapes: [
    { ...RECT, id: "left", x: 100, y: -48 },
    { ...RECT, id: "right", x: 420, y: -48 },
  ],
});

test("a footer change and its undo keep another editor's move", async () => {
  await withTwoDevices(async (a, b, relay) => {
    const footer = () => (relay.remote.project() as unknown as SigmaDocument).pageLayout!.footer!.overlay!.overlaySnapshot!.shapes;
    const positions = () => footer().map((shape) => shape.x);
    const select = async (page: Page, id: string) => {
      const area = page.locator(".page-running-editor-band.footer");
      await area.dblclick({ position: { x: 80, y: 14 } });
      const figure = area.locator(`[data-overlay-shape-id="${id}"]`);
      // The canvas around it takes the press and picks the figure whose line lies under the pointer.
      const { x, y } = (await figure.boundingBox())!;
      await page.mouse.click(x + 40, y + 1);
      await expect(figure).toHaveClass(/selected/);
      return figure;
    };
    await select(a, "left");
    await select(b, "right");
    await b.keyboard.press("Shift+ArrowRight");
    await expect.poll(positions).toEqual([100, 430]);
    await a.keyboard.press("ArrowRight");
    await expect.poll(positions).toEqual([101, 430]);
    await a.keyboard.press(UNDO);
    await expect.poll(positions).toEqual([100, 430]);
    for (const page of [a, b]) {
      const area = page.locator(".page-running-editor-band.footer");
      await expect.poll(() => area.locator('[data-overlay-shape-id="right"]').evaluate((node) => {
        const band = node.closest(".page-running-editor-band")!;
        return Math.round(node.getBoundingClientRect().x - band.getBoundingClientRect().x);
      })).toBe(430);
    }
  }, undefined, { footer: footerSnapshot() });
});

test("a viewer sees repeated figures without editing controls", async () => {
  await withTwoDevices(async (a, b) => {
    await expect(a.locator(".page-running-editor-band.footer")).toBeAttached();
    const figure = b.locator('.page-running-region.footer [data-overlay-shape-id="right"]');
    await expect(figure).toBeAttached();
    await expect(b.locator(".page-flow .ProseMirror").first()).toHaveAttribute("contenteditable", "false");
    await figure.scrollIntoViewIfNeeded();
    const bounds = (await figure.boundingBox())!;
    await b.mouse.dblclick(bounds.x + 10, bounds.y + bounds.height - 20);
    await expect(b.locator(".page-running-editor-band, .page-running-options, .page-running-direct-editor")).toHaveCount(0);
    await expect(figure).toBeVisible();
  }, undefined, { footer: footerSnapshot(), viewer: true });
});

test("a move in a 3D figure's direct edit keeps what the other device added and moved", async () => {
  await withTwoDevices(async (a, b, relay) => {
    await draw(a, "3D教材");
    const settings = a.getByRole("dialog", { name: "3D教材の設定" });
    await expect(settings).toBeVisible();
    await expect.poll(() => graph3D(relay)?.id).toBeTruthy();
    // Escape closes the settings only; the figure stays in its direct edit.
    await a.keyboard.press("Escape");
    await expect(settings).toBeHidden();
    const x = graph3D(relay)!.x;

    const added = await editOnOtherDevice(b, a, relay);
    // A shows B's rectangle while still editing its figure (soft: A's write below is checked either way).
    await expect.soft(a.locator(`[data-overlay-shape-id="${added}"]`).first()).toBeAttached();
    await a.keyboard.press("ArrowRight");
    await a.keyboard.press("ArrowRight");
    await expect.poll(() => graph3D(relay)?.x).toBe(x + 2);
    await expectOtherDeviceEditsKept(a, relay, added);
  });
});

test("typing in a text box keeps what the other device added and moved", async () => {
  await withTwoDevices(async (a, b, relay) => {
    await draw(a, "テキスト");
    await expect(a.locator(".ProseMirror.overlay-text-shape-content")).toBeFocused();
    await a.keyboard.type("abc");
    const typed = () => JSON.stringify(serverShapes(relay).find((shape) => shape.type === "text") ?? null);
    await expect.poll(typed).toContain("abc");

    const added = await editOnOtherDevice(b, a, relay);
    await expect.soft(a.locator(`[data-overlay-shape-id="${added}"]`).first()).toBeAttached();
    await a.keyboard.type("def");
    await expect.poll(typed).toContain("abcdef");
    await expectOtherDeviceEditsKept(a, relay, added);
  });
});

test("switching the 3D grid keeps the other device's edits, and undo takes back only the switch", async () => {
  await withTwoDevices(async (a, b, relay) => {
    await draw(a, "3D教材");
    const settings = a.getByRole("dialog", { name: "3D教材の設定" });
    await expect(settings).toBeVisible();
    await expect.poll(() => graph3D(relay)?.id).toBeTruthy();
    const shown = graph3D(relay)!.props.spec.view.showGrid;

    const added = await editOnOtherDevice(b, a, relay);
    await settings.getByRole("checkbox", { name: "グリッド", exact: true }).click();
    await expect.poll(() => graph3D(relay)?.props.spec.view.showGrid).toBe(!shown);
    await expectOtherDeviceEditsKept(a, relay, added);

    // Undo on A takes back A's switch and nothing of B's.
    await a.keyboard.press("Escape");
    await expect(settings).toBeHidden();
    await a.keyboard.press("Escape");
    await a.keyboard.press(UNDO);
    await expect.poll(() => graph3D(relay)?.props.spec.view.showGrid).toBe(shown);
    await expectOtherDeviceEditsKept(a, relay, added);
  });
});

test("a 3D figure left right after its change gets its picture for everyone, and one undo takes back both", async () => {
  await withTwoDevices(async (a, b, relay) => {
    await draw(a, "3D教材");
    const settings = a.getByRole("dialog", { name: "3D教材の設定" });
    await expect(settings).toBeVisible();
    const read = () => {
      const { spec, previewSourceHash } = graph3D(relay)!.props;
      return { grid: spec.view.showGrid, picture: previewSourceHash };
    };
    const serverPicture = () => {
      const { assets } = (relay.remote.project() as unknown as SigmaDocument).pageLayout!.overlay!.overlaySnapshot!;
      return assets[graph3D(relay)!.props.previewAssetId!].props.src;
    };
    await expect.poll(() => graph3D(relay) && read().picture, { timeout: 60_000 }).toBeTruthy();
    await a.waitForTimeout(3_000);
    const before = read();
    const { id } = graph3D(relay)!;
    // Sharing renames the parts of the figure, which must not turn its picture into one from before a change.
    await expectPictureShown(b, id, serverPicture());
    await expect(b.locator(".overlay-graph3d-stale")).toHaveCount(0);

    await settings.getByRole("checkbox", { name: "グリッド", exact: true }).click();
    await settings.getByRole("button", { name: "閉じる" }).click();
    // The drawing canvas lies over the text, and goes away when the click on it hits text.
    const text = (await a.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first().boundingBox())!;
    await a.mouse.click(text.x + 10, text.y + text.height / 2);
    await expect(a.locator(".overlay-selection-box .overlay-resize-handle")).toHaveCount(0);
    await expect.poll(() => read().picture, { timeout: 60_000 }).not.toBe(before.picture);
    const changed = read();
    expect(changed.grid).toBe(!before.grid);
    for (const device of [a, b]) {
      await expectPictureShown(device, id, serverPicture());
      await expect(device.locator(".overlay-graph3d-stale")).toHaveCount(0);
    }

    await a.waitForTimeout(3_000);
    await a.keyboard.press(UNDO);
    await expect.poll(read).toEqual(before);
    await a.waitForTimeout(3_000);
    expect(read()).toEqual(before);
    await a.keyboard.press(REDO);
    await expect.poll(read).toEqual(changed);
  });
});

test("the picture of a changed 3D figure goes back with that change, not with what was done before it came", async () => {
  await withTwoDevices(async (a, b, relay) => {
    await draw(a, "3D教材");
    const settings = a.getByRole("dialog", { name: "3D教材の設定" });
    await expect(settings).toBeVisible();
    const read = () => {
      const { content, pageLayout } = relay.remote.project() as unknown as SigmaDocument;
      const { shapes, assets } = pageLayout!.overlay!.overlaySnapshot!;
      const figure = graph3D(relay);
      return {
        grid: figure?.props.spec.view.showGrid, hash: figure?.props.previewSourceHash, picture: assets[figure?.props.previewAssetId ?? ""]?.props.src,
        rect: shapes.find((shape) => shape.id === RECT.id)!.x, text: JSON.stringify(content),
      };
    };
    await expect.poll(() => read().picture, { timeout: 60_000 }).toBeTruthy();
    const { id } = graph3D(relay)!;
    const figure = a.locator(`[data-overlay-shape-id="${id}"]`).first();

    for (const [what, doSomethingElse] of [
      ["a shape is moved", async () => {
        const rect = (await a.locator(`.overlay-shape[data-overlay-shape-id="${RECT.id}"]`).first().boundingBox())!;
        await a.mouse.click(rect.x + rect.width / 2, rect.y + 1);
        await expect(a.locator(`.overlay-canvas-editor .overlay-shape.selected[data-overlay-shape-id="${RECT.id}"]`)).toBeVisible();
        await a.keyboard.press("Shift+ArrowRight");
      }],
      ["text is typed", async () => {
        const text = (await a.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first().boundingBox())!;
        await a.mouse.click(text.x + 10, text.y + text.height / 2);
        await expect(a.locator(".overlay-selection-box .overlay-resize-handle")).toHaveCount(0);
        await a.keyboard.type("Z");
      }],
    ] as const) {
      await test.step(what, async () => {
        if (!(await settings.isVisible())) {
          await figure.dblclick();
          await expect(settings).toBeVisible();
        }
        await a.waitForTimeout(3_000);
        const before = read();
        const release = await holdGraph3DPictures(a);
        await settings.getByRole("checkbox", { name: "グリッド", exact: true }).click();
        await settings.getByRole("button", { name: "閉じる" }).click();
        await expect.poll(() => read().grid).toBe(!before.grid);
        // What is done within half a second of it is one undo step with it.
        await a.waitForTimeout(1_000);
        await doSomethingElse();
        if (what === "text is typed") await expect.poll(() => read().text).not.toBe(before.text);
        expect(read().picture, "the picture comes last").toBe(before.picture);
        await release();
        await expect.poll(() => read().picture, { timeout: 60_000 }).not.toBe(before.picture);
        await a.waitForTimeout(3_000);
        const after = read();
        expect({ ...after, rect: before.rect, text: before.text }).not.toEqual(after);
        const changed = { ...after, rect: before.rect, text: before.text };

        for (const [shortcut, expected] of [[UNDO, changed], [UNDO, before], [REDO, changed], [REDO, after]] as const) {
          await a.keyboard.press(shortcut);
          await expect.poll(read).toEqual(expected);
          await a.waitForTimeout(2_000);
          expect(read()).toEqual(expected);
        }
        for (const device of [a, b]) await expect(device.locator(".overlay-graph3d-stale")).toHaveCount(0);
      });
    }
  });
});

test("two 3D figures that had one picture each go back to it, whichever new picture comes first", async () => {
  const { shapes: [figure], assets } = graph3DMaterial("", denseGraph3DSpec(1), "older").pageLayout!.overlay!.overlaySnapshot!;
  const shapes = ["a", "b"].map((id, index) => {
    const shape = { ...figure } as OverlayGraph3DShape;
    delete shape.anchor;
    const spec = JSON.parse(JSON.stringify(shape.props.spec, (key, value) => key === "id" ? `${id}_${value}` : value)) as Graph3DSpec;
    // Pictures that look the same are one image to everyone who shares them.
    if (id === "b") spec.objects = spec.objects.map((object) => ({ ...object, style: { ...object.style, color: "#16a34a" } }));
    return { ...shape, id, x: 100 + index * 240, y: 300, props: { ...shape.props, spec } };
  });
  await withTwoDevices(async (a, b, relay) => {
    const settings = a.getByRole("dialog", { name: "3D教材の設定" });
    const read = () => {
      const { shapes, assets } = (relay.remote.project() as unknown as SigmaDocument).pageLayout!.overlay!.overlaySnapshot!;
      return {
        images: Object.keys(assets).length,
        ...Object.fromEntries((shapes as OverlayGraph3DShape[]).map(({ id, props }) => (
          [id, { grid: props.spec.view.showGrid, hash: props.previewSourceHash, picture: assets[props.previewAssetId ?? ""]?.props.src }]
        ))),
      } as { images: number } & Record<"a" | "b", { grid: boolean; hash: string; picture: string | undefined }>;
    };
    const before = read();
    const release = await holdGraph3DPictures(a);
    await grabShapeFromBody(a, a.locator('.overlay-shape[data-overlay-shape-id="b"]').first());
    for (const id of ["b", "a"] as const) {
      await a.locator(`[data-overlay-shape-id="${id}"]`).first().dblclick();
      await expect(settings).toBeVisible();
      await settings.getByRole("checkbox", { name: "グリッド", exact: true }).click();
      await settings.getByRole("button", { name: "閉じる" }).click();
      await expect.poll(() => read()[id].grid).toBe(!before[id].grid);
      // The picture of each is taken while it can still be told from the other one's.
      await a.waitForTimeout(3_000);
    }
    expect([read().a.picture, read().b.picture], "the pictures come last").toEqual([before.a.picture, before.b.picture]);
    await release("lastFirst");
    for (const id of ["a", "b"] as const) await expect.poll(() => read()[id].picture, { timeout: 60_000 }).not.toBe(before[id].picture);
    await a.waitForTimeout(3_000);
    const changed = read();
    expect(changed.images, "nothing shows the old picture any more").toBe(2);
    expect(changed.a.picture).not.toBe(changed.b.picture);

    const between = { ...changed, a: before.a };
    for (const [shortcut, expected] of [[UNDO, between], [UNDO, before], [REDO, between], [REDO, changed]] as const) {
      await a.keyboard.press(shortcut);
      await expect.poll(read).toEqual(expected);
      await a.waitForTimeout(2_000);
      expect(read()).toEqual(expected);
      // The other device shows the pictures: this one has the figures open, and draws them instead.
      for (const id of ["a", "b"] as const) await expectPictureShown(b, id, expected[id].picture!);
    }
  }, { version: 1, shapes, assets });
});

// MISS.md R21 (7), review of #574: keeping this device's version as a copy stops input in every window and
// waits until each says the edits it took were saved. A shape moved just before waited 250ms for the figure
// layer's save, which no window waited for: the copy was made without the move, and the switch replaced the
// document it waited in. Only that save is delayed here, so the switch surely starts while it waits.
test("a shape moved just before the material follows the server's version is in the copy", async () => {
  await withTwoDevices(async (a) => {
    await grabShapeFromBody(a, a.locator(`.overlay-shape[data-overlay-shape-id="${RECT.id}"]`).first());
    await expect(a.locator(`.overlay-canvas-editor .overlay-shape.selected[data-overlay-shape-id="${RECT.id}"]`)).toBeVisible();
    await a.evaluate(() => {
      const wait = window.setTimeout;
      window.setTimeout = ((handler: TimerHandler, timeout?: number, ...rest: unknown[]) =>
        wait(handler, timeout === 250 ? 120_000 : timeout, ...rest)) as typeof window.setTimeout;
    });
    for (let step = 0; step < 6; step += 1) await a.keyboard.press("Shift+ArrowRight");
    const copy = await a.evaluate(async (title) => {
      const collaboration = window.desktopAPI!.collaboration!;
      const [session] = (await collaboration.info()).sessions;
      return collaboration.keepCopyAndFollowServer!(session.binding.localFileId, title);
    }, "図形を動かした教材のコピー");
    const copied = await a.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), copy.fileId);
    expect(copied?.pageLayout?.overlay?.overlaySnapshot?.shapes.find((shape) => shape.id === RECT.id)?.x).toBe(RECT.x + 60);
  });
});
