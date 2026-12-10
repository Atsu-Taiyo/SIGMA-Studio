import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import type { SigmaDocument } from "@/features/document";

const APP_ROOT = path.resolve(__dirname, "../..");
const MAIN_ENTRY = path.join(APP_ROOT, "dist-electron/main.cjs");
const DEV_URL = process.env.SIGMA_STUDIO_DEV_SERVER_URL;
const PREPARED = existsSync(MAIN_ENTRY) && (Boolean(DEV_URL) || existsSync(path.join(APP_ROOT, "out/index.html")));
const BODY = ".page-flow .ProseMirror";

function material(title: string, text: string): string {
  const document: SigmaDocument = {
    version: "2.0", docId: "published-material", metadata: { title },
    content: [{ type: "paragraph", id: "paragraph", children: [{ type: "text", text }] }],
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
  };
  return JSON.stringify(document);
}

/** A material that points at an image in shared storage instead of carrying it. */
const SHARED_IMAGE = "sigma-doc-storage://0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
function withSharedImage(title: string, text: string): string {
  return JSON.stringify({
    ...JSON.parse(material(title, text)),
    pageLayout: { overlay: { overlaySnapshot: {
      version: 1,
      shapes: [{ id: "shape_image", type: "image", x: 120, y: 160, props: { assetId: "asset_shared", w: 160, h: 120 } }],
      assets: { asset_shared: { id: "asset_shared", type: "image", props: { w: 160, h: 120, name: "figure.png", isAnimated: false, mimeType: "image/png", src: SHARED_IMAGE, fileSize: 10 } } },
    } } },
  });
}

/** A stand-in for the public site. Only a test's own launch environment trusts its loopback origin. */
async function startServers() {
  const requests: string[] = [];
  const untrustedRequests: string[] = [];
  const untrusted = http.createServer((request, response) => { untrustedRequests.push(request.url ?? ""); response.end(material("別の配り元", "UNTRUSTED")); });
  await new Promise<void>((resolve) => untrusted.listen(0, "127.0.0.1", resolve));
  const untrustedOrigin = `http://127.0.0.1:${(untrusted.address() as AddressInfo).port}`;
  const site = http.createServer((request, response) => {
    requests.push(request.url ?? "");
    const send = (status: number, headers: http.OutgoingHttpHeaders, body?: string) => { response.writeHead(status, headers); response.end(body); };
    switch (request.url) {
      // Firebase Hosting serves `.sigma` as text/plain; the app must not depend on the type.
      case "/m/startup.sigma": return send(200, { "Content-Type": "text/plain; charset=utf-8" }, material("リンク 起動", "LINK_STARTUP"));
      case "/m/moved.sigma": return send(301, { Location: "/m/open-url.sigma" });
      case "/m/open-url.sigma": return send(200, { "Content-Type": "application/x-sigma-studio" }, material("リンク open-url", "LINK_OPEN_URL"));
      case "/m/shared-image.sigma": return send(200, { "Content-Type": "application/x-sigma-studio" }, withSharedImage("共有画像つき", "LINK_SHARED_IMAGE"));
      case "/m/away.sigma": return send(302, { Location: `${untrustedOrigin}/m/startup.sigma` });
      case "/m/broken.sigma": return send(200, { "Content-Type": "text/html" }, "<!doctype html><p>not a material</p>");
      case "/m/large.sigma": {
        response.writeHead(200, { "Content-Type": "application/x-sigma-studio" });
        const chunk = "x".repeat(1024 * 1024);
        for (let index = 0; index < 17; index += 1) response.write(chunk);
        return void response.end();
      }
      default: return send(404, { "Content-Type": "text/html" }, "<h1>Not Found</h1>");
    }
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  return {
    origin, untrustedOrigin, requests, untrustedRequests,
    close: async () => {
      for (const server of [site, untrusted]) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    },
  };
}

const link = (url: string) => `sigma-studio://open?url=${encodeURIComponent(url)}`;

function launchEnv(profile: string, origins?: string): Record<string, string> {
  // The CI machines use an English OS locale; this test reads Japanese labels.
  mkdirSync(path.join(profile, "data"), { recursive: true });
  writeFileSync(path.join(profile, "data", "settings.json"), JSON.stringify({ uiLocale: "ja" }));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_MATERIAL_LINK_ORIGINS;
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  if (origins) env.SIGMA_STUDIO_MATERIAL_LINK_ORIGINS = origins;
  return env;
}

async function openUrl(app: ElectronApplication, url: string): Promise<void> {
  await app.evaluate(({ app }, value) => { app.emit("open-url", { preventDefault() {} }, value); }, url);
}

async function expectOpened(page: Page, text: string, host: string): Promise<void> {
  const dialog = page.getByRole("dialog", { name: "教材を開きました", exact: true });
  await expect(dialog).toBeVisible({ timeout: 60_000 });
  await expect(dialog.locator("[data-new-material-source]")).toHaveText(host);
  await expect(dialog).toContainText("サイトの教材と、このPCのほかの教材は変わりません。");
  await expect(page.locator(BODY).first()).toContainText(text);
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function expectRefused(page: Page, message: string, host: string | null): Promise<void> {
  const dialog = page.getByRole("dialog", { name: "教材を開けませんでした", exact: true });
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  await expect(dialog).toContainText(message);
  await expect(dialog).toContainText("サイトから教材ファイル（.sigma）をダウンロードし、ファイルを開いて使うこともできます。");
  if (host === null) await expect(dialog.locator("[data-material-link-source]")).toHaveCount(0);
  else await expect(dialog.locator("[data-material-link-source]")).toHaveText(host);
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(dialog).toBeHidden();
}

const titles = (page: Page) => page.evaluate(async () => (await window.desktopAPI!.storage.listFiles()).map((file) => file.title).sort());

test("opens public materials from links at startup, through open-url and a second instance, each as a new local copy", async () => {
  test.skip(!PREPARED, "Build Electron and either the static renderer or a private development server first.");
  test.setTimeout(240_000);
  const root = mkdtempSync(path.join(os.tmpdir(), "sigma-material-link-"));
  const servers = await startServers();
  const host = new URL(servers.origin).host;
  const env = launchEnv(path.join(root, "profile"), servers.origin);
  let app: ElectronApplication | undefined;
  try {
    // A cold start with the link in argv: how Windows and Linux deliver it.
    app = await electron.launch({ args: [APP_ROOT, link(`${servers.origin}/m/startup.sigma`)], cwd: APP_ROOT, env, chromiumSandbox: true });
    const page = await app.firstWindow();
    await expectOpened(page, "LINK_STARTUP", host);
    await expect(page.locator("[data-startup-splash]")).toHaveCount(0, { timeout: 30_000 });
    const [startupCopy] = (await page.evaluate(() => window.desktopAPI!.storage.listFiles())).filter((file) => file.title === "リンク 起動");
    expect(startupCopy).toBeDefined();
    expect(startupCopy.docId).not.toBe("published-material");
    await page.locator(BODY).first().click();
    await page.keyboard.press("End");
    await page.keyboard.type(" EDIT_AFTER_LINK");

    // macOS delivers links through open-url. A redirect inside the trusted origin is followed.
    await openUrl(app, link(`${servers.origin}/m/moved.sigma`));
    await expectOpened(page, "LINK_OPEN_URL", host);

    // A real second process hands its link to this one (Windows and Linux while the app is running).
    // The same link again makes another copy and leaves the edited first copy alone.
    // The link ends in `.sigma`, but it is never read as a file next to the second process's working directory.
    await page.evaluate(() => {
      const shown: string[] = [];
      (window as Window & { linkReadAsFile?: string[] }).linkReadAsFile = shown;
      const check = (text: string | null) => { if (text && /sigma-studio:|ファイルを読み込めませんでした/.test(text)) shown.push(text); };
      new MutationObserver((records) => {
        for (const record of records) {
          if (record.type === "characterData") check(record.target.textContent);
          for (const node of record.addedNodes) check(node.textContent);
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    const executable = await app.evaluate(() => process.execPath);
    await new Promise<void>((resolve, reject) => {
      const child = spawn(executable, [APP_ROOT, link(`${servers.origin}/m/startup.sigma`)], {
        cwd: root, env: { ...env, NODE_ENV: process.env.NODE_ENV ?? "" }, stdio: ["ignore", "ignore", "pipe"],
      });
      let stderr = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-16_384); });
      const timer = setTimeout(() => { child.kill(); reject(new Error(`Secondary launch did not exit\n${stderr}`)); }, 30_000);
      child.once("error", (error) => { clearTimeout(timer); reject(error); });
      child.once("close", (code, signal) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`Secondary exit ${code}, signal ${signal}\n${stderr}`));
      });
    });
    await expectOpened(page, "LINK_STARTUP", host);
    // The library gives the second copy its own name, as it does for any other duplicate title.
    expect((await titles(page)).filter((title) => title.startsWith("リンク"))).toEqual(["リンク open-url", "リンク 起動", "リンク 起動-2"]);
    // Every copy goes to the one workspace made for public materials, not to the workspace the library started with.
    const placed = await page.evaluate(async () => {
      const overview = await window.desktopAPI!.storage.getWorkspaceOverview();
      if (overview.state !== "ready") throw new Error("NO_LIBRARY");
      const files = await window.desktopAPI!.storage.listFiles();
      return { files: files.map((file) => ({ fileId: file.fileId, title: file.title, workspaceId: file.workspaceId })), workspaces: overview.overview.workspaces.map((workspace) => ({ id: workspace.id, name: workspace.name, linkedMaterials: workspace.linkedMaterials })) };
    });
    const linkPlaces = new Set(placed.files.filter((file) => file.title.startsWith("リンク")).map((file) => file.workspaceId));
    expect(linkPlaces.size).toBe(1);
    const [linkPlace] = linkPlaces;
    expect(placed.workspaces.find((workspace) => workspace.id === linkPlace)).toEqual({ id: linkPlace, name: "リンクから開いた教材", linkedMaterials: true });
    expect(placed.workspaces.filter((workspace) => workspace.id !== linkPlace)).not.toHaveLength(0);
    expect(placed.workspaces.filter((workspace) => workspace.linkedMaterials)).toHaveLength(1);
    // The safe-side paths of that place (R3) do not fire on the normal path.
    const ledger = path.join(root, "profile", "data", "logs", "ledger.log");
    expect(existsSync(ledger) ? readFileSync(ledger, "utf8") : "").not.toMatch(/linked-material-(?:catalog-unread|workspace-unmarked)/);
    const savedFirst = await page.evaluate((fileId) => window.desktopAPI!.storage.loadDocument(fileId), startupCopy.fileId);
    expect(JSON.stringify(savedFirst)).toContain("EDIT_AFTER_LINK");
    // Only the secondary's primary downloaded: one request for each open, none from the exiting process.
    expect(servers.requests.filter((url) => url === "/m/startup.sigma")).toHaveLength(2);
    expect(await page.evaluate(() => (window as Window & { linkReadAsFile?: string[] }).linkReadAsFile)).toEqual([]);

    // A material that points at shared storage opens without that image: nothing asks the shared server for it
    // or reads the shared session cache, and the copy keeps no reference to it.
    await app.evaluate(({ protocol }) => {
      const requests: string[] = [];
      (globalThis as typeof globalThis & { sharedStorageRequests?: string[] }).sharedStorageRequests = requests;
      protocol.unhandle("sigma-doc-storage");
      protocol.handle("sigma-doc-storage", (request) => { requests.push(request.url); return new Response(null, { status: 404 }); });
    });
    await openUrl(app, link(`${servers.origin}/m/shared-image.sigma`));
    await expectOpened(page, "LINK_SHARED_IMAGE", host);
    await expect(page.locator('[data-overlay-shape-id="shape_image"]').first()).toBeAttached({ timeout: 30_000 });
    const [imageCopy] = (await page.evaluate(() => window.desktopAPI!.storage.listFiles())).filter((file) => file.title === "共有画像つき");
    expect(JSON.stringify(await page.evaluate((fileId) => window.desktopAPI!.storage.loadDocument(fileId), imageCopy.fileId))).not.toContain("sigma-doc-storage:");
    expect(await app.evaluate(() => (globalThis as typeof globalThis & { sharedStorageRequests?: string[] }).sharedStorageRequests)).toEqual([]);

    // Refused links: nothing is requested from other origins and no material is created.
    const before = await titles(page);
    const untrustedHost = new URL(servers.untrustedOrigin).host;
    const localFile = path.join(root, "local.sigma");
    writeFileSync(localFile, material("ローカル", "LOCAL_FILE"));
    await openUrl(app, link(`https://${untrustedHost}/m/startup.sigma`));
    await expectRefused(page, "この配り元の教材は、リンクからは開けません。", untrustedHost);
    await openUrl(app, link(`${servers.untrustedOrigin}/m/startup.sigma`));
    await expectRefused(page, "安全な接続（https）で配られている教材だけを開けます。", untrustedHost);
    await openUrl(app, link(pathToFileURL(localFile).href));
    await expectRefused(page, "安全な接続（https）で配られている教材だけを開けます。", null);
    await openUrl(app, link(`${servers.origin}/m/away.sigma`));
    await expectRefused(page, "教材の置き場所が、開けない場所へ移されていました。", host);
    await openUrl(app, link(`${servers.origin}/m/large.sigma`));
    await expectRefused(page, "教材ファイルが大きすぎます（上限は16MB）。", host);
    await openUrl(app, link(`${servers.origin}/m/broken.sigma`));
    await expectRefused(page, "SIGMA Studio の教材ファイルとして読めませんでした。", host);
    await openUrl(app, link(`${servers.origin}/m/missing.sigma`));
    await expectRefused(page, "配り元に教材が見つかりませんでした。", host);
    await openUrl(app, link(`${servers.origin}/m/notes.txt`));
    await expectRefused(page, "リンクが教材ファイル（.sigma）を指していません。", host);
    // An open link without exactly one url is refused too, with no source to name.
    for (const malformed of [
      "sigma-studio://open",
      "sigma-studio://open?url=",
      `${link(`${servers.origin}/m/startup.sigma`)}&url=${encodeURIComponent(`${servers.origin}/m/moved.sigma`)}`,
    ]) {
      await openUrl(app, malformed);
      await expectRefused(page, "リンクの形が正しくありません。", null);
    }
    expect(servers.untrustedRequests).toEqual([]);
    expect(servers.requests).not.toContain("/m/notes.txt");
    expect(servers.requests.filter((url) => url === "/m/startup.sigma")).toHaveLength(2);
    expect(await titles(page)).toEqual(before);
    await expect(page.locator(BODY).first()).toContainText("LINK_SHARED_IMAGE");
    await expect(page.locator('[data-testid="app-crash-screen"]')).toHaveCount(0);

    // The workspace for public materials cannot be shared: the sharing dialog says why and offers no start.
    await page.getByRole("button", { name: "ワークスペース", exact: true }).and(page.locator(".workspace-open-button")).click();
    await page.locator("#workspace-sidebar").getByRole("button", { name: "リンクから開いた教材", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "共有する" }).click();
    const sharing = page.getByRole("dialog", { name: "「リンクから開いた教材」を共有" });
    await expect(sharing).toContainText("公開サイトのリンクから開いた教材を入れるワークスペースは、その中のフォルダも含めて共有できません。共有したい教材は、ほかのワークスペースへ移してから共有してください。");
    await expect(sharing.getByRole("button", { name: "共有を開始" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(sharing).toHaveCount(0);
    // Its materials move to my other workspaces as any other material does.
    const [destination] = placed.workspaces.filter((workspace) => workspace.id !== linkPlace);
    const moving = placed.files.find((file) => file.title === "リンク open-url")!;
    expect((await page.evaluate(([fileId, workspaceId]) => window.desktopAPI!.storage.moveFileToWorkspace(fileId, workspaceId), [moving.fileId, destination.id] as const)).state).toBe("ready");
    const moved = (await page.evaluate(() => window.desktopAPI!.storage.listFiles())).find((file) => file.fileId === moving.fileId);
    expect(moved?.workspaceId).toBe(destination.id);
    expect(JSON.stringify(await page.evaluate((fileId) => window.desktopAPI!.storage.loadDocument(fileId), moving.fileId))).toContain("LINK_OPEN_URL");
  } finally {
    await app?.close();
    await servers.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("does not trust a local test server unless the launch adds it", async () => {
  test.skip(!PREPARED, "Build Electron and either the static renderer or a private development server first.");
  test.setTimeout(150_000);
  const root = mkdtempSync(path.join(os.tmpdir(), "sigma-material-link-default-"));
  const servers = await startServers();
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env: launchEnv(path.join(root, "profile")), chromiumSandbox: true });
    const page = await app.firstWindow();
    await expect(page.locator("[data-startup-splash]")).toHaveCount(0, { timeout: 60_000 });
    const before = await titles(page);
    await openUrl(app, link(`${servers.origin}/m/startup.sigma`));
    await expectRefused(page, "安全な接続（https）で配られている教材だけを開けます。", new URL(servers.origin).host);
    expect(servers.requests).toEqual([]);
    expect(await titles(page)).toEqual(before);
  } finally {
    await app?.close();
    await servers.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
