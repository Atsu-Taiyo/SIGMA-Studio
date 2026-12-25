import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import * as Y from "yjs";
import { createBlankDocument } from "@/lib/blank-document";
import { getDefaultPageLayout, type OverlayShape, type SigmaDocument } from "@/features/document";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { fromBase64, toBase64 } from "@/features/collaboration/model/protocol";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { SharedDocumentJournal } from "../../electron/collaboration/journal";
import { CatalogCache } from "../../electron/collaboration/catalog-cache";
import { handleSessionPrompts } from "./session-prompts";

/**
 * 図形がまだ 1 つもない共有教材に、2 台が同時に最初の図形を入れると、片方の図形が画面からもサーバーの
 * 教材からも消えていた。どちらの端末も図形の入れ物 (ページの図形の層) を新しく作り、片方の入れ物だけが
 * 残るため、もう片方の入れ物に並んでいた図形が置き場所を失う (MISS.md R34)。図形の中身は教材に残って
 * いるので、次に誰かが書き込むとき、置き場所を失った図形を今の入れ物に置き直す。どちらの端末が
 * 自分の最初の図形を「元に戻す」「やり直す」でも、効くのはその図形だけで、相手の図形とその前の本文の
 * 編集は残る。
 *
 * 偽サーバーは本物と同じく、受け取った更新をほかの端末の接続へ流す (R5)。「同時」は、受け取った更新を
 * ほかの端末へ流すのを止めておき、両方の書き込みがサーバーに届いてからまとめて流して作る。
 */
const ROOT = path.resolve(__dirname, "../..");
const SHARED_ID = "81818181-8181-4181-8181-818181818181";
const NODE_ID = "38383838-3838-4838-8838-383838383838";
const ACTORS = ["48484848-4848-4848-8848-484848484848", "58585858-5858-4858-8858-585858585858"] as const;
const DOCUMENT: SigmaDocument = {
  ...createBlankDocument("最初の図形を2台で同時に入れる教材"),
  content: [{ type: "paragraph", id: "p_body", children: [{ type: "text", text: "本文" }] }],
  pageLayout: getDefaultPageLayout(),
};
const LINE_END = process.platform === "darwin" ? "Meta+ArrowRight" : "End";

interface Relay {
  endpoint: string;
  remote: SharedDocument;
  /** Open sockets, one per device. */
  connected(): number;
  /** Updates the server accepted from this device. */
  accepted(actorId: string): number;
  /** Stops passing updates on to the other device, as if they were still on the way. */
  hold(): void;
  /**
   * Passes on everything held, each device's writes as one update (as after a slow link). Passed one
   * by one, a device can react between a shape and its anchor written just after it, and write
   * the anchor itself, which would repair the lost shape before the test does.
   */
  release(): void;
  close(): Promise<void>;
}

function startRelay(): Promise<Relay> {
  const remote = new SharedDocument();
  let sequence = 0;
  let holding = false;
  const held: Array<{ sender?: string; update: string; identity: { actorId: string; operationId: string; kind: string } }> = [];
  const accepted = new Map<string, number>();
  const owners = new Map<WebSocket, string | undefined>();
  const pass = ({ sender, update, identity }: (typeof held)[number]) => {
    for (const [client, owner] of owners)
      if (owner !== sender && client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ type: "update", update, identity }));
  };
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
    const body = bytes.length ? JSON.parse(bytes.toString()) : {};
    const action = request.url.slice(prefix.length + 1);
    if (action === "sync" && body.vector) {
      json({ update: toBase64(remote.difference(fromBase64(body.vector))), role: "editor", epoch: 1, protocol: 1 });
    } else if (action === "updates" && Array.isArray(body.operations)) {
      const actorId = actorOf(request.headers);
      json({ acks: body.operations.map((operation: { operationId: string; update: string; kind?: string }) => {
        remote.applyUpdate(fromBase64(operation.update));
        accepted.set(actorId, (accepted.get(actorId) ?? 0) + 1);
        const write = {
          sender: request.headers.authorization, update: operation.update,
          identity: { actorId, operationId: operation.operationId, kind: operation.kind ?? "manual" },
        };
        if (holding) held.push(write);
        else pass(write);
        return { operationId: operation.operationId, seq: ++sequence };
      }) });
    } else if (action === "snapshot" && request.method === "GET") {
      json({ state: toBase64(remote.snapshot()), role: "editor", epoch: 1, protocol: 1 });
    } else if (action === "backups" && request.method === "GET") {
      json([]);
    } else if (action === "members" && request.method === "GET") {
      json(ACTORS.map((userId, index) => ({ user_id: userId, role: "editor", email: `device${index}@example.test` })));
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
      connected: () => [...owners.keys()].filter((client) => client.readyState === WebSocket.OPEN).length,
      accepted: (actorId) => accepted.get(actorId) ?? 0,
      hold: () => { holding = true; },
      release: () => {
        holding = false;
        const writes = held.splice(0);
        for (const sender of new Set(writes.map((write) => write.sender))) {
          const own = writes.filter((write) => write.sender === sender);
          pass({
            sender, identity: own[own.length - 1].identity,
            update: toBase64(Y.mergeUpdates(own.map((write) => fromBase64(write.update)))),
          });
        }
      },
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

/**
 * The clients the server has in the record of those that repair (MISS.md R34). Only a write that
 * makes a figure layer adds one, not opening the material or typing in it.
 */
function serverRecord(relay: Relay): string[] {
  return Object.keys(relay.remote.doc.getMap("repairingClients").toJSON()).sort();
}

function serverBody(relay: Relay): string {
  return JSON.stringify(relay.remote.project().content);
}

/** The ids of the shapes this device draws on the page. */
function shownShapes(page: Page): Promise<string[]> {
  return page.evaluate(() => [...new Set([...document.querySelectorAll(".overlay-shape[data-overlay-shape-id]")]
    .map((element) => element.getAttribute("data-overlay-shape-id")!))].sort());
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
  await device.app!.close();
  device.app = undefined;
  return { ...seeded, encrypted };
}

/** Binds this device's copy to the shared material, as after sharing it and syncing once. */
async function bind(device: Device, seeded: Awaited<ReturnType<typeof seed>>, remote: SharedDocument) {
  const directory = path.join(device.profile, "collaboration-v1");
  await SharedDocumentJournal.create(path.join(directory, "documents", SHARED_ID), {
    sharedDocumentId: SHARED_ID, epoch: 1, protocol: 1, localFileId: seeded.fileId, docId: seeded.document.docId,
  }, remote);
  await writeFile(path.join(directory, "registry.json"), JSON.stringify({ version: 1, files: {
    [seeded.fileId]: { sharedDocumentId: SHARED_ID, actorId: device.actorId, role: "editor", operationId: crypto.randomUUID(), initialized: true },
  } }));
  await writeFile(path.join(directory, "auth.enc"), seeded.encrypted, { mode: 0o600 });
  const cache = await CatalogCache.open(directory, device.actorId);
  cache.data.nodes[NODE_ID] = {
    id: NODE_ID as never, kind: "document", parentId: null, ownerId: ACTORS[0], createdBy: ACTORS[0],
    name: seeded.document.metadata.title, sharedDocumentId: SHARED_ID as never, state: "active", isShareRoot: true,
    role: "editor", titleVersion: 1, revision: 1,
    capabilities: { read: true, editDocument: true, createChildren: false, rename: true, move: true, deleteDescendants: true,
      invite: true, manageEditorViewer: true, appointAdmin: true, stopRootShare: true, deleteRootShare: true,
      restoreDocument: true, startHierarchyShare: false },
  };
  cache.data.mappings[NODE_ID] = { nodeId: NODE_ID as never, local: { kind: "document", fileId: seeded.fileId },
    workspaceId: seeded.workspaceId, bodyCached: true, docId: seeded.document.docId };
  cache.data.workspaceState = { openFileIds: [seeded.fileId], activeFileId: seeded.fileId };
  await cache.save();
}

/**
 * Two devices with the shared material open and connected. `prepare` may change the server's copy
 * before the devices take it.
 */
async function withTwoDevices(
  run: (pages: [Page, Page], relay: Relay, devices: Device[]) => Promise<void>,
  prepare?: (relay: Relay) => void,
) {
  test.setTimeout(300_000);
  const relay = await startRelay();
  const devices: Device[] = await Promise.all(ACTORS.map(async (actorId) => ({
    actorId, profile: await mkdtemp(path.join(tmpdir(), "sigma-shared-first-shape-")),
  })));
  try {
    const seeded = await Promise.all(devices.map((device) => seed(device, relay.endpoint)));
    relay.remote.initialize(JSON.parse(JSON.stringify(seeded[0].document)) as ObjectValue, { sharedDocumentId: SHARED_ID, epoch: 1 });
    prepare?.(relay);
    await Promise.all(devices.map((device, index) => bind(device, seeded[index], relay.remote)));
    const pages = await Promise.all(devices.map((device) => launch(device, relay.endpoint))) as [Page, Page];
    for (const page of pages) {
      await expect(page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first()).toHaveText("本文");
      await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    }
    await expect.poll(() => relay.connected(), { timeout: 30_000 }).toBe(2);
    await run(pages, relay, devices);
  } finally {
    await Promise.all(devices.map((device) => device.app?.close().catch(() => {})));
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

/** Draws a rectangle from the gallery at (x, y) of the page and goes back to the body. */
async function drawRectangle(page: Page, at: { x: number; y: number }) {
  await page.getByRole("button", { name: "図形", exact: true }).first().click();
  await page.getByRole("menuitem", { name: "四角形", exact: true }).click();
  const canvas = (await page.locator(".overlay-canvas-editor").first().boundingBox())!;
  await drag(page, { x: canvas.x + at.x, y: canvas.y + at.y }, { x: canvas.x + at.x + 140, y: canvas.y + at.y + 80 });
  await backToBody(page);
}

/** Clicks the end of the body text, which also leaves the figure layer (it covers the body while editing). */
async function backToBody(page: Page) {
  const body = (await page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first().boundingBox())!;
  await page.mouse.click(body.x + body.width - 8, body.y + body.height / 2);
  await expect(page.locator(".page-mode").first()).toHaveAttribute("data-overlay-editing", "false");
}

/** Types at the end of the body text. */
async function typeInBody(page: Page, text: string) {
  await backToBody(page);
  await page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first().click();
  await page.keyboard.press(LINE_END);
  await page.keyboard.type(text);
}

/** Waits until the server has taken this device's write and the device has nothing left to send. */
async function sent(page: Page, relay: Relay, actorId: string, before: number) {
  await expect.poll(() => relay.accepted(actorId), { timeout: 30_000 }).toBeGreaterThan(before);
  await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
}

test("a shape lost when two devices drew the first shapes at once comes back with the next edit", async () => {
  await withTwoDevices(async ([a, b], relay) => {
    // 2 台が、相手の図形がまだ届かないうちに、白紙のページへ最初の四角形を描く。
    relay.hold();
    let before = relay.accepted(ACTORS[0]);
    await drawRectangle(a, { x: 80, y: 720 });
    await sent(a, relay, ACTORS[0], before);
    before = relay.accepted(ACTORS[1]);
    await drawRectangle(b, { x: 360, y: 720 });
    await sent(b, relay, ACTORS[1], before);
    relay.release();
    // 入れ物は片方しか残らないので、四角形は 1 つしか見えない (直す前は、このまま戻らなかった)。
    await expect.poll(() => serverShapes(relay).length).toBe(1);
    for (const page of [a, b]) await expect.poll(() => shownShapes(page), { timeout: 30_000 }).toHaveLength(1);

    // どちらかが本文を書き換えると、置き場所を失った四角形が戻る。両方の画面とサーバーで 2 つずつ。
    await typeInBody(a, "を直す");
    await expect.poll(() => serverBody(relay), { timeout: 30_000 }).toContain("本文を直す");
    await expect.poll(() => serverShapes(relay).map((shape) => shape.type), { timeout: 30_000 }).toEqual(["geo", "geo"]);
    const ids = serverShapes(relay).map((shape) => shape.id).sort();
    for (const page of [a, b]) await expect.poll(() => shownShapes(page), { timeout: 30_000 }).toEqual(ids);
    // Each device made a figure layer: one record each.
    expect(serverRecord(relay)).toHaveLength(2);
  });
});

/** What each device writes in the body before its first shape. */
const MARKS = ["甲", "乙"] as const;

/**
 * Each device writes in the body, then both draw the first shape on the blank page before either
 * sees the other's: each has its edit and then its shape in its undo history, and only one device's
 * figure layer stays. Returns that device and its shape.
 */
async function editThenFirstShapes(pages: [Page, Page], relay: Relay) {
  relay.hold();
  for (const index of [0, 1]) {
    const before = relay.accepted(ACTORS[index]);
    await typeInBody(pages[index], MARKS[index]);
    await sent(pages[index], relay, ACTORS[index], before);
  }
  let before = relay.accepted(ACTORS[0]);
  await drawRectangle(pages[0], { x: 80, y: 720 });
  await sent(pages[0], relay, ACTORS[0], before);
  // The other device has not drawn yet, so this is the first device's own shape. (A device takes the
  // other's writes with the sync after its own, so the later device's screen cannot tell.)
  const [first] = await shownShapes(pages[0]);
  before = relay.accepted(ACTORS[1]);
  await drawRectangle(pages[1], { x: 360, y: 720 });
  await sent(pages[1], relay, ACTORS[1], before);
  relay.release();
  await expect.poll(() => serverShapes(relay).length, { timeout: 30_000 }).toBe(1);
  const kept = serverShapes(relay)[0].id;
  for (const page of pages) await expect.poll(() => shownShapes(page), { timeout: 30_000 }).toEqual([kept]);
  return { stayed: kept === first ? 0 : 1, kept };
}

/** Presses the toolbar's undo or redo and waits until the server has it. */
async function pressHistory(page: Page, relay: Relay, actorId: string, name: "元に戻す" | "やり直す") {
  const before = relay.accepted(actorId);
  await page.locator(".editor-menubar").getByRole("button", { name, exact: true }).click();
  await sent(page, relay, actorId, before);
}

const serverShapeIds = (relay: Relay) => serverShapes(relay).map((shape) => shape.id).sort();

for (const side of ["stayed", "was not kept"] as const) {
  for (const when of ["before", "after"] as const) {
    test(`undo and redo on the device whose figure layer ${side}, ${when} the lost shape is put back, take back only its own shape`, async () => {
      await withTwoDevices(async (pages, relay) => {
        const { stayed, kept } = await editThenFirstShapes(pages, relay);
        const self = side === "stayed" ? stayed : 1 - stayed;
        const other = 1 - self;
        const marks = [...MARKS] as string[];
        if (when === "after") {
          // The other device's edit puts the lost shape back: 2 shapes on both screens and the server.
          const before = relay.accepted(ACTORS[other]);
          await typeInBody(pages[other], "丙");
          await sent(pages[other], relay, ACTORS[other], before);
          marks.push("丙");
          await expect.poll(() => serverShapes(relay).length, { timeout: 30_000 }).toBe(2);
          for (const page of pages) await expect.poll(async () => (await shownShapes(page)).length, { timeout: 30_000 }).toBe(2);
        }

        // 元に戻す: only this device's shape goes. The other device's shape stays (or comes back, if it
        // had lost its place), and so does the body edit this device made before its shape. Before the
        // fix, the device whose layer was not kept kept its shape (or showed it) and lost its edit.
        await pressHistory(pages[self], relay, ACTORS[self], "元に戻す");
        await expect.poll(() => {
          const ids = serverShapeIds(relay);
          return ids.length === 1 && (self === stayed ? ids[0] !== kept : ids[0] === kept);
        }, { timeout: 30_000 }).toBe(true);
        const [remaining] = serverShapeIds(relay);
        for (const page of pages) await expect.poll(() => shownShapes(page), { timeout: 30_000 }).toEqual([remaining]);
        for (const mark of marks) expect(serverBody(relay)).toContain(mark);

        // やり直す: the shape comes back on both screens and the server, and the body stays.
        await pressHistory(pages[self], relay, ACTORS[self], "やり直す");
        await expect.poll(() => serverShapeIds(relay).length, { timeout: 30_000 }).toBe(2);
        const both = serverShapeIds(relay);
        expect(both).toContain(remaining);
        if (self === stayed) expect(both).toContain(kept);
        for (const page of pages) await expect.poll(() => shownShapes(page), { timeout: 30_000 }).toEqual(both);
        for (const mark of marks) expect(serverBody(relay)).toContain(mark);

        // The other device's next edit leaves both shapes where they are.
        const before = relay.accepted(ACTORS[other]);
        await typeInBody(pages[other], "丁");
        await sent(pages[other], relay, ACTORS[other], before);
        await expect.poll(() => serverBody(relay), { timeout: 30_000 }).toContain("丁");
        expect(serverShapeIds(relay)).toEqual(both);
        for (const page of pages) await expect.poll(() => shownShapes(page), { timeout: 30_000 }).toEqual(both);
        // Undo and redo add no record: still one for each device that made a figure layer.
        expect(serverRecord(relay)).toHaveLength(2);
      });
    });
  }
}

test("two devices that bring back a lost shape at the same time show it once", async () => {
  await withTwoDevices(async ([a, b], relay, devices) => {
    // 2 台が、相手の書き込みがまだ届かないうちに、それぞれ本文を書き換える (開いたときの書き込みも
    // 相手へはまだ届いていない)。どちらも置き場所を失った from_b を置き直す。
    let before = relay.accepted(ACTORS[0]);
    await typeInBody(a, "A");
    await sent(a, relay, ACTORS[0], before);
    before = relay.accepted(ACTORS[1]);
    await typeInBody(b, "B");
    await sent(b, relay, ACTORS[1], before);
    relay.release();

    // 置き直しどうしがぶつからず、from_b は 1 つだけ戻る。両方の本文の書き換えも残る。
    await expect.poll(() => serverShapes(relay).map((shape) => shape.id).sort(), { timeout: 30_000 }).toEqual(["from_a", "from_b"]);
    await expect.poll(() => serverBody(relay), { timeout: 30_000 }).toMatch(/本文(AB|BA)/);
    for (const page of [a, b]) await expect.poll(() => shownShapes(page), { timeout: 30_000 }).toEqual(["from_a", "from_b"]);
    // 置き直した位置は、図形を入れたときのまま。
    expect(serverShapes(relay).find((shape) => shape.id === "from_b")).toMatchObject({ x: 360, y: 720 });

    // 開き直しても同じ。
    await devices[1].app!.close();
    devices[1].app = undefined;
    const reopened = await launch(devices[1], relay.endpoint);
    await expect(reopened.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first()).toHaveText(/本文(AB|BA)/, { timeout: 30_000 });
    await expect.poll(() => shownShapes(reopened), { timeout: 30_000 }).toEqual(["from_a", "from_b"]);
    // Opening, repairing and typing add no record: only the two writers that made a figure layer.
    before = relay.accepted(ACTORS[1]);
    await typeInBody(reopened, "C");
    await sent(reopened, relay, ACTORS[1], before);
    await expect.poll(() => serverBody(relay), { timeout: 30_000 }).toMatch(/本文(AB|BA)C/);
    expect(serverRecord(relay)).toEqual(["1", String(0xfffffffe)]);
  }, (relay) => {
    // 前の版で、白紙のページへ 2 台が同時に最初の図形を入れ、from_b が置き場所を失ったままの教材。
    const rectangle = (id: string, x: number): OverlayShape => ({
      id, type: "geo", x, y: 720, rotation: 0,
      props: { w: 140, h: 80, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" },
    } as OverlayShape);
    const replicas = [new SharedDocument(relay.remote.snapshot()), new SharedDocument(relay.remote.snapshot())];
    replicas[0].doc.clientID = 0xfffffffe;
    replicas[1].doc.clientID = 1;
    replicas.forEach((replica, index) => {
      const before = replica.project();
      const after = structuredClone(before) as unknown as SigmaDocument;
      after.pageLayout = { ...after.pageLayout!, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [rectangle(index ? "from_b" : "from_a", index ? 360 : 80)] } } };
      replica.change(before, after as unknown as ObjectValue);
    });
    for (const replica of replicas) {
      relay.remote.applyUpdate(replica.snapshot());
      replica.destroy();
    }
    expect(serverShapes(relay).map((shape) => shape.id)).toEqual(["from_a"]);
    // 開いたときの書き込みから、相手へはまだ流さない。
    relay.hold();
  });
});
