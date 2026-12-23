import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { WebSocketServer } from "ws";
import type { SigmaDocument } from "@/features/document";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { fromBase64, toBase64 } from "@/features/collaboration/model/protocol";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { CatalogCache } from "../../electron/collaboration/catalog-cache";
import { SharedDocumentJournal } from "../../electron/collaboration/journal";
import { anchors, FONT_FILES, insertWordsBeforeFigures, lessonWithTiedFigures, splitParagraphOfFigures, texts, ties } from "../e2e/tied-figures";
import { openMaterial } from "./open-material";
import { handleSessionPrompts } from "./session-prompts";

/**
 * 本文を編集すると、図形は同じ文字の載っている行へ付け直される。どこで折り返すかは字体が載るまで分からないので、
 * 付け直しは後にする。その間に閉じても、共有で送っても、図形は元の結び付きのまま残る。
 */
const ROOT = path.resolve(__dirname, "../..");
const SHARED_ID = "71717171-7171-4171-8171-717171717171";
const NODE_ID = "27272727-2727-4727-8727-272727272727";
const ACTOR_ID = "37373737-3737-4737-8737-373737373737";

async function launch(profile: string, extra: Record<string, string> = {}) {
  const env: Record<string, string> = {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    SIGMA_STUDIO_USER_DATA_DIR: profile, ...extra,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
  // Linux の CI では、鍵を預かる本物の仕組みを使うために Electron を直接起動する。
  const nativeKeyring = process.platform === "linux" ? { executablePath: createRequire(path.join(ROOT, "package.json"))("electron") as string } : {};
  const app = await electron.launch({ ...nativeKeyring, args: [ROOT], cwd: ROOT, env });
  const page = await app.firstWindow();
  await handleSessionPrompts(page);
  await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
  await (await app.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1000));
  return { app, page };
}

const create = (page: Page, document: SigmaDocument) => page.evaluate(async (source) => {
  localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
  localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
  await window.desktopAPI!.settings!.setUiLocale!("ja");
  const { file } = await window.desktopAPI!.storage.createFileFromDocument({ document: source });
  return { fileId: file.fileId, workspaceId: file.workspaceId, document: (await window.desktopAPI!.storage.loadDocument(file.fileId))! };
}, document);
const load = async (page: Page, fileId: string) => (await page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), fileId))!;

async function show(page: Page, fileId: string) {
  await openMaterial(page, fileId);
  await expect(page.locator(".startup-splash")).toBeHidden();
  await expect(page.locator('.page-stack .overlay-shape[data-overlay-shape-id="p2line4"]').first()).toBeVisible();
  await page.waitForTimeout(500);
}

/** これから読みに行く字体は、返した関数を呼ぶまで載らない。 */
async function holdFonts(app: ElectronApplication) {
  await app.evaluate(({ session }, files) => {
    const waiting: (() => void)[] = [];
    let held = true;
    Object.assign(globalThis, { releaseFonts: () => { held = false; waiting.splice(0).forEach((go) => go()); } });
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      if (held && new RegExp(files).test(details.url)) waiting.push(() => callback({}));
      else callback({});
    });
  }, FONT_FILES.source);
  return () => app.evaluate(() => (globalThis as unknown as { releaseFonts(): void }).releaseFonts());
}
const fontStatus = (page: Page) => page.evaluate(() => document.fonts.status);

test("字体を待つ間に自動保存しても、すぐに閉じても、図形の元の結び付きが残る", async () => {
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-tie-close-"));
  let { app, page } = await launch(profile);
  try {
    const { fileId, document: before } = await create(page, lessonWithTiedFigures());
    await holdFonts(app);
    await show(page, fileId);
    await insertWordsBeforeFigures(page);
    await expect.poll(async () => texts(await load(page, fileId))).not.toEqual(texts(before));
    await page.waitForTimeout(700);
    const autosaved = await load(page, fileId);
    expect(anchors(autosaved)).toEqual(anchors(before));

    await insertWordsBeforeFigures(page);
    expect(await fontStatus(page)).toBe("loading");
    await app.close();
    ({ app, page } = await launch(profile));
    const closed = await load(page, fileId);
    expect(texts(closed)).not.toEqual(texts(autosaved));
    expect(anchors(closed)).toEqual(anchors(before));
  } finally {
    await app.close().catch(() => {});
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

/** 共有サーバーの代わり。受け取った編集を当てて、確認を返す。 */
async function startServer(remote: SharedDocument) {
  let sequence = 0;
  const server = createServer(async (request, response) => {
    const json = (value: unknown, status = 200) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    if (request.url === `/documents/${SHARED_ID}/sync`) {
      json({ update: toBase64(remote.difference(fromBase64(body.vector))), role: "editor", epoch: 1, protocol: 1 });
    } else if (request.url === `/documents/${SHARED_ID}/updates`) {
      json({ acks: body.operations.map(({ operationId, update }: { operationId: string; update: string }) => {
        remote.applyUpdate(fromBase64(update));
        return { operationId, seq: ++sequence };
      }) });
    } else json({ error: "FIXTURE_OFFLINE" }, 503);
  });
  const sockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    if (request.url === `/documents/${SHARED_ID}/socket`) sockets.handleUpgrade(request, socket, head, () => {});
    else socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    endpoint: `http://127.0.0.1:${port}`,
    close: async () => {
      for (const client of sockets.clients) client.terminate();
      sockets.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** 端末の教材を、共有を始めて 1 回同期し終えた状態にする。 */
async function share(profile: string, seeded: Awaited<ReturnType<typeof create>>, login: string, remote: SharedDocument) {
  const directory = path.join(profile, "collaboration-v1"), { fileId, workspaceId, document } = seeded;
  remote.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: SHARED_ID, epoch: 1 });
  await SharedDocumentJournal.create(path.join(directory, "documents", SHARED_ID), {
    sharedDocumentId: SHARED_ID, epoch: 1, protocol: 1, localFileId: fileId, docId: document.docId,
  }, remote);
  await writeFile(path.join(directory, "registry.json"), JSON.stringify({ version: 1, files: {
    [fileId]: { sharedDocumentId: SHARED_ID, actorId: ACTOR_ID, role: "editor", operationId: crypto.randomUUID(), initialized: true },
  } }));
  await writeFile(path.join(directory, "auth.enc"), login, { mode: 0o600 });
  const cache = await CatalogCache.open(directory, ACTOR_ID);
  cache.data.nodes[NODE_ID] = {
    id: NODE_ID as never, kind: "document", parentId: null, ownerId: ACTOR_ID, createdBy: ACTOR_ID,
    name: document.metadata.title, sharedDocumentId: SHARED_ID as never, state: "active", isShareRoot: true,
    role: "editor", titleVersion: 1, revision: 1,
    capabilities: { read: true, editDocument: true, createChildren: false, rename: true, move: true, deleteDescendants: true,
      invite: true, manageEditorViewer: true, appointAdmin: true, stopRootShare: true, deleteRootShare: true,
      restoreDocument: true, startHierarchyShare: false },
  };
  cache.data.mappings[NODE_ID] = { nodeId: NODE_ID as never, local: { kind: "document", fileId }, workspaceId, bodyCached: true, docId: document.docId };
  cache.data.workspaceState = { openFileIds: [fileId], activeFileId: fileId };
  await cache.save();
}

test("共有教材でも、字体を待つ間に送るのは元の結び付きで、後から付け直した分は編集と一緒に取り消せる", async () => {
  test.setTimeout(180_000);
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-tie-shared-")), remote = new SharedDocument(), server = await startServer(remote);
  const environment = { NODE_ENV: "development", SIGMA_COLLABORATION_URL: server.endpoint, SIGMA_SUPABASE_URL: server.endpoint, SIGMA_SUPABASE_ANON_KEY: "sb_publishable_fixture" };
  let { app, page } = await launch(profile, environment);
  /** 本文がそうなり、遅れて書かれる分も済むまで待つ。 */
  const written = async (read: () => Promise<SigmaDocument> | SigmaDocument, body: (texts: unknown) => boolean) => {
    await expect.poll(async () => body(texts(await read())), { timeout: 30_000 }).toBe(true);
    await page.waitForTimeout(900);
    return read();
  };
  try {
    // 字体が載っているときに同じ編集をすると、どの行に付くか。
    const local = await create(page, { ...lessonWithTiedFigures(), docId: "doc_figures_tie_local" });
    await show(page, local.fileId);
    await page.waitForFunction(() => document.fonts.status === "loaded");
    const usual = [local.document];
    for (const edit of [insertWordsBeforeFigures, splitParagraphOfFigures]) {
      const last = JSON.stringify(texts(usual.at(-1)!));
      await edit(page);
      usual.push(await written(() => load(page, local.fileId), (now) => JSON.stringify(now) !== last));
    }

    const seeded = await create(page, lessonWithTiedFigures());
    const login = await app.evaluate(({ safeStorage }, tokens) => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("SECURE_STORAGE_REQUIRED");
      return safeStorage.encryptString(JSON.stringify(tokens)).toString("base64");
    }, { access_token: "fixture", refresh_token: "fixture", expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, user: { id: ACTOR_ID } });
    await app.close();
    await share(profile, seeded, login, remote);
    ({ app, page } = await launch(profile, environment));
    const release = await holdFonts(app);
    await show(page, seeded.fileId);
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    const shared = (step: number) => written(() => remote.project() as unknown as SigmaDocument, (now) => JSON.stringify(now) === JSON.stringify(texts(usual[step]!)));

    const press = (name: "元に戻す" | "やり直す") => page.locator(".editor-menubar").getByRole("button", { name, exact: true }).click();
    const waiting: [() => Promise<void>, number][] = [[() => insertWordsBeforeFigures(page), 1], [() => splitParagraphOfFigures(page), 2], [() => press("元に戻す"), 1], [() => press("やり直す"), 2]];
    for (const [act, step] of waiting) {
      await act();
      const sent = await shared(step);
      expect(await fontStatus(page)).toBe("loading");
      expect(anchors(sent)).toEqual(anchors(seeded.document));
    }
    await release();
    await expect.poll(() => ties(remote.project() as unknown as SigmaDocument), { timeout: 30_000 }).toEqual(ties(usual[2]!));
    for (const [name, step] of [["元に戻す", 1], ["元に戻す", 0], ["やり直す", 1], ["やり直す", 2]] as const) {
      await press(name);
      expect(ties(await shared(step)), `${name}: ${step}`).toEqual(ties(usual[step]!));
    }
  } finally {
    await app.close().catch(() => {});
    await server.close();
    remote.destroy();
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
