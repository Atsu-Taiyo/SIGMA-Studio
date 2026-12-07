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
import * as Y from "yjs";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { SharedDocumentJournal } from "../../electron/collaboration/journal";
import { CatalogCache } from "../../electron/collaboration/catalog-cache";
import { handleSessionPrompts } from "./session-prompts";

/**
 * 二人が同じ場所で同時に打つと、文字が混ざっていた (「［オーナー［同編集時者同1時］2］」)。共有の文字列は、
 * 一人が続けて打った字を、その人の前の字のすぐ後ろへ書けば、一人ぶんの字をまとめて保つ。ところが
 * 相手の字がちょうどこちらのカーソルの位置に届くと、カーソルが相手の字の後ろへ押し出され、次の
 * 1 文字が相手の字の後ろへ入っていた。
 *
 * 偽サーバーは本物と同じく、届いた編集を受け取って、ほかの参加者の編集を開いている接続へ流す
 * (MISS.md R5)。ほかの参加者は、こちらの最後の 1 文字をまだ受け取らないうちに次の字を打つ
 * (同時に打っている)。共有の文字列は client id の小さいほうを先に並べるので、こちらが先に並ぶ
 * よう、相手の id をいちばん大きくしてある (逆の並びでは以前から混ざらなかった)。
 *
 * 段落をまたいで選んでいるときも同じで、選択の始まりの境目に相手の字が入ると、その字が選択の中に
 * 入っていた。そのまま上から打つと、相手の字まで消えていた。
 */
test("two people typing at the same spot at the same time keep their own characters together", async () => {
  test.setTimeout(240_000);
  const root = path.resolve(__dirname, "../..");
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-shared-same-spot-"));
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
      ...createBlankDocument("共同編集の教材"),
      content: [
        { type: "paragraph", id: "p_body", children: [{ type: "text", text: "［］" }] },
        { type: "paragraph", id: "p_next", children: [{ type: "text", text: "次の行です" }] },
      ],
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
    await expect(body).toHaveText("［］");
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => [...sockets.clients].some((client) => client.readyState === 1), { timeout: 30_000 }).toBe(true);

    // ほかの参加者。こちらの最後の 1 文字をまだ受け取らないうちに、自分の前の字のすぐ後ろへ打つ。
    const peer = new SharedDocument(remote.snapshot());
    peer.doc.clientID = 0xffffffff;
    let peerCaret = Y.createRelativePositionFromTypeIndex(richText(peer.getRichFragment("p_body", "children")!), 1, -1);
    const peerTypes = (character: string) => {
      const text = richText(peer.getRichFragment("p_body", "children")!);
      const vector = peer.vector();
      const index = Y.createAbsolutePositionFromRelativePosition(peerCaret, peer.doc)!.index;
      peer.doc.transact(() => text.insert(index, character));
      peerCaret = Y.createRelativePositionFromTypeIndex(text, index + character.length, -1);
      const update = peer.difference(vector);
      remote.applyUpdate(update);
      for (const client of sockets.clients) client.send(JSON.stringify({
        type: "update", update: toBase64(update), identity: { actorId: "55555555-5555-4555-8555-555555555555", operationId: crypto.randomUUID(), kind: "manual" },
      }));
    };
    const remoteText = () => JSON.stringify(remote.project()).match(/"text":"([^"]*)"/)?.[1];

    const lineEnd = process.platform === "darwin" ? "Meta+ArrowRight" : "End";
    await body.click();
    await page.keyboard.press(lineEnd);
    await page.keyboard.press("ArrowLeft");
    for (const [own, theirs] of [["オ", "編"], ["ー", "集"], ["ナ", "者"]]) {
      const before = remoteText();
      await page.keyboard.type(own);
      await expect.poll(remoteText, { timeout: 30_000 }).not.toBe(before);
      peerTypes(theirs);
      await expect(body).toContainText(theirs, { timeout: 30_000 });
      peer.applyUpdate(remote.difference(peer.vector()));
    }
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    // こちらの字も相手の字も、それぞれ打った順にまとまっている。画面とサーバーが同じ。
    await expect.poll(remoteText, { timeout: 30_000 }).toBe("［オーナ編集者］");
    await expect(body).toHaveText("［オーナ編集者］");

    // 日本語入力: こちらは変換して確定する。相手の字が変換の途中に届いても、確定した字は前の字の後ろに続く。
    const ime = await page.context().newCDPSession(page);
    await page.keyboard.press(lineEnd);
    peerCaret = Y.createRelativePositionFromTypeIndex(richText(peer.getRichFragment("p_body", "children")!), "［オーナ編集者］".length, -1);
    for (const [steps, committed, theirs] of [[["ど", "どう"], "同", "1"], [["じ"], "時", "2"]] as const) {
      for (const text of steps) await ime.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
      peerTypes(theirs);
      await ime.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 36 });
      await ime.send("Input.insertText", { text: committed });
      await ime.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 36 });
      await expect(body).toContainText(committed, { timeout: 30_000 });
      await expect(body).toContainText(theirs, { timeout: 30_000 });
      await expect.poll(remoteText, { timeout: 30_000 }).toContain(committed);
      peer.applyUpdate(remote.difference(peer.vector()));
    }
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    await expect.poll(remoteText, { timeout: 30_000 }).toBe("［オーナ編集者］同時12");
    await expect(body).toHaveText("［オーナ編集者］同時12");

    // 段落をまたぐ選択: 「同時|12」から「次の|行です」まで選んでいる間に、相手が選択の始まりに★、
    // 終わりに☆を打つ。どちらも選択の外に出るので、上から打っても消えない。
    await page.keyboard.press(lineEnd);
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    for (let step = 0; step < 5; step += 1) await page.keyboard.press("Shift+ArrowRight");
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString().replace(/\s+/g, "|"))).toBe("12|次の");
    {
      const vector = peer.vector();
      peer.doc.transact(() => {
        richText(peer.getRichFragment("p_body", "children")!).insert("［オーナ編集者］同時".length, "★");
        richText(peer.getRichFragment("p_next", "children")!).insert("次の".length, "☆");
      });
      const update = peer.difference(vector);
      remote.applyUpdate(update);
      for (const client of sockets.clients) client.send(JSON.stringify({
        type: "update", update: toBase64(update), identity: { actorId: "55555555-5555-4555-8555-555555555555", operationId: crypto.randomUUID(), kind: "manual" },
      }));
    }
    await expect(body).toContainText("★", { timeout: 30_000 });
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="p_next"]').first()).toContainText("☆", { timeout: 30_000 });
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString().replace(/\s+/g, "|"))).toBe("12|次の");
    await page.keyboard.type("置");
    const merged = "［オーナ編集者］同時★置☆行です";
    await expect(body).toHaveText(merged, { timeout: 30_000 });
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    // 段落がつながると、元の段落ごとの文字のまとまりが別々に残るので、段落の文字を全部つなげて比べる。
    const remoteParagraphs = () => (remote.project().content as Array<{ id: string; children?: Array<{ text?: string }> }>)
      .map((block) => `${block.id}:${(block.children ?? []).map((child) => child.text ?? "").join("")}`);
    await expect.poll(remoteParagraphs, { timeout: 30_000 }).toEqual([`p_body:${merged}`]);

    await app!.close(); app = undefined;
    page = await launch();
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first()).toHaveText(merged, { timeout: 30_000 });
    peer.destroy();
  } finally {
    await app?.close().catch(() => {});
    sockets.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    remote.destroy();
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
});
