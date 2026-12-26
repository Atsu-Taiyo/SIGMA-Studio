import { handleSessionPrompts } from "./session-prompts";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";

/**
 * Deleting the account from the account menu, through the real main, preload, IPC and sign-in storage,
 * against a loopback server that answers `/account/deletion` and `/account/delete` the way the sharing
 * server does (Internal docs/collaboration-account-deletion.md).
 *
 * First the server does not offer deletion yet (404): the dialog says nothing was deleted and where to ask,
 * and the account stays signed in. Then it does: the dialog lists the shared material other people are
 * members of and the subscription, needs a check for each, deletes, signs out, forgets the sign-in on
 * this PC, and goes back to the start. The material that is only on this PC stays.
 */
test("deletes the account from the account menu after confirming shared materials and the subscription", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const root = path.resolve(__dirname, "../..");
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-account-deletion-"));
  const directory = path.join(profile, "collaboration-v1");
  const actorId = randomUUID();
  const sharedMaterial = { catalogNodeId: randomUUID(), kind: "workspace", name: "数学科の共有ワークスペース", members: 2 };
  const state = { enabled: false, deleted: false };
  const requests: { method: string; url: string; body: unknown; authorization?: string }[] = [];
  const preview = () => ({
    ownedSharedMaterials: [sharedMaterial],
    subscription: { active: true, status: "active", proUntil: "2027-01-17T00:00:00Z" },
  });

  const server = createServer(async (request, response) => {
    const json = (value: unknown, status = 200) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    let text = "";
    for await (const chunk of request) text += chunk;
    const url = request.url ?? "";
    const body = text && request.headers["content-type"]?.startsWith("application/json") ? JSON.parse(text) : null;
    if (url.startsWith("/account/") || url.startsWith("/auth/v1/logout")) {
      requests.push({ method: request.method ?? "", url, body, authorization: request.headers.authorization });
    }
    if (url.startsWith("/auth/v1/logout")) return response.writeHead(204).end();
    if (url === "/catalog/capabilities") return json({ hierarchySharingEnabled: true, canStartDocumentShare: true, documentShareSource: "entitlement", canStartHierarchyShare: true, hierarchyShareSource: "entitlement" });
    if (url === "/catalog/delta") return json({ revision: 1, nodes: [], tombstones: [] });
    if (url === "/account/deletion" || url === "/account/delete") {
      if (!state.enabled) return json({ error: "NOT_FOUND" }, 404);
      if (url === "/account/deletion") return state.deleted ? json({ error: "ACCOUNT_DELETED" }, 410) : json(preview());
      if (state.deleted) return json({ deleted: true, alreadyDeleted: true });
      if (body?.confirm !== "delete-account") return json({ error: "CONFIRMATION_REQUIRED" }, 400);
      if (body.deleteSharedMaterials !== true) return json({ error: "OWNED_SHARED_MATERIALS", ...preview() }, 409);
      if (body.cancelSubscription !== true) return json({ error: "SUBSCRIPTION_ACTIVE", ...preview() }, 409);
      state.deleted = true;
      return json({ deleted: true, alreadyDeleted: false });
    }
    return json({ error: "NOT_FOUND" }, 404);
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
    await page.waitForFunction(() => Boolean(window.desktopAPI?.collaboration));
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    return page;
  };
  const toWorkspace = async (page: Page) => {
    const url = new URL(page.url());
    url.pathname = url.pathname.replace(/index\.html$/, "workspace.html");
    url.search = "";
    await page.goto(url.href);
  };
  try {
    let page = await launch();
    const localTitle = "この端末だけの教材";
    await page.evaluate(async (title) => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      const overview = await window.desktopAPI!.storage.getWorkspaceOverview();
      if (overview.state !== "ready") throw new Error("NO_LIBRARY");
      await window.desktopAPI!.storage.createDocument({ title, workspaceId: overview.overview.activeWorkspaceId });
    }, localTitle);
    // A signed-in account, stored the way main stores one (encrypted with the OS keychain).
    const encrypted = await app!.evaluate(({ safeStorage }, tokens) => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("SECURE_STORAGE_REQUIRED");
      return safeStorage.encryptString(JSON.stringify(tokens)).toString("base64");
    }, { access_token: "fixture-access", refresh_token: "fixture-refresh", expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600,
      user: { id: actorId, email: "teacher@example.com", displayName: "木村 先生" } });
    await app!.close(); app = undefined;
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "auth.enc"), encrypted, { mode: 0o600 });

    page = await launch();
    await toWorkspace(page);
    const account = page.getByRole("button", { name: "木村 先生 のアカウント" });
    await expect(account).toBeVisible({ timeout: 30_000 });

    // 1. The server does not offer deletion yet.
    await account.click();
    await page.getByRole("menu", { name: "木村 先生 のアカウント" }).getByRole("menuitem", { name: "アカウントを削除" }).click();
    let dialog = page.getByRole("dialog", { name: "アカウントを削除" });
    await expect(dialog.getByRole("alert")).toContainText("まだ使えません。何も削除していません。");
    await expect(dialog.getByRole("alert")).toContainText("X @chocoschools");
    await expect(dialog.getByRole("button", { name: "アカウントを削除" })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("account-deletion-unavailable.png") });
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(dialog).toBeHidden();
    await expect(account).toBeVisible();
    await access(path.join(directory, "auth.enc"));
    expect(requests.map((item) => `${item.method} ${item.url}`)).toEqual(["GET /account/deletion"]);
    expect(requests[0].authorization).toBe("Bearer fixture-access");

    // 2. The server offers it.
    state.enabled = true;
    await account.click();
    await page.getByRole("menu", { name: "木村 先生 のアカウント" }).getByRole("menuitem", { name: "アカウントを削除" }).click();
    dialog = page.getByRole("dialog", { name: "アカウントを削除" });
    await expect(dialog.getByText("削除されるもの")).toBeVisible();
    await expect(dialog.getByText("削除されないもの")).toBeVisible();
    await expect(dialog.getByText("この端末の中だけにある教材。ファイルはそのまま残ります。")).toBeVisible();
    await expect(dialog.getByTestId("account-deletion-shared")).toContainText("数学科の共有ワークスペース");
    await expect(dialog.getByTestId("account-deletion-shared")).toContainText("メンバー 2人");
    await expect(dialog.getByTestId("account-deletion-subscription")).toContainText("返金しません");
    const remove = dialog.getByRole("button", { name: "アカウントを削除" });
    await dialog.getByRole("checkbox", { name: "削除したアカウントは元に戻せないことを確かめました" }).check();
    await expect(remove).toBeDisabled();
    await dialog.getByRole("checkbox", { name: "メンバーがいる上の共有教材も削除します" }).check();
    await expect(remove).toBeDisabled();
    await dialog.getByRole("checkbox", { name: "購読をすぐに解約します" }).check();
    await expect(remove).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath("account-deletion-confirm.png") });
    await remove.click();

    // Signed out, the sign-in on this PC forgotten, back on the material list with the local material.
    await expect(page.getByRole("button", { name: "ログイン" })).toBeVisible({ timeout: 30_000 });
    await expect(account).toHaveCount(0);
    expect(page.url()).toMatch(/workspace(\.html)?/);
    await expect(page.getByText(localTitle).first()).toBeVisible();
    await expect(access(path.join(directory, "auth.enc"))).rejects.toThrow();
    const deletion = requests.find((item) => item.method === "POST" && item.url === "/account/delete");
    expect(deletion?.body).toEqual({ confirm: "delete-account", deleteSharedMaterials: true, cancelSubscription: true });
    expect(state.deleted).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("account-deletion-signed-out.png") });
  } finally {
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
