import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";

import { _electron as electron, chromium, expect, test, type Browser, type ElectronApplication, type Page } from "@playwright/test";

/**
 * 画面のプロセスを実際に落とし、案内が出て、開き直すと保存済みの内容が戻ることを確かめる。
 * Playwright の Page は落ちた後は使えないので、落ちた後の画面には CDP でつなぎ直して操作する。
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const PREPARED = existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")) && existsSync(path.join(APP_ROOT, "out/index.html"));

interface Session {
  app: ElectronApplication;
  page: Page;
  profile: string;
  /** 落ちた後に、窓の今の画面へつなぎ直す。 */
  reconnect(): Promise<Page>;
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

async function withApp(
  options: { settings?: Record<string, unknown>; env?: Record<string, string> },
  run: (session: Session) => Promise<void>,
): Promise<void> {
  const profile = await mkdtemp(path.join(os.tmpdir(), "sigma-renderer-crash-"));
  const browsers: Browser[] = [];
  let app: ElectronApplication | undefined;
  try {
    await mkdir(path.join(profile, "data"), { recursive: true });
    await writeFile(path.join(profile, "data/settings.json"), JSON.stringify({ uiLocale: "ja", crashReportsNoticeShown: true, ...options.settings }));
    const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.SIGMA_STUDIO_DEV_SERVER_URL;
    delete env.SIGMA_STUDIO_CRASH_REPORTING;
    Object.assign(env, {
      SIGMA_STUDIO_USER_DATA_DIR: profile, SIGMA_STUDIO_CODEX_BIN: path.join(profile, "no-codex"),
      SIGMA_COLLABORATION_URL: "", SIGMA_SUPABASE_URL: "", SIGMA_SUPABASE_ANON_KEY: "", ...options.env,
    });
    const port = await freePort();
    app = await electron.launch({ args: [`--remote-debugging-port=${port}`, APP_ROOT], cwd: APP_ROOT, env });
    const page = await app.firstWindow({ timeout: 60_000 });
    await page.evaluate(() => {
      localStorage.setItem("sigma-studio:ui-locale", "ja");
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
    });
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await expect(body(page)).toBeVisible({ timeout: 60_000 });
    await run({
      app, page, profile,
      async reconnect() {
        const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
        browsers.push(browser);
        const current = browser.contexts().flatMap(context => context.pages()).find(candidate => candidate.url().startsWith("file:"));
        if (!current) throw new Error("the window has no page");
        return current;
      },
    });
  } finally {
    for (const browser of browsers) await browser.close().catch(() => undefined);
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
  }
}

const body = (page: Page) => page.locator(".page-flow .ProseMirror").first();

/** 見えている窓の画面のプロセスを落とす。 */
const crashWindow = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => {
  BrowserWindow.getAllWindows()[0]!.webContents.forcefullyCrashRenderer();
});

const currentRoute = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => {
  const contents = BrowserWindow.getAllWindows()[0]?.webContents;
  return contents && !contents.isCrashed() && !contents.isLoading() ? new URL(contents.getURL()).pathname.split("/").at(-1) : null;
});

async function crashAndSeeNotice(session: Session): Promise<{ page: Page; notice: ReturnType<Page["getByTestId"]> }> {
  await crashWindow(session.app);
  await expect.poll(() => currentRoute(session.app)).toBe("recovery.html");
  const page = await session.reconnect();
  const notice = page.getByTestId("renderer-crash-notice");
  await expect(notice).toBeVisible();
  return { page, notice };
}

async function savedText(profile: string): Promise<string> {
  const data = path.join(profile, "data");
  const library = JSON.parse(await readFile(path.join(data, "library.json"), "utf8")) as { files: { documentPath: string }[] };
  return (await Promise.all(library.files.map(file => readFile(path.join(data, file.documentPath), "utf8")))).join("\n");
}

/** 仮の Sentry。受け取った本文だけを残す。 */
async function startReportSink() {
  const reports: string[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(chunk as Buffer));
    request.on("end", () => {
      const raw = Buffer.concat(chunks);
      reports.push((request.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw).toString("latin1"));
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return {
    crashes: () => reports.filter(report => report.includes("event.minidump")).length,
    dsn: `http://publickey@127.0.0.1:${(server.address() as AddressInfo).port}/1`,
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

test.beforeEach(() => {
  test.skip(!PREPARED, "Build Electron and the static renderer first (pnpm run electron:prepare).");
  test.setTimeout(180_000);
});

test("a crashed editor explains itself, reopens the saved material, and still reports the crash once", async ({}, testInfo) => {
  const sink = await startReportSink();
  try {
    await withApp({ env: { SIGMA_STUDIO_CRASH_REPORTING: "force", SIGMA_SENTRY_DSN: sink.dsn } }, async (session) => {
      await body(session.page).click();
      await session.page.keyboard.type("kept after the crash");
      await expect.poll(() => savedText(session.profile)).toContain("kept after the crash");

      const { page, notice } = await crashAndSeeNotice(session);
      await expect(notice.getByRole("heading", { name: "画面が止まりました" })).toBeVisible();
      await expect(notice).toContainText("保存済みの内容は残っています。");
      await expect(notice).toContainText("止まる直前の編集は、保存されていないことがあります。");
      await expect(notice.getByRole("button", { name: "教材一覧を開く" })).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath("notice.png") });
      await expect.poll(sink.crashes, { timeout: 60_000 }).toBe(1);

      await notice.getByRole("button", { name: "もう一度開く" }).click();
      await expect(body(page)).toContainText("kept after the crash", { timeout: 60_000 });
      // 開き直した画面で続きを書けて、保存もされる。
      await body(page).click();
      await page.keyboard.type("and goes on ");
      await expect.poll(() => savedText(session.profile)).toContain("and goes on");
      expect(sink.crashes()).toBe(1);
    });
  } finally {
    await sink.close();
  }
});

test("with reporting off, a second crash right after reopening waits and offers the library instead", async ({}, testInfo) => {
  await withApp({ settings: { crashReportsEnabled: false } }, async (session) => {
    const first = await crashAndSeeNotice(session);
    await first.notice.getByRole("button", { name: "もう一度開く" }).click();
    await expect(body(first.page)).toBeVisible({ timeout: 60_000 });

    const second = await crashAndSeeNotice(session);
    await expect(second.notice.getByRole("heading", { name: "もう一度開いた後、また画面が止まりました" })).toBeVisible();
    await second.page.screenshot({ path: testInfo.outputPath("repeated.png") });
    // 利用者が選ぶまで、自分では開き直さない。
    await second.page.waitForTimeout(3_000);
    expect(await currentRoute(session.app)).toBe("recovery.html");

    await second.notice.getByRole("button", { name: "教材一覧を開く" }).click();
    await expect.poll(() => currentRoute(session.app), { timeout: 30_000 }).toBe("workspace.html");
  });
});

test("when the notice's own process is gone too, the app asks without a page", async () => {
  await withApp({}, async (session) => {
    await session.app.evaluate(({ dialog }) => {
      const state = globalThis as { asked?: number };
      state.asked = 0;
      // eslint-disable-next-line no-restricted-properties -- 最後の手段の確認に、利用者の代わりに答える。
      dialog.showMessageBox = (async () => { state.asked! += 1; return { response: 0, checkboxChecked: false }; }) as typeof dialog.showMessageBox;
    });
    await crashAndSeeNotice(session);
    await crashWindow(session.app);
    await expect.poll(() => currentRoute(session.app), { timeout: 30_000 }).toBe("index.html");
    expect(await session.app.evaluate(() => (globalThis as { asked?: number }).asked)).toBe(1);
    await expect(body(await session.reconnect())).toBeVisible({ timeout: 60_000 });
  });
});

test("another window's crash leaves the editor alone", async () => {
  await withApp({}, async ({ app, page }) => {
    await body(page).click();
    await page.keyboard.type("still here");
    const gone = await app.evaluate(async ({ BrowserWindow }) => {
      const other = new BrowserWindow({ show: false });
      await other.loadURL("data:text/html,other");
      const reason = new Promise<string>(resolve => other.webContents.once("render-process-gone", (_event, details) => resolve(details.reason)));
      other.webContents.forcefullyCrashRenderer();
      const result = await reason;
      await new Promise(resolve => setTimeout(resolve, 1_000));
      const routes = BrowserWindow.getAllWindows().map(window => window.webContents.getURL());
      other.destroy();
      return { result, notices: routes.filter(url => url.includes("recovery")).length };
    });
    expect(gone.result).not.toBe("clean-exit");
    expect(gone.notices).toBe(0);
    await expect(body(page)).toContainText("still here");
  });
});

test("a window that is closing shows no notice, and the notice itself closes at once", async () => {
  await withApp({}, async (session) => {
    // 閉じる依頼を送った直後に落とす。案内へ移らずに窓が閉じる。
    const visited = await session.app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      const urls: string[] = [];
      window.webContents.on("did-start-navigation", event => { urls.push(event.url); });
      const closed = new Promise<void>(resolve => window.once("closed", () => resolve()));
      window.close();
      window.webContents.forcefullyCrashRenderer();
      await closed;
      return urls;
    });
    expect(visited).toEqual([]);
  });

  await withApp({}, async (session) => {
    await crashAndSeeNotice(session);
    const elapsed = await session.app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      const closed = new Promise<void>(resolve => window.once("closed", () => resolve()));
      const started = Date.now();
      window.close();
      await closed;
      return Date.now() - started;
    });
    // 編集画面の返事を待つ上限 (3秒) を待たない。
    expect(elapsed).toBeLessThan(2_500);
  });
});
