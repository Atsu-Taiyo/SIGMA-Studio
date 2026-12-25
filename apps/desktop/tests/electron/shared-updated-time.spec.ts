import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { createBlankDocument } from "@/lib/blank-document";
import { getDefaultPageLayout, type SigmaDocument } from "@/features/document";
import type { CatalogNode, CatalogNodeId, SharedDocumentId } from "@/features/collaboration/model/catalog";
import { fromBase64, toBase64 } from "@/features/collaboration/model/protocol";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { CatalogCache } from "../../electron/collaboration/catalog-cache";
import { handleSessionPrompts } from "./session-prompts";

/**
 * 共有教材を編集しても、ワークスペースの一覧の更新日時が、共有した (参加した) 時刻のままだった (MISS.md R40)。
 *
 * 2 つのアプリを 2 人の端末として、1 つの偽サーバーにつなぐ。偽サーバーは本物と同じく、受け付けた編集を開いている
 * 接続へ流し、カタログの時刻は本文の編集では動かさない (本物の今のサーバーと同じ)。同時に開いて打つ、片方の
 * 回線が切れている間に両方が打つ、つなぎ直す、一覧から開き直す、再起動する。どこでも、両方の画面に両方の
 * 編集があり、一覧の更新日時は、その端末が見た編集の分を出す。
 */
const ROOT = path.resolve(__dirname, "../..");
const TITLE = "更新日時の教材";
const HOUR = 3_600_000;
/** The list's way of showing a time (`formatDateTime`, Japanese). */
const shown = (time: number) => new Intl.DateTimeFormat("ja", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(time));
const paragraph = (id: string, text: string) => ({ type: "paragraph", id, children: text ? [{ type: "text", text }] : [] });

class SharingServer {
  readonly node: CatalogNode;
  readonly document = new SharedDocument();
  readonly accounts = new Set<string>();
  readonly offline = new Set<string>();
  endpoint = "";
  private sequence = 0;
  private readonly receipts = new Set<string>();
  private readonly server = createServer((request, response) => void this.answer(request, response));
  private readonly sockets = new WebSocketServer({ noServer: true });
  private readonly owners = new Map<WebSocket, string>();
  constructor() {
    const sharedAt = new Date(Date.now() - HOUR).toISOString();
    this.node = {
      id: randomUUID() as CatalogNodeId, kind: "document", parentId: null, ownerId: randomUUID(), createdBy: randomUUID(), name: TITLE,
      sharedDocumentId: randomUUID() as SharedDocumentId, state: "active", isShareRoot: true, role: "editor", titleVersion: 1, revision: 2, createdAt: sharedAt, updatedAt: sharedAt,
      capabilities: { read: true, editDocument: true, createChildren: false, rename: true, move: true, deleteDescendants: true, invite: false, manageEditorViewer: false,
        appointAdmin: false, stopRootShare: false, deleteRootShare: false, restoreDocument: false, startHierarchyShare: false },
    };
    const document = { ...createBlankDocument(TITLE), content: [paragraph("p_a", "Aの段落"), paragraph("p_b", "Bの段落")], pageLayout: getDefaultPageLayout() };
    this.document.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: this.node.sharedDocumentId!, epoch: 1 });
  }
  /** The account's network goes away: its connection drops and its requests get no answer. */
  disconnect(account: string): void {
    this.offline.add(account);
    for (const [socket, owner] of this.owners) if (owner === account) socket.terminate();
  }
  reconnect(account: string): void {
    this.offline.delete(account);
  }
  text(block: string): string {
    const content = (this.document.project() as unknown as SigmaDocument).content as unknown as { id: string; children?: { text?: string }[] }[];
    return content.find((item) => item.id === block)?.children?.map((run) => run.text ?? "").join("") ?? "";
  }
  async listen(): Promise<void> {
    this.server.on("upgrade", (request, socket, head) => {
      const account = String(request.headers.authorization).replace("Bearer ", "");
      if (!this.accounts.has(account) || this.offline.has(account) || !request.url?.startsWith(`/documents/${this.node.sharedDocumentId}/socket`)) { socket.destroy(); return; }
      this.sockets.handleUpgrade(request, socket, head, (client) => {
        this.owners.set(client, account);
        client.on("close", () => this.owners.delete(client));
        client.send(JSON.stringify({ type: "ready", clientId: randomUUID(), role: "editor", epoch: 1, protocol: 1 }));
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("FIXTURE_PORT_REQUIRED");
    this.endpoint = `http://127.0.0.1:${address.port}`;
  }
  async close(): Promise<void> {
    for (const socket of this.sockets.clients) socket.terminate();
    await new Promise<void>((resolve) => this.sockets.close(() => resolve()));
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    this.document.destroy();
  }
  private async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const json = (value: unknown, status = 200) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const account = String(request.headers.authorization).replace("Bearer ", "");
    if (this.offline.has(account)) { response.destroy(); return; }
    if (request.url === "/health") { json({ protocol: 1 }); return; }
    if (!this.accounts.has(account)) { json({ error: "FORBIDDEN" }, 403); return; }
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown> : {};
    if (request.url === "/catalog/capabilities") { json({ hierarchySharingEnabled: true, canStartDocumentShare: true, documentShareSource: "entitlement", canStartHierarchyShare: true, hierarchyShareSource: "entitlement" }); return; }
    if (request.url === "/catalog/delta") { json({ revision: 2, nodes: [{ ...this.node }], tombstones: [] }); return; }
    const [, id, action] = /^\/documents\/([0-9a-f-]{36})\/([a-z]+)/.exec(request.url ?? "") ?? [];
    if (id !== this.node.sharedDocumentId) { json({ error: "NOT_FOUND" }, 404); return; }
    if (action === "snapshot") json({ state: toBase64(this.document.snapshot()), role: "editor", epoch: 1, protocol: 1 });
    else if (action === "sync") json({ update: toBase64(this.document.difference(fromBase64(String(body.vector)))), role: "editor", epoch: 1, protocol: 1 });
    else if (action === "members" || action === "backups") json([]);
    else if (action === "updates") {
      const operations = body.operations as { operationId: string; update: string; kind: string }[];
      for (const { operationId, update, kind } of operations) {
        if (this.receipts.has(operationId)) continue;
        this.receipts.add(operationId);
        this.document.applyUpdate(fromBase64(update));
        this.sequence++;
        const message = JSON.stringify({ type: "update", update, seq: this.sequence, identity: { actorId: account, operationId, kind } });
        for (const socket of this.sockets.clients) if (socket.readyState === 1) socket.send(message);
      }
      json({ acks: operations.map(({ operationId }) => ({ operationId, seq: this.sequence })) });
    } else json({ error: "NOT_FOUND" }, 404);
  }
}

/** One person's app on one device: its own profile and its own account. */
class Device {
  readonly account = randomUUID();
  page!: Page;
  private app?: ElectronApplication;
  private profile = "";
  constructor(private readonly server: SharingServer, private readonly name: string) {
    server.accounts.add(this.account);
  }
  async launch(): Promise<void> {
    this.profile ||= await mkdtemp(path.join(tmpdir(), `sigma-shared-updated-time-${this.name}-`));
    const env: Record<string, string> = {
      ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
      NODE_ENV: "development", SIGMA_STUDIO_USER_DATA_DIR: this.profile,
      SIGMA_COLLABORATION_URL: this.server.endpoint, SIGMA_SUPABASE_URL: this.server.endpoint, SIGMA_SUPABASE_ANON_KEY: "sb_publishable_fixture",
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.SIGMA_STUDIO_DEV_SERVER_URL;
    const nativeKeyring = process.platform === "linux" ? { executablePath: createRequire(path.join(ROOT, "package.json"))("electron") as string } : {};
    this.app = await electron.launch({ ...nativeKeyring, args: [ROOT], cwd: ROOT, env });
    this.page = await this.app.firstWindow();
    await handleSessionPrompts(this.page);
    await this.page.waitForFunction(() => Boolean(window.desktopAPI?.collaboration));
    await expect(this.page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
  }
  /** Signs in and starts with the shared material open. */
  async signIn(): Promise<void> {
    await this.launch();
    await this.page.evaluate(async () => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
      await window.desktopAPI!.settings!.setUiLocale!("ja");
    });
    const encrypted = await this.app!.evaluate(({ safeStorage }, tokens) => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("SECURE_STORAGE_REQUIRED");
      return safeStorage.encryptString(JSON.stringify(tokens)).toString("base64");
    }, { access_token: this.account, refresh_token: "fixture", expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, user: { id: this.account } });
    await this.quit();
    const directory = path.join(this.profile, "collaboration-v1");
    await writeFile(path.join(directory, "auth.enc"), encrypted, { mode: 0o600 });
    const fileId = `file_${randomUUID()}`;
    const cache = await CatalogCache.open(directory, this.account);
    cache.data.mappings[this.server.node.id] = { nodeId: this.server.node.id, local: { kind: "document", fileId }, bodyCached: false };
    cache.data.workspaceState = { openFileIds: [fileId], activeFileId: fileId };
    await cache.save();
    await this.launch();
    await expect(this.block("p_a")).toBeVisible({ timeout: 60_000 });
  }
  async quit(): Promise<void> { const app = this.app; this.app = undefined; await app?.close().catch(() => {}); }
  async remove(): Promise<void> {
    await this.quit();
    if (this.profile) await rm(this.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
  block(id: string) { return this.page.locator(`.text-flow-editor [data-sigma-doc-id="${id}"]`).first(); }
  /** Types at the end of a paragraph, as the person does. Returns when the first key went down. */
  async type(block: string, text: string): Promise<number> {
    const box = (await this.block(block).boundingBox())!;
    await this.page.mouse.click(box.x + box.width - 8, box.y + box.height / 2);
    await expect.poll(() => this.block(block).evaluate((element) => element.contains(window.getSelection()!.anchorNode))).toBe(true);
    const at = Date.now();
    await this.page.keyboard.type(text);
    return at;
  }
  saved() { return expect(this.page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 60_000 }); }
  /** The workspace screen's row for the material: its updated time as shown. */
  async listed(): Promise<string> {
    await this.page.getByRole("button", { name: "ワークスペース", exact: true }).and(this.page.locator(".workspace-open-button")).click();
    // Materials shared with the account are listed in their own workspace.
    await this.page.getByRole("navigation", { name: "ワークスペース一覧" }).getByRole("button", { name: "共有アイテム", exact: true }).click();
    const row = this.page.getByRole("row", { name: new RegExp(`^${TITLE}`) });
    await expect(row).toBeVisible({ timeout: 30_000 });
    return (await row.locator(".workspace-list-cell-updated").innerText()).trim();
  }
  /** Opens the material from the workspace screen. */
  async reopen(): Promise<void> {
    await this.page.getByRole("row", { name: new RegExp(`^${TITLE}`) }).dblclick();
    // Opening from the list loads the editor again, behind the startup splash.
    await expect(this.page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await expect(this.block("p_a")).toBeVisible({ timeout: 60_000 });
  }
}

/** The time shown for an edit that started at `at` and was saved by now: its minute, or the next. */
const showsEdit = (value: string, at: number) => expect([shown(at), shown(Date.now())]).toContain(value);

test("the workspace list shows when a shared material was last edited, on both devices, offline, reopened and restarted", async ({}, testInfo) => {
  test.setTimeout(480_000);
  const server = new SharingServer();
  await server.listen();
  const a = new Device(server, "a"), b = new Device(server, "b");
  try {
    await a.signIn();
    await b.signIn();

    // 1. Both have it open. A types; B sees it at once. Both lists show A's edit, not the time it was shared.
    const aTyped = await a.type("p_a", "に追記");
    await a.saved();
    await expect(b.block("p_a")).toContainText("Aの段落に追記", { timeout: 30_000 });
    const listedA = await a.listed();
    expect(listedA).not.toBe(shown(Date.parse(server.node.updatedAt!)));
    showsEdit(listedA, aTyped);
    showsEdit(await b.listed(), aTyped);
    await page(testInfo, b.page, "01-b-list-after-a-edit");
    await a.reopen();
    await b.reopen();

    // 2. B's network goes. Both type: B's edit waits on B, A's reaches the server only.
    server.disconnect(b.account);
    const bTyped = await b.type("p_b", "に追記");
    await a.type("p_a", "、二度目");
    await a.saved();
    await expect(b.block("p_a")).toContainText("Aの段落に追記");
    await expect(b.block("p_a")).not.toContainText("二度目");

    // 3. B is back: it catches up and sends what waited, without anyone pressing anything.
    server.reconnect(b.account);
    await expect(b.block("p_a")).toContainText("Aの段落に追記、二度目", { timeout: 60_000 });
    await expect(a.block("p_b")).toContainText("Bの段落に追記", { timeout: 60_000 });
    await b.saved();
    expect(server.text("p_b")).toBe("Bの段落に追記");
    showsEdit(await b.listed(), bTyped);

    // 4. B restarts: the list keeps the time, and the material has every edit.
    await b.quit();
    await b.launch();
    showsEdit(await b.listed(), bTyped);
    await b.reopen();
    await expect(b.block("p_a")).toContainText("Aの段落に追記、二度目", { timeout: 60_000 });
    await expect(b.block("p_b")).toContainText("Bの段落に追記");
    await page(testInfo, b.page, "02-b-after-restart");
  } finally {
    await a.remove();
    await b.remove();
    await server.close();
  }
});

async function page(testInfo: { outputPath(name: string): string }, target: Page, name: string): Promise<void> {
  await target.screenshot({ path: testInfo.outputPath(`${name}.png`) });
}
