import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { WebSocketServer } from "ws";
import { createBlankDocument } from "@/lib/blank-document";
import { getDefaultPageLayout, type SigmaBlock, type SigmaDocument } from "@/features/document";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { fromBase64, toBase64 } from "@/features/collaboration/model/protocol";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { SharedDocumentJournal } from "../../electron/collaboration/journal";
import { CatalogCache } from "../../electron/collaboration/catalog-cache";
import { openMaterial } from "./open-material";

const PROBLEMS = 6;
const EMPTIED = 3;
const problemId = (index: number) => `problem_${index}`;
const derivedLeadId = (index: number) => `${problemId(index)}_lead_empty`;
const paragraph = (id: string, text: string, fontSize?: number): SigmaBlock => ({
  type: "paragraph", id, children: [{ type: "text", text, ...(fontSize ? { fontSize } : {}) }],
} as SigmaBlock);

/**
 * A test paper: a cover and six problems, each longer than a page, the second one starting a new
 * page. Every problem has a blank introduction line that stores its own size, as a problem gets
 * once someone has put the caret there. `emptiedLead` is what problem 3's introduction holds.
 */
function testPaper(emptiedLead: SigmaBlock[]): SigmaDocument {
  const problem = (index: number): SigmaBlock => ({
    type: "problem", id: problemId(index), tags: [], hints: [],
    lead: index === EMPTIED ? emptiedLead : [paragraph(derivedLeadId(index), "", 16)],
    prompt: [paragraph(`prompt_${index}`, `問${index} 次の値を求めよ。`)],
    solution: Array.from({ length: 34 }, (_, line) => paragraph(`solution_${index}_${line}`, `問${index} の解答 ${line + 1} 行目`)),
    frame: { enabled: true, styleId: "fancybox" },
    ...(index === 2 ? { pagination: { break: true } } : {}),
  } as unknown as SigmaBlock);
  return {
    ...createBlankDocument("共有のテスト用紙"),
    content: [
      paragraph("cover_title", "数学 クラス分けテスト", 19),
      paragraph("cover_time", "試験時間 90分", 14),
      paragraph("cover_note", "監督者の指示を守り、公正に受験すること。"),
      ...Array.from({ length: PROBLEMS }, (_, index) => problem(index + 1)),
    ],
    pageLayout: getDefaultPageLayout(),
  };
}

const layout = (page: Page) => page.evaluate(() => {
  const canvas = document.querySelector<HTMLElement>(".page-canvas")!;
  const origin = canvas.getBoundingClientRect();
  const sheet = document.querySelector<HTMLElement>(".a4-page-sheet")!.getBoundingClientRect();
  const top = (selector: string) => {
    const element = document.querySelector<HTMLElement>(`.page-flow ${selector}`);
    return element ? Math.round(element.getBoundingClientRect().top - origin.top) : null;
  };
  const prompts = Array.from({ length: 6 }, (_, index) => top(`[data-sigma-doc-id="prompt_${index + 1}"]`));
  return {
    canvasHeight: Math.round(origin.height),
    sheetHeight: Math.round(sheet.height),
    prompts,
    lastLineTop: top('[data-sigma-doc-id="solution_6_33"]'),
    displacements: new Set(Array.from(document.querySelectorAll(".page-flow [data-flow-dy]")).map((element) => element.getAttribute("data-flow-dy"))).size,
  };
});

/**
 * MISS R26, in the real app with a fixture sync server.
 *
 * Problem 3's introduction line was written once and emptied again, so the shared document holds
 * a tombstone for the id the editor derives for that line (`problem_3_lead_empty`). The editor
 * shows a blank paragraph under that id and, on opening, wrote the remembered typing style into
 * it. The shared document dropped the write without a trace, the editing surface stayed apart from
 * the document, the page measurement waited for a render that never came, and pagination froze at
 * its first pass: the problems ran on below the cover on the same sheet and nothing past the
 * second page could be reached. Text typed into that line never reached the document either.
 *
 * Now the document is paginated as it is as an unshared document, opening it sends nothing, and
 * text typed into the emptied line reaches the shared document and survives a restart.
 */
test("a shared document with a deleted derived id is paginated in full and takes text typed into the emptied area", async ({}, testInfo) => {
  test.setTimeout(300_000);
  const root = path.resolve(__dirname, "../..");
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-shared-deleted-id-"));
  const sharedId = "66666666-6666-4666-8666-666666666666";
  const actorId = "55555555-5555-4555-8555-555555555555";
  const directory = path.join(profile, "collaboration-v1");
  const remote = new SharedDocument();
  const received: string[] = [];
  let sequence = 0;
  const server = createServer(async (request, response) => {
    const prefix = `/documents/${sharedId}`;
    const json = (value: unknown, status = 200) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (!request.url?.startsWith(prefix)) { json({ error: "FIXTURE_OFFLINE" }, 503); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    const body = bytes.length ? JSON.parse(bytes.toString()) : {};
    if (request.url === `${prefix}/sync` && body.vector) {
      json({ update: toBase64(remote.difference(fromBase64(body.vector))), role: "editor", epoch: 1, protocol: 1 });
    } else if (request.url === `${prefix}/updates` && Array.isArray(body.operations)) {
      json({ acks: body.operations.map((operation: { operationId: string; update: string }) => {
        received.push(operation.operationId);
        remote.applyUpdate(fromBase64(operation.update));
        return { operationId: operation.operationId, seq: ++sequence };
      }) });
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
    await page.waitForFunction(() => Boolean(window.desktopAPI?.collaboration));
    return page;
  };
  const opened = async (page: Page) => {
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await (await app!.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1050));
    await expect(page.locator('.page-flow [data-sigma-doc-id="prompt_1"]').first()).toBeVisible({ timeout: 60_000 });
  };
  const leadOf = (document: SigmaDocument | ObjectValue | null | undefined) =>
    ((document?.content as unknown as { id: string; lead?: { id: string; children: { text?: string }[] }[] }[] | undefined)
      ?.find((block) => block.id === problemId(EMPTIED))?.lead ?? []);
  const leadText = (document: SigmaDocument | ObjectValue | null | undefined) =>
    leadOf(document).map((block) => block.children.map((child) => child.text ?? "").join("")).join("\n");
  try {
    // The unshared document is the reference for the page layout.
    let page: Page = await launch();
    const seeded = await page.evaluate(async (input) => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      const api = window.desktopAPI!.storage;
      const created = await api.createFileFromDocument({ document: input });
      await api.saveWorkspace({ openFileIds: [created.file.fileId], activeFileId: created.file.fileId });
      return { fileId: created.file.fileId, workspaceId: created.file.workspaceId, document: (await api.loadDocument(created.file.fileId))! };
    }, testPaper([]));
    const encrypted = await app!.evaluate(({ safeStorage }, tokens) => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("SECURE_STORAGE_REQUIRED");
      return safeStorage.encryptString(JSON.stringify(tokens)).toString("base64");
    }, { access_token: "fixture", refresh_token: "fixture", expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, user: { id: actorId } });
    await openMaterial(page, seeded.fileId);
    await opened(page);
    const pagesOf = (value: Awaited<ReturnType<typeof layout>>) => Math.round(value.canvasHeight / value.sheetHeight);
    await expect.poll(async () => pagesOf(await layout(page)), { timeout: 30_000 }).toBeGreaterThanOrEqual(PROBLEMS);
    await page.waitForTimeout(1500);
    const unshared = await layout(page);
    // Opening a document does not change it: the blank introduction line stays unwritten.
    expect(leadOf(await page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), seeded.fileId))).toEqual([]);
    await app!.close(); app = undefined;

    // The shared history: problem 3's introduction line was written under the derived id, then emptied.
    remote.initialize(JSON.parse(JSON.stringify({
      ...seeded.document,
      content: testPaper([paragraph(derivedLeadId(EMPTIED), "消す前の導入文")]).content,
    })) as ObjectValue, { sharedDocumentId: sharedId, epoch: 1 });
    const written = remote.project();
    remote.change(written, JSON.parse(JSON.stringify({ ...written, content: seeded.document.content })) as ObjectValue);
    expect(leadOf(remote.project())).toEqual([]);
    expect(remote.doc.getMap<boolean>("deleted").get(derivedLeadId(EMPTIED))).toBe(true);
    await SharedDocumentJournal.create(path.join(directory, "documents", sharedId), {
      sharedDocumentId: sharedId, epoch: 1, protocol: 1, localFileId: seeded.fileId, docId: seeded.document.docId,
    }, new SharedDocument(remote.snapshot()));
    await writeFile(path.join(directory, "registry.json"), JSON.stringify({ version: 1, files: {
      [seeded.fileId]: { sharedDocumentId: sharedId, actorId, role: "editor", operationId: crypto.randomUUID(), initialized: true },
    } }));
    await writeFile(path.join(directory, "auth.enc"), encrypted, { mode: 0o600 });
    const cache = await CatalogCache.open(directory, actorId);
    const nodeId = "99999999-9999-4999-8999-999999999999";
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
    await opened(page);
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    // Every page is laid out exactly as in the unshared document, and the last line can be reached.
    await expect.poll(() => layout(page), { timeout: 30_000 }).toEqual(unshared);
    expect(pagesOf(unshared)).toBeGreaterThanOrEqual(PROBLEMS);
    expect(unshared.displacements).toBeGreaterThan(2);
    // Problem 2 starts a page of its own instead of running on below problem 1.
    expect(unshared.prompts[1]! % (unshared.sheetHeight + 36)).toBeLessThan(unshared.sheetHeight / 2);
    const lastLine = page.locator('.page-flow [data-sigma-doc-id="solution_6_33"]').first();
    await lastLine.scrollIntoViewIfNeeded();
    await expect(lastLine).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath("01-shared-last-page.png") });
    // Opening the shared document sent nothing.
    expect(received).toEqual([]);

    // Typing into the emptied introduction line reaches the shared document.
    const emptied = page.locator(`.page-flow [data-sigma-doc-id="${derivedLeadId(EMPTIED)}"]`).first();
    await emptied.scrollIntoViewIfNeeded();
    await emptied.click();
    await page.keyboard.type("導入abc", { delay: 40 });
    await expect.poll(() => leadText(remote.project()), { timeout: 30_000 }).toBe("導入abc");
    const replacement = leadOf(remote.project())[0].id;
    expect(replacement).not.toBe(derivedLeadId(EMPTIED));
    await expect(page.locator(`.page-flow [data-sigma-doc-id="${replacement}"]`).first()).toHaveText("導入abc");
    // The caret stayed in the line: the next key lands after the text.
    await page.keyboard.type("d");
    await expect.poll(() => leadText(remote.project()), { timeout: 30_000 }).toBe("導入abcd");
    expect(leadOf(remote.project()).map((block) => block.id)).toEqual([replacement]);
    // The pages are still laid out to the last line (the caret keeps the view at the typed line).
    await expect.poll(async () => pagesOf(await layout(page)), { timeout: 30_000 }).toBe(pagesOf(unshared));
    const typed = await layout(page);
    expect(typed.lastLineTop).toBeGreaterThan(typed.canvasHeight - typed.sheetHeight);
    expect(typed.lastLineTop).toBeLessThan(typed.canvasHeight);
    await page.screenshot({ path: testInfo.outputPath("02-typed-into-emptied-line.png") });
    await page.evaluate((id) => window.desktopAPI!.collaboration!.flush(id, true), seeded.fileId);
    await app!.close(); app = undefined;

    // The text is in the journal: it is there after a restart, and the pages are still laid out.
    page = await launch();
    await opened(page);
    await expect(page.locator(`.page-flow [data-sigma-doc-id="${replacement}"]`).first()).toHaveText("導入abcd", { timeout: 30_000 });
    await expect.poll(async () => pagesOf(await layout(page)), { timeout: 30_000 }).toBe(pagesOf(unshared));
    expect(leadText(await page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), seeded.fileId))).toBe("導入abcd");
  } finally {
    await app?.close().catch(() => {});
    for (const client of sockets.clients) client.terminate();
    sockets.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    remote.destroy();
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
});
