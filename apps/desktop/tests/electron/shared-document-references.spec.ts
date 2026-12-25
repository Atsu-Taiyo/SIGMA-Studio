import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { createBlankDocument } from "@/lib/blank-document";
import { updateBlockInDocument } from "@/lib/document-tree";
import { getDefaultPageLayout, type SigmaDocument } from "@/features/document";
import { assertReadPreconditions } from "@/features/collaboration/model/approval";
import type { CatalogNode, CatalogNodeId, SharedDocumentId } from "@/features/collaboration/model/catalog";
import { fromBase64, toBase64 } from "@/features/collaboration/model/protocol";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { CatalogCache } from "../../electron/collaboration/catalog-cache";
import { handleSessionPrompts } from "./session-prompts";

/**
 * `@` references between shared materials. A reference used to name the file of the device that wrote it, so it
 * opened nowhere else, and a click on one that did not open said nothing.
 *
 * Two apps run at once, as two people on two devices, against one loopback sharing server. Like the real one it
 * refuses an edit that leaves one `id` in two places (a reference's id counts), gives each account only the
 * materials shared with it, and passes every accepted edit to the open connections.
 */
const ROOT = path.resolve(__dirname, "../..");
const MAC = process.platform === "darwin";
const LINE_START = MAC ? "Meta+ArrowLeft" : "Home", LINE_END = MAC ? "Meta+ArrowRight" : "End";
const PROOF = "鉄則1の教材", ANSWER = "解説1の教材", SECRET = "まだ見せていない教材", UNREAD = "まだ開いていない教材";

interface Run { type: string; text: string; marks?: string[]; reference?: { kind: string; id: string } }
const text = (value: string): Run => ({ type: "text", text: value });
const link = (value: string, id: string): Run => ({ ...text(value), reference: { kind: "document", id } });

class SharingServer {
  readonly nodes = new Map<string, CatalogNode>();
  readonly documents = new Map<string, SharedDocument>();
  /** Which account may see which material. */
  readonly access = new Map<string, Set<string>>();
  readonly refused: string[] = [];
  /** Answers nothing useful and drops the connections, as a network that went away. */
  down = false;
  /** The next edits wait until this many people have sent theirs, so that nobody's app knows of another's. */
  meeting = 0;
  endpoint = "";
  private revision = 1;
  private sequence = 0;
  private readonly server = createServer((request, response) => void this.answer(request, response));
  private readonly sockets = new WebSocketServer({ noServer: true });
  private readonly rooms = new Map<WebSocket, string>();
  private readonly waiting = new Map<string, () => void>();

  add(name: string, content: SigmaDocument["content"]): CatalogNode {
    const node = {
      id: randomUUID() as CatalogNodeId, kind: "document", parentId: null, ownerId: randomUUID(), createdBy: randomUUID(), name,
      sharedDocumentId: randomUUID() as SharedDocumentId, state: "active", isShareRoot: true, role: "editor", titleVersion: 1, revision: ++this.revision,
      capabilities: { read: true, editDocument: true, createChildren: false, rename: true, move: true, deleteDescendants: true, invite: false, manageEditorViewer: false,
        appointAdmin: false, stopRootShare: false, deleteRootShare: false, restoreDocument: false, startHierarchyShare: false },
    } satisfies CatalogNode;
    this.nodes.set(node.id, node);
    this.fill(node, content);
    return node;
  }
  /** The materials refer to each other, so their numbers come before their text. */
  fill(node: CatalogNode, content: SigmaDocument["content"]): void {
    const document = new SharedDocument();
    document.initialize(JSON.parse(JSON.stringify({ ...createBlankDocument(node.name), content, pageLayout: getDefaultPageLayout() })) as ObjectValue, { sharedDocumentId: node.sharedDocumentId!, epoch: 1 });
    this.documents.get(node.sharedDocumentId!)?.destroy();
    this.documents.set(node.sharedDocumentId!, document);
  }
  share(node: CatalogNode, ...accounts: string[]): void {
    node.revision = ++this.revision;
    for (const account of accounts) this.access.set(account, (this.access.get(account) ?? new Set()).add(node.id));
  }
  project(node: CatalogNode): SigmaDocument {
    return JSON.parse(JSON.stringify(this.documents.get(node.sharedDocumentId!)!.project())) as SigmaDocument;
  }
  disconnect(): void {
    this.down = true;
    for (const socket of this.sockets.clients) socket.terminate();
  }
  async listen(): Promise<void> {
    this.server.on("upgrade", (request, socket, head) => {
      const id = /^\/documents\/([0-9a-f-]{36})\/socket/.exec(request.url ?? "")?.[1];
      if (!id || this.down) { socket.destroy(); return; }
      this.sockets.handleUpgrade(request, socket, head, (client) => {
        this.rooms.set(client, id);
        client.send(JSON.stringify({ type: "ready", clientId: randomUUID(), role: "editor", epoch: 1, protocol: 1 }));
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("FIXTURE_PORT_REQUIRED");
    this.endpoint = `http://127.0.0.1:${address.port}`;
  }
  async close(): Promise<void> {
    this.disconnect();
    await new Promise<void>((resolve) => this.sockets.close(() => resolve()));
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    for (const document of this.documents.values()) document.destroy();
  }
  private async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const json = (value: unknown, status = 200) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    if (this.down) { json({ error: "FIXTURE_OFFLINE" }, 503); return; }
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    const account = String(request.headers.authorization).replace("Bearer ", "");
    const visible = this.access.get(account) ?? new Set();
    if (request.url === "/catalog/capabilities") { json({ hierarchySharingEnabled: true, canStartDocumentShare: true, documentShareSource: "entitlement", canStartHierarchyShare: true, hierarchyShareSource: "entitlement" }); return; }
    if (request.url === "/catalog/delta") {
      const gone = ((body.knownIds ?? []) as string[]).filter((id) => !visible.has(id));
      json({ revision: this.revision, nodes: [...this.nodes.values()].filter(({ id }) => visible.has(id)), tombstones: gone.map((id) => ({ id, deleted: true, revision: this.revision })) });
      return;
    }
    const [, id, action] = /^\/documents\/([0-9a-f-]{36})\/([a-z]+)/.exec(request.url ?? "") ?? [];
    const node = [...this.nodes.values()].find(({ sharedDocumentId }) => sharedDocumentId === id);
    if (!node || !visible.has(node.id)) { json({ error: "FORBIDDEN" }, 403); return; }
    const document = this.documents.get(id)!;
    if (action === "snapshot") json({ state: toBase64(document.snapshot()), role: "editor", epoch: 1, protocol: 1 });
    else if (action === "sync") json({ update: toBase64(document.difference(fromBase64(body.vector))), role: "editor", epoch: 1, protocol: 1 });
    else if (action === "members" || action === "backups") json([]);
    else if (action === "updates") {
      if (this.meeting > 0) await new Promise<void>((resolve) => {
        this.waiting.set(account, resolve);
        if (this.waiting.size < this.meeting) return;
        this.meeting = 0;
        this.waiting.forEach((goOn) => goOn());
      });
      const operations = (body.operations as { operationId: string; update: string; kind: string }[]).map((operation) => ({ ...operation, bytes: fromBase64(operation.update) }));
      // As the real one: the batch counts by what it ends with, and only then operation by operation.
      const whole = new SharedDocument(document.snapshot());
      let accepted = true;
      try { for (const { bytes } of operations) whole.applyUpdate(bytes); whole.project(); } catch { accepted = false; } finally { whole.destroy(); }
      for (const { operationId, update, bytes } of operations) {
        if (!accepted) {
          try { document.prepareUpdate(bytes, () => {}).destroy(); } catch (error) {
            this.refused.push(String(error));
            json({ error: "INVALID_REQUEST", reason: "DUPLICATE_ID", operationId }, 400);
            return;
          }
        }
        this.accept(id, update, { actorId: account, operationId, kind: "manual" });
      }
      json({ acks: operations.map(({ operationId }) => ({ operationId, seq: this.sequence })) });
    } else if (action === "approve") {
      // As the real one: it writes the drafts into its own document, and refuses what repeats an `id`.
      const next = new SharedDocument(document.snapshot());
      try {
        const before = next.project();
        await assertReadPreconditions(before, body.preconditions);
        const operations = (body.drafts as { operations: { operation: string; targetId: string; replacementBlock: SigmaDocument["content"][number] }[] }[]).flatMap((draft) => draft.operations);
        if (operations.some(({ operation }) => operation !== "replace")) throw new Error("FIXTURE_UNEXPECTED_OPERATION");
        const after = operations.reduce((current, { targetId, replacementBlock }) => updateBlockInDocument(current, targetId, () => replacementBlock as never), structuredClone(before) as unknown as SigmaDocument);
        next.change(before, JSON.parse(JSON.stringify(after)) as ObjectValue);
        const update = toBase64(next.difference(document.vector()));
        this.accept(id, update, { actorId: account, operationId: body.operationId, kind: "ai" });
        json({ update, operationId: body.operationId, seq: this.sequence });
      } catch (error) {
        this.refused.push(String(error));
        json({ error: "INVALID_REQUEST", reason: "DUPLICATE_ID", operationId: body.operationId }, 400);
      } finally { next.destroy(); }
    } else json({ error: "NOT_FOUND" }, 404);
  }
  private accept(id: string, update: string, identity: { actorId: string; operationId: string; kind: string }): void {
    this.documents.get(id)!.applyUpdate(fromBase64(update));
    this.sequence++;
    for (const [socket, room] of this.rooms) if (room === id && socket.readyState === 1) socket.send(JSON.stringify({ type: "update", update, seq: this.sequence, identity }));
  }
}

/** One person's app on one device: its own profile and its own account. */
class Device {
  readonly account = randomUUID();
  page!: Page;
  readonly errors: string[] = [];
  private app?: ElectronApplication;
  private profile = "";
  constructor(private readonly server: SharingServer, private readonly name: string) {}

  async launch(): Promise<Page> {
    this.profile ||= await mkdtemp(path.join(tmpdir(), `sigma-shared-references-${this.name}-`));
    const env: Record<string, string> = {
      ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
      NODE_ENV: "development", SIGMA_STUDIO_USER_DATA_DIR: this.profile,
      SIGMA_COLLABORATION_URL: this.server.endpoint, SIGMA_SUPABASE_URL: this.server.endpoint, SIGMA_SUPABASE_ANON_KEY: "sb_publishable_fixture",
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.SIGMA_STUDIO_DEV_SERVER_URL;
    if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
    const nativeKeyring = process.platform === "linux" ? { executablePath: createRequire(path.join(ROOT, "package.json"))("electron") as string } : {};
    this.app = await electron.launch({ ...nativeKeyring, args: [ROOT], cwd: ROOT, env });
    this.page = await this.app.firstWindow();
    this.page.on("pageerror", (error) => this.errors.push(error.message));
    await handleSessionPrompts(this.page);
    await this.page.waitForFunction(() => Boolean(window.desktopAPI?.collaboration));
    await expect(this.page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await (await this.app.browserWindow(this.page)).evaluate((win) => win.setContentSize(1400, 1000));
    return this.page;
  }
  /** Writes a material of this device's own and opens it, signed out. */
  async openOwn(title: string, content: SigmaDocument["content"]): Promise<void> {
    await this.page.evaluate(async (input) => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      const api = window.desktopAPI!.storage;
      const created = await api.createFileFromDocument({ document: input });
      await api.saveWorkspace({ openFileIds: [created.file.fileId], activeFileId: created.file.fileId });
    }, { ...createBlankDocument(title), content, pageLayout: getDefaultPageLayout() } satisfies SigmaDocument);
    await this.restart();
  }
  /** Signs in and starts with one shared material open. */
  async signIn(node: CatalogNode): Promise<void> {
    const encrypted = await this.app!.evaluate(({ safeStorage }, tokens) => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("SECURE_STORAGE_REQUIRED");
      return safeStorage.encryptString(JSON.stringify(tokens)).toString("base64");
    }, { access_token: this.account, refresh_token: "fixture", expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, user: { id: this.account } });
    await this.quit();
    const directory = path.join(this.profile, "collaboration-v1");
    await writeFile(path.join(directory, "auth.enc"), encrypted, { mode: 0o600 });
    const fileId = `file_${randomUUID()}`;
    const cache = await CatalogCache.open(directory, this.account);
    cache.data.mappings[node.id] = { nodeId: node.id, local: { kind: "document", fileId }, bodyCached: false };
    cache.data.workspaceState = { openFileIds: [fileId], activeFileId: fileId };
    await cache.save();
    await this.launch();
  }
  /** An AI of this person's, on the app's own MCP server. */
  async connectAi(): Promise<Client> {
    const client = new Client({ name: "shared-references", version: "1" });
    await client.connect(new StdioClientTransport({
      command: await this.app!.evaluate(() => process.execPath),
      args: [path.join(ROOT, "dist-electron/sigma-doc-mcp-server.cjs")],
      env: { PATH: process.env.PATH ?? "", HOME: homedir(), ELECTRON_RUN_AS_NODE: "1", SIGMA_STUDIO_USER_DATA_DIR: this.profile },
      stderr: "pipe",
    }));
    return client;
  }
  async restart(): Promise<void> { await this.quit(); await this.launch(); }
  async quit(): Promise<void> { const app = this.app; this.app = undefined; await app?.close().catch(() => {}); }
  async remove(): Promise<void> {
    await this.quit();
    if (this.profile) await rm(this.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }

  block(id: string) { return this.page.locator(`.text-flow-editor [data-sigma-doc-id="${id}"]`).first(); }
  reference(shown: string) { return this.page.locator(".text-flow-editor .document-reference", { hasText: shown }).first(); }
  tab(title: string) { return this.page.getByRole("tab", { name: new RegExp(title) }); }
  saved() { return expect(this.page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 }); }
  async expectFailure(reason: string, words: string): Promise<void> {
    const notice = this.page.locator("[data-reference-failure]"), dialog = notice.getByRole("dialog", { name: "参照先を開けませんでした" });
    await expect(notice).toHaveAttribute("data-reference-failure", reason, { timeout: 30_000 });
    await expect(dialog).toContainText(words);
    // Who may not open a material is not told what it is called.
    for (const title of [ANSWER, SECRET]) await expect(dialog).not.toContainText(title);
    await dialog.getByRole("button", { name: "閉じる", exact: true }).last().click();
    await expect(dialog).toHaveCount(0);
  }
  /** Clicks right of a block's text, and waits for the editor to take the caret. */
  async clickEnd(id: string): Promise<void> {
    const box = (await this.block(id).boundingBox())!;
    await this.page.mouse.click(box.x + box.width - 8, box.y + box.height / 2);
    await expect.poll(() => this.block(id).evaluate((element) => element.contains(window.getSelection()!.anchorNode))).toBe(true);
    await this.page.waitForTimeout(300);
  }
  /** Moves the caret with a key. The editor hears of it with the next frame, later than the next key on a busy machine. */
  async move(key: string): Promise<void> {
    await this.page.keyboard.press(key);
    await this.page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve))));
  }
  /** Selects characters of a block with the keyboard. */
  async select(id: string, from: number, to = from): Promise<void> {
    await this.clickEnd(id);
    await this.move(LINE_START);
    for (let index = 0; index < from; index++) await this.move("ArrowRight");
    for (let index = from; index < to; index++) await this.move("Shift+ArrowRight");
    if (to > from) await expect.poll(() => this.page.evaluate(() => window.getSelection()!.toString().length)).toBe(to - from);
  }
}

/** A block's runs as `text`, `**bold**` and `[a reference]`; its references' ids apart. */
const runsOf = (document: SigmaDocument, id: string) => ((document.content.find((block) => block.id === id) as { children?: Run[] } | undefined)?.children ?? []);
const shape = (document: SigmaDocument, id: string) => runsOf(document, id).map((run) => {
  const shown = run.marks?.includes("bold") ? `**${run.text}**` : run.text;
  return run.reference ? `[${shown}]` : shown;
}).join("");
const referenceIds = (document: SigmaDocument) => [...JSON.stringify(document.content).matchAll(/"reference":\{[^}]*"id":"([^"]+)"/g)].map(([, id]) => id);

function expectEachNamed(document: SigmaDocument, count: number, node: CatalogNode): void {
  const ids = referenceIds(document).filter((id) => id.startsWith(`catalog_${node.id}`));
  expect(ids).toHaveLength(count);
  expect(new Set(ids).size).toBe(count);
}

test("shared materials refer to each other, open on another person's device, and say why when they do not", async ({}, testInfo) => {
  test.setTimeout(420_000);
  const server = new SharingServer();
  await server.listen();
  const first = new Device(server, "first"), second = new Device(server, "second");
  try {
    const proof = server.add(PROOF, []), answer = server.add(ANSWER, []), secret = server.add(SECRET, []), unread = server.add(UNREAD, [{ type: "paragraph", id: "p_unread", children: [text("まだ開いていない本文")] }] as SigmaDocument["content"]);
    const note = [{ type: "paragraph", id: "p_note", children: [text("共有していない先: "), link("未公開", `catalog_${secret.id}`)] }, { type: "paragraph", id: "p_old", children: [text("前の端末のファイル: "), link("手元の控え", "file_0f0e0d0c")] }, { type: "paragraph", id: "p_unopened", children: [text("一覧にだけある先: "), link("未読", `catalog_${unread.id}`)] }];
    server.fill(proof, [{ type: "paragraph", id: "p_body", children: [text("これは"), link("解説1", `catalog_${answer.id}#r1`), text("を読む")] }, { type: "paragraph", id: "p_next", children: [text("次の行です")] }, ...note] as SigmaDocument["content"]);
    server.fill(answer, [{ type: "paragraph", id: "p_answer", children: [text("もとは"), link("鉄則1", `catalog_${proof.id}#r1`), text("です")] }] as SigmaDocument["content"]);
    server.share(proof, first.account, second.account);
    server.share(unread, second.account);
    server.share(answer, first.account);

    // Signed out, a material of this device's own names a shared one.
    await second.launch();
    await second.openOwn("手元の教材", [{ type: "paragraph", id: "p_own", children: [text("共有の"), link("鉄則1", `catalog_${proof.id}`)] }] as SigmaDocument["content"]);
    await second.reference("鉄則1").click();
    await second.expectFailure("signInRequired", "サインインが必要です");

    await second.signIn(proof);
    await expect(second.block("p_body")).toContainText("これは解説1を読む", { timeout: 60_000 });
    // It looks like a link on the screen.
    const look = await second.reference("解説1").evaluate((element) => ({ line: getComputedStyle(element).textDecorationLine, own: getComputedStyle(element).color, around: getComputedStyle(element.parentElement!).color }));
    expect(look.line).toBe("underline");
    expect(look.own).not.toBe(look.around);

    // Not shared with this person yet: the reason, without its title, and the open material stays.
    await second.reference("解説1").click();
    await second.expectFailure("noAccess", "このアカウントでは");
    await second.reference("手元の控え").click();
    await second.expectFailure("documentMissing", "この端末");
    await expect(second.block("p_body")).toContainText("これは解説1を読む");
    expect(await second.page.locator("body").innerText()).not.toContain(ANSWER);

    // Shared meanwhile. This device has not listed it, and the click opens it all the same, and back.
    server.share(answer, second.account);
    await second.reference("解説1").click();
    await expect(second.block("p_answer")).toHaveText("もとは鉄則1です", { timeout: 30_000 });
    await expect(second.tab(ANSWER)).toHaveAttribute("aria-selected", "true");
    await second.reference("鉄則1").click();
    await expect(second.block("p_body")).toContainText("これは解説1を読む", { timeout: 30_000 });
    await expect(second.tab(PROOF)).toHaveAttribute("aria-selected", "true");
    await second.page.screenshot({ path: testInfo.outputPath("01-second-device.png") });

    // Without the network: what was opened before opens again; what this device never saw says why not.
    await second.saved();
    server.disconnect();
    await second.reference("解説1").click();
    await expect(second.block("p_answer")).toHaveText("もとは鉄則1です", { timeout: 30_000 });
    await second.reference("鉄則1").click();
    await expect(second.block("p_body")).toContainText("これは解説1を読む", { timeout: 30_000 });
    await second.reference("未公開").click();
    await second.expectFailure("offline", "共有サーバーに接続できない");
    // One this device lists and never opened: the same reason, and it opens once the network is back.
    await second.reference("未読").click();
    await expect(second.page.locator("[data-reference-failure]")).toBeVisible({ timeout: 30_000 });
    await second.page.screenshot({ path: testInfo.outputPath("02-offline.png") });
    await second.expectFailure("offline", "共有サーバーに接続できない");
    await expect(second.block("p_body")).toContainText("これは解説1を読む");
    server.down = false;
    await second.reference("未読").click();
    await expect(second.block("p_unread")).toHaveText("まだ開いていない本文", { timeout: 30_000 });

    // The first person, on their own device, opens the same references by the same numbers.
    await first.launch();
    await first.openOwn("最初の端末の教材", [{ type: "paragraph", id: "p_own", children: [text("本文")] }] as SigmaDocument["content"]);
    await first.signIn(proof);
    await first.reference("解説1").click();
    await expect(first.block("p_answer")).toHaveText("もとは鉄則1です", { timeout: 60_000 });
    await first.reference("鉄則1").click();
    await expect(first.block("p_body")).toContainText("これは解説1を読む", { timeout: 30_000 });
    expect([...first.errors, ...second.errors, ...server.refused]).toEqual([]);
  } finally {
    await first.remove();
    await second.remove();
    await server.close();
  }
});

test("a reference in a shared material survives editing, undo, copying and two people at once", async ({}, testInfo) => {
  test.setTimeout(420_000);
  const server = new SharingServer();
  await server.listen();
  const first = new Device(server, "first"), second = new Device(server, "second");
  try {
    const proof = server.add(PROOF, []), answer = server.add(ANSWER, []);
    server.fill(proof, [
      { type: "paragraph", id: "p_body", children: [text("これは"), link("解説1", `catalog_${answer.id}#r1`), text("を読む")] },
      { type: "paragraph", id: "p_next", children: [text("次の行です")] },
      { type: "paragraph", id: "p_last", children: [text("最後の行です")] },
    ] as SigmaDocument["content"]);
    server.fill(answer, [{ type: "paragraph", id: "p_answer", children: [text("解説の本文")] }] as SigmaDocument["content"]);
    for (const node of [proof, answer]) server.share(node, first.account, second.account);
    const now = () => server.project(proof);
    for (const device of [first, second]) {
      await device.launch();
      await device.openOwn("手元の教材", [{ type: "paragraph", id: "p_own", children: [text("本文")] }] as SigmaDocument["content"]);
      await device.signIn(proof);
      await expect(device.block("p_body")).toContainText("これは解説1を読む", { timeout: 60_000 });
      await device.saved();
    }
    const { page } = first;

    // Bold on two of the three characters, and typing goes on after it.
    await first.select("p_body", 3, 5);
    await page.getByRole("button", { name: "太字", exact: true }).first().click();
    await expect.poll(() => shape(now(), "p_body"), { timeout: 30_000 }).toBe("これは[**解説**][1]を読む");
    expectEachNamed(now(), 2, answer);
    await first.move(LINE_END);
    const ime = await page.context().newCDPSession(page);
    for (const steps of [["こ", "こと"], ["だ"]]) {
      for (const value of steps) await ime.send("Input.imeSetComposition", { text: value, selectionStart: value.length, selectionEnd: value.length });
      await ime.send("Input.insertText", { text: steps.at(-1)! });
    }
    await page.keyboard.type("!");
    await expect.poll(() => shape(now(), "p_body"), { timeout: 30_000 }).toBe("これは[**解説**][1]を読むことだ!");
    await expect(first.block("p_body")).toHaveText("これは解説1を読むことだ!");
    await expect(second.block("p_body")).toHaveText("これは解説1を読むことだ!", { timeout: 30_000 });

    // Undo to the start, and redo to the end.
    for (let step = 0; step < 12 && shape(now(), "p_body") !== "これは[解説1]を読む"; step++) {
      await page.keyboard.press("ControlOrMeta+z");
      await page.waitForTimeout(700);
    }
    expect(shape(now(), "p_body").replace("][", "")).toBe("これは[解説1]を読む");
    for (let step = 0; step < 12 && !shape(now(), "p_body").endsWith("!"); step++) {
      await page.keyboard.press("ControlOrMeta+Shift+z");
      await page.waitForTimeout(700);
    }
    await expect.poll(() => shape(now(), "p_body"), { timeout: 30_000 }).toBe("これは[**解説**][1]を読むことだ!");
    expectEachNamed(now(), 2, answer);

    // A copy of the line, pasted into the same material.
    const copy = async (device: Device, id: string, key: "c" | "x") => {
      await device.clickEnd(id);
      await device.block(id).evaluate((element) => window.getSelection()!.selectAllChildren(element));
      await device.page.waitForTimeout(500);
      await device.page.keyboard.press(`ControlOrMeta+${key}`);
    };
    await copy(first, "p_body", "c");
    await first.select("p_last", 0);
    await first.move(LINE_END);
    await page.keyboard.press("ControlOrMeta+v");
    await expect.poll(() => referenceIds(now()).length, { timeout: 30_000 }).toBe(4);
    expectEachNamed(now(), 4, answer);
    await first.saved();

    // Enter inside a reference: both halves still lead there.
    await first.select("p_body", 4);
    await page.keyboard.press("Enter");
    await expect.poll(() => shape(now(), "p_body"), { timeout: 30_000 }).toBe("これは[**解**]");
    expectEachNamed(now(), 5, answer);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => shape(now(), "p_body").replace("][", "").replaceAll("*", ""), { timeout: 30_000 }).toBe("これは[解説1]を読むことだ!");

    // `@` offers the shared material, writes its number, and the other person's click opens it.
    await first.select("p_next", 0);
    await first.move(LINE_END);
    await page.keyboard.type("@解説1の");
    await expect(page.getByRole("option", { name: new RegExp(ANSWER) })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect.poll(() => shape(now(), "p_next"), { timeout: 30_000 }).toBe(`次の行です[@${ANSWER}] `);
    expect(referenceIds(now()).every((id) => id.startsWith(`catalog_${answer.id}`))).toBe(true);
    await expect(second.block("p_next")).toContainText(`@${ANSWER}`, { timeout: 30_000 });
    await page.screenshot({ path: testInfo.outputPath("02-after-editing.png") });

    // Both cut the same reference while the network is away and put it in different places.
    await Promise.all([first.saved(), second.saved()]);
    const before = referenceIds(now()).length;
    server.disconnect();
    for (const [device, place] of [[first, LINE_START], [second, LINE_END]] as const) {
      await copy(device, "p_next", "x");
      await device.select("p_body", 0);
      await device.move(place);
      await device.page.keyboard.press("ControlOrMeta+v");
      await expect(device.block("p_body")).toContainText(`@${ANSWER}`);
    }
    expect(referenceIds(now())).toHaveLength(before);
    expect(server.refused).toEqual([]);
    server.meeting = 2;
    server.down = false;
    for (const device of [first, second]) await device.page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => referenceIds(now()).length, { timeout: 90_000 }).toBe(before + 1);
    expectEachNamed(now(), before + 1, answer);
    const body = runsOf(now(), "p_body").map((run) => run.text).join("");
    expect(body.split(`@${ANSWER}`)).toHaveLength(3);
    for (const device of [first, second]) {
      await expect(device.block("p_body")).toHaveText(body, { timeout: 60_000 });
      await device.saved();
    }
    // The server takes one of the two, and the other once its app has told the references apart (MISS.md R37).
    expect(server.refused.splice(0)).toEqual(["Error: DUPLICATE_ID"]);
    await second.page.screenshot({ path: testInfo.outputPath("03-two-people.png") });

    // Started again, both devices show the same material, and every reference in it opens.
    for (const device of [first, second]) {
      await device.restart();
      await expect(device.block("p_body")).toHaveText(body, { timeout: 60_000 });
      const count = await device.page.locator(".text-flow-editor .document-reference").count();
      expect(count).toBeGreaterThanOrEqual(before + 1);
      for (let index = 0; index < count; index++) {
        await device.page.locator(".text-flow-editor .document-reference").nth(index).click();
        await expect(device.block("p_answer")).toHaveText("解説の本文", { timeout: 30_000 });
        await device.tab(PROOF).click();
        await expect(device.block("p_body")).toHaveText(body, { timeout: 30_000 });
      }
    }
    expect([...first.errors, ...second.errors, ...server.refused]).toEqual([]);
  } finally {
    await first.remove();
    await second.remove();
    await server.close();
  }
});

test("an AI links part of a paragraph to a shared material, and takes no other link off without saying so", async ({}, testInfo) => {
  test.setTimeout(300_000);
  const server = new SharingServer();
  await server.listen();
  const first = new Device(server, "first"), second = new Device(server, "second");
  let ai: Client | undefined;
  try {
    const proof = server.add(PROOF, []), answer = server.add(ANSWER, []);
    server.fill(proof, [
      { type: "paragraph", id: "p_body", children: [text("まず"), { ...text("解説1と背景"), marks: ["bold"] }, text("を読む")] },
      { type: "paragraph", id: "p_next", children: [text("前からある"), link("解説1", `catalog_${answer.id}`), text("です")] },
    ] as SigmaDocument["content"]);
    server.fill(answer, [{ type: "paragraph", id: "p_answer", children: [text("解説の本文")] }] as SigmaDocument["content"]);
    for (const node of [proof, answer]) server.share(node, first.account, second.account);
    for (const device of [first, second]) {
      await device.launch();
      await device.openOwn("手元の教材", [{ type: "paragraph", id: "p_own", children: [text("本文")] }] as SigmaDocument["content"]);
      await device.signIn(proof);
      await expect(device.block("p_body")).toContainText("まず解説1と背景を読む", { timeout: 60_000 });
      await device.saved();
    }
    // Listed on this device under numbers of its own, and never opened here: the second material has no text yet.
    const files = await first.page.evaluate(() => window.desktopAPI!.storage.listFiles());
    const fileOf = (title: string) => files.find((file) => file.title === title)!.fileId;
    ai = await first.connectAi();
    const edit = async (action: Record<string, unknown>) => {
      const revision = (await first.page.evaluate((fileId) => window.desktopAPI!.storage.listFiles().then((items) => items.find((file) => file.fileId === fileId)!.revision), fileOf(PROOF)));
      const result = await ai!.callTool({ name: "edit_text", arguments: { fileId: fileOf(PROOF), expectedRevision: revision, edit: action } });
      return { refused: result.isError === true || (result.structuredContent as { ok?: boolean } | undefined)?.ok === false, said: JSON.stringify(result.content) };
    };

    // A rewrite that says nothing of the link that is there stops, and proposes nothing.
    const rewrite = await edit({ action: "update", blockId: "p_next", text: "書き直した文です" });
    expect(rewrite.refused, rewrite.said).toBe(true);
    expect(rewrite.said).toContain("「解説1」");

    const linked = await edit({ action: "patch", operations: [{ op: "format_inline", target: { type: "text", blockId: "p_body", text: "解説1" }, style: { reference: { kind: "document", id: fileOf(ANSWER) } } }] });
    expect(linked.refused, linked.said).toBe(false);
    const apply = first.page.getByRole("button", { name: "適用", exact: true }).first();
    await expect(apply).toBeVisible({ timeout: 30_000 });
    await first.page.screenshot({ path: testInfo.outputPath("01-proposal.png") });
    await apply.click();

    // The text and its other formatting stay, and the link is the number that is the same for everybody.
    await expect.poll(() => shape(server.project(proof), "p_body"), { timeout: 30_000 }).toBe("まず[**解説1**]**と背景**を読む");
    expect(shape(server.project(proof), "p_next")).toBe("前からある[解説1]です");
    expectEachNamed(server.project(proof), 2, answer);
    await expect(second.block("p_body").locator(".document-reference")).toHaveText("解説1", { timeout: 30_000 });
    await second.block("p_body").locator(".document-reference").click();
    await expect(second.block("p_answer")).toHaveText("解説の本文", { timeout: 30_000 });
    await first.saved();
    await first.block("p_body").locator(".document-reference").click();
    await expect(first.block("p_answer")).toHaveText("解説の本文", { timeout: 30_000 });
    expect([...first.errors, ...second.errors, ...server.refused]).toEqual([]);
  } finally {
    await ai?.close().catch(() => {});
    await first.remove();
    await second.remove();
    await server.close();
  }
});
