import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";

import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";
import JSZip from "jszip";

import { handleSessionPrompts } from "./session-prompts";

/**
 * 落ちたときとエラーの記録を、実アプリと手元の受け口 (仮の Sentry) で確かめる。
 * 開発版は送らないので、確認用の `SIGMA_STUDIO_CRASH_REPORTING=force` と仮の DSN で動かす。
 * 画面と main のエラー、画面のネイティブのクラッシュ、main のネイティブのクラッシュ (次の起動で送る)、
 * 送る中身からユーザー名・メール・教材の文字が消えていること、設定で切ったら送らないこと、手元のログを見る。
 */

const APP_ROOT = path.resolve(__dirname, "../..");
const MAIN_ENTRY = path.join(APP_ROOT, "dist-electron/main.cjs");
const DEV_URL = process.env.SIGMA_STUDIO_DEV_SERVER_URL;
const PREPARED = existsSync(MAIN_ENTRY) && existsSync(path.join(APP_ROOT, "dist-electron/crash-reporting-sentry.cjs"))
  && (Boolean(DEV_URL) || existsSync(path.join(APP_ROOT, "out/index.html")));
const OS_USER = os.userInfo().username;

interface Envelope {
  header: Record<string, unknown>;
  items: Array<{ header: Record<string, unknown>; payload: string }>;
  raw: string;
}

/** 受け取った envelope を、項目ごとに分ける (添付の minidump は中身を読まない)。 */
function parseEnvelope(body: Buffer): Envelope {
  const items: Envelope["items"] = [];
  let offset = body.indexOf(0x0a);
  const header = JSON.parse(body.subarray(0, offset).toString("utf8")) as Record<string, unknown>;
  offset += 1;
  while (offset < body.length) {
    const end = body.indexOf(0x0a, offset);
    if (end < 0) break;
    const itemHeader = JSON.parse(body.subarray(offset, end).toString("utf8")) as Record<string, unknown>;
    offset = end + 1;
    const length = typeof itemHeader.length === "number" ? itemHeader.length : (() => {
      const next = body.indexOf(0x0a, offset);
      return (next < 0 ? body.length : next) - offset;
    })();
    const payload = body.subarray(offset, offset + length);
    items.push({ header: itemHeader, payload: itemHeader.type === "attachment" ? `<${payload.length} bytes>` : payload.toString("utf8") });
    offset += length + 1;
  }
  return { header, items, raw: items.filter(item => item.header.type !== "attachment").map(item => item.payload).join("\n") };
}

function eventOf(envelope: Envelope): Record<string, unknown> | null {
  const item = envelope.items.find(entry => entry.header.type === "event");
  return item ? JSON.parse(item.payload) as Record<string, unknown> : null;
}

async function startFakeSentry(accept: (envelope: Envelope) => boolean = () => true) {
  const envelopes: Envelope[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(chunk as Buffer));
    request.on("end", () => {
      let body = Buffer.concat(chunks);
      if (request.headers["content-encoding"] === "gzip") body = gunzipSync(body);
      if (request.url?.includes("/envelope/")) {
        const envelope = parseEnvelope(body);
        if (!accept(envelope)) {
          request.socket.destroy();
          return;
        }
        envelopes.push(envelope);
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { envelopes, dsn: `http://publickey@127.0.0.1:${port}/1`, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

test("sends scrubbed error and crash reports, stops when turned off, and keeps a local log", async ({}, testInfo) => {
  test.skip(!PREPARED, "Build Electron and either the static renderer or a private development server first.");
  test.setTimeout(240_000);
  const root = mkdtempSync(path.join(os.tmpdir(), "sigma-crash-reporting-"));
  const profile = path.join(root, "profile");
  const sentry = await startFakeSentry();
  const env: Record<string, string> = {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    SIGMA_STUDIO_USER_DATA_DIR: profile, SIGMA_STUDIO_CODEX_BIN: path.join(profile, "no-codex"),
    SIGMA_COLLABORATION_URL: "", SIGMA_SUPABASE_URL: "", SIGMA_SUPABASE_ANON_KEY: "",
    SIGMA_STUDIO_CRASH_REPORTING: "force", SIGMA_SENTRY_DSN: sentry.dsn,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const launch = () => electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env, chromiumSandbox: true });
  const waitForEvent = async (predicate: (event: Record<string, unknown>, envelope: Envelope) => boolean) => {
    let found: { event: Record<string, unknown>; envelope: Envelope } | undefined;
    await expect.poll(() => {
      for (const envelope of sentry.envelopes) {
        const event = eventOf(envelope);
        if (event && predicate(event, envelope)) {
          found = { event, envelope };
          return true;
        }
      }
      return false;
    }, { timeout: 60_000 }).toBe(true);
    return found!;
  };
  const tagsOf = (event: Record<string, unknown>) => (event.tags ?? {}) as Record<string, string>;
  const expectScrubbed = (envelope: Envelope) => {
    expect(envelope.raw).not.toContain("hanako@example.com");
    expect(envelope.raw).not.toContain("二次関数の最大値");
    if (OS_USER.length >= 2) expect(envelope.raw).not.toMatch(new RegExp(`[\\\\/]${OS_USER}[\\\\/]`, "u"));
    expect(envelope.raw).not.toContain("\"ip_address\"");
  };
  let app: ElectronApplication | undefined;
  try {
    app = await launch();
    const page = await app.firstWindow();
    // 送る起動の minidump は Sentry が読む既定の場所。手元だけに残す場所 (CrashpadLocal) は使わない。
    expect(await app.evaluate(({ app: electronApp }) => electronApp.getPath("crashDumps"))).toBe(path.join(profile, "Crashpad"));
    await handleSessionPrompts(page);
    await page.evaluate(() => window.desktopAPI!.settings!.setUiLocale!("ja"));

    // 最初の起動で一度だけ知らせる。
    const notice = page.getByRole("dialog", { name: "エラーの記録を送ります" });
    await expect(notice).toBeVisible({ timeout: 60_000 });
    await page.screenshot({ path: testInfo.outputPath("first-run-notice.png") });
    await notice.getByRole("button", { name: "OK" }).click();
    await expect(notice).toBeHidden();
    await expect.poll(() => JSON.parse(readFileSync(path.join(profile, "data", "settings.json"), "utf8")).crashReportsNoticeShown).toBe(true);

    // 画面の捕まえていない例外。
    const home = os.homedir();
    await page.evaluate((homeDir) => {
      setTimeout(() => {
        throw new Error(`renderer failure for hanako@example.com at ${homeDir}/Documents/x.sigma: "二次関数の最大値を求めよ"`);
      });
    }, home);
    const renderer = await waitForEvent(event => JSON.stringify(event).includes("renderer failure"));
    expect(tagsOf(renderer.event)["event.process"]).toBe("renderer");
    expect(tagsOf(renderer.event).arch).toBe(process.arch);
    expect(renderer.event.release).toMatch(/^sigma-studio@0\.\d{4}\.\d+$/u);
    expect(renderer.event.user).toBeUndefined();
    expectScrubbed(renderer.envelope);
    writeFileSync(testInfo.outputPath("renderer-event.json"), JSON.stringify(renderer.event, null, 2));

    // main の捕まえていない Promise の失敗。
    await app.evaluate((_electron, homeDir) => {
      void Promise.reject(new Error(`main failure for hanako@example.com in ${homeDir}/Library/x.json`));
    }, home);
    const main = await waitForEvent(event => JSON.stringify(event).includes("main failure"));
    expect(tagsOf(main.event)["event.process"]).toBe("browser");
    expect(tagsOf(main.event)["os.platform"]).toBe(process.platform);
    expectScrubbed(main.envelope);
    writeFileSync(testInfo.outputPath("main-event.json"), JSON.stringify(main.event, null, 2));

    // 画面のネイティブのクラッシュ (minidump)。
    await app.evaluate(({ BrowserWindow }) => {
      const crasher = new BrowserWindow({ show: false });
      void crasher.loadURL("chrome://crash").catch(() => {});
    });
    const rendererCrash = await waitForEvent((event, envelope) => envelope.items.some(item => item.header.attachment_type === "event.minidump")
      && tagsOf(event)["event.process"] === "renderer");
    expect(tagsOf(rendererCrash.event).arch).toBe(process.arch);
    expectScrubbed(rendererCrash.envelope);

    writeFileSync(testInfo.outputPath("renderer-crash-event.json"), JSON.stringify(rendererCrash.event, null, 2));

    // 設定で切ったら、この起動のうちから何も送らない。切るのは設定画面のスイッチから。
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) if (!window.webContents.isCrashed()) window.webContents.send("menu:action", "open-settings");
    });
    const section = page.locator("#desktop-settings-diagnostics");
    await section.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("settings.png") });
    const toggle = section.getByRole("switch", { name: "エラーの記録を送る" });
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect.poll(() => JSON.parse(readFileSync(path.join(profile, "data", "settings.json"), "utf8")).crashReportsEnabled).toBe(false);

    // ログを書き出す (保存先の選択は OS の窓なので、選んだことにする)。
    const archive = path.join(root, "logs.zip");
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath })) as typeof dialog.showSaveDialog;
    }, archive);
    await section.getByRole("button", { name: "ログを書き出す" }).click();
    await expect(section.getByText("ログを書き出しました。")).toBeVisible();
    const zip = await JSZip.loadAsync(readFileSync(archive));
    const names = Object.keys(zip.files);
    expect(names).toContain("about.json");
    expect(names.some(name => /^logs\/sigma-studio-\d{4}-\d{2}-\d{2}\.log$/u.test(name))).toBe(true);
    const about = JSON.parse(await zip.file("about.json")!.async("string")) as Record<string, unknown>;
    expect(about).toMatchObject({ app: "Sigma Studio", platform: process.platform, arch: process.arch });
    expect(JSON.stringify(about)).not.toContain(os.homedir());
    await page.keyboard.press("Escape");
    const countBefore = sentry.envelopes.length;
    await page.evaluate(() => {
      setTimeout(() => {
        throw new Error("must not be sent");
      });
    });
    await page.waitForTimeout(3000);
    expect(sentry.envelopes.slice(countBefore).some(envelope => envelope.raw.includes("must not be sent"))).toBe(false);
    await page.evaluate(() => window.desktopAPI!.diagnostics!.setEnabled(true));
    writeFileSync(testInfo.outputPath("envelopes.txt"), sentry.envelopes.map(envelope => envelope.raw).join("\n----\n"));

    // main のネイティブのクラッシュは、次の起動で送る。
    await app.evaluate(() => {
      setTimeout(() => process.crash(), 100);
    });
    await app.waitForEvent("close").catch(() => {});
    app = await launch();
    await app.firstWindow();
    const mainCrash = await waitForEvent((event, envelope) => envelope.items.some(item => item.header.attachment_type === "event.minidump")
      && tagsOf(event)["event.process"] === "browser");
    expect(mainCrash.event.release).toMatch(/^sigma-studio@/u);
    expectScrubbed(mainCrash.envelope);
    writeFileSync(testInfo.outputPath("main-crash-event.json"), JSON.stringify(mainCrash.event, null, 2));
    await app.close();
    app = undefined;

    // 手元のログ。窓が消えた理由と、エラーが残り、ユーザー名は残らない。
    const logsDir = path.join(profile, "logs");
    const log = readdirSync(logsDir).filter(name => name.endsWith(".log")).map(name => readFileSync(path.join(logsDir, name), "utf8")).join("\n");
    expect(log).toContain("crash reporting: on");
    expect(log).toContain("renderer gone: reason=crashed");
    expect(existsSync(path.join(profile, "CrashpadLocal"))).toBe(false);
    expect(log).toContain("renderer failure for [email]");
    if (OS_USER.length >= 2) expect(log).not.toMatch(new RegExp(`[\\\\/]${OS_USER}[\\\\/]`, "u"));
  } finally {
    await app?.close().catch(() => {});
    await sentry.close();
    rmSync(root, { recursive: true, force: true });
  }
});


test("the reporting preference applies to queued reports as well as new reports", async () => {
  test.skip(!PREPARED, "Build Electron and either the static renderer or a private development server first.");
  const root = mkdtempSync(path.join(os.tmpdir(), "sigma-report-queue-"));
  const profile = path.join(root, "profile");
  const queuedMessage = "synthetic offline report";
  let offline = true;
  let attempts = 0;
  const sentry = await startFakeSentry(envelope => {
    if (!envelope.raw.includes(queuedMessage)) return true;
    attempts++;
    return !offline;
  });
  const env: Record<string, string> = {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    SIGMA_STUDIO_USER_DATA_DIR: profile,
    SIGMA_STUDIO_CODEX_BIN: path.join(profile, "no-codex"),
    SIGMA_COLLABORATION_URL: "", SIGMA_SUPABASE_URL: "", SIGMA_SUPABASE_ANON_KEY: "",
    SIGMA_STUDIO_CRASH_REPORTING: "force", SIGMA_SENTRY_DSN: sentry.dsn,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env, chromiumSandbox: true });
    const page = await app.firstWindow();
    await handleSessionPrompts(page);
    await app.evaluate((_electron, message) => {
      void Promise.reject(new Error(message));
    }, queuedMessage);
    await expect.poll(() => attempts, { timeout: 20_000 }).toBeGreaterThan(0);
    const queueDirectory = path.join(profile, "sentry", "queue");
    // Confirm that the artificial report has actually reached the persisted queue.
    // A failed request alone does not establish that the SDK has stored the envelope.
    await expect.poll(() => {
      try {
        const entries = JSON.parse(readFileSync(path.join(queueDirectory, "queue-v2.json"), "utf8")) as Array<{ id: string }>;
        return entries.some(entry => /^[a-f0-9]{32}$/u.test(entry.id)
          && existsSync(path.join(queueDirectory, entry.id))
          && readFileSync(path.join(queueDirectory, entry.id), "utf8").includes(queuedMessage));
      } catch {
        // The SDK may be writing the queue index while the assertion polls it.
        return false;
      }
    }, { timeout: 20_000 }).toBe(true);
    await page.evaluate(() => window.desktopAPI!.diagnostics!.setEnabled(false));
    offline = false;
    // The SDK's retry timer starts at five seconds. Wait long enough for a normal retry
    // and for a pending successful session request to trigger a queue flush.
    await page.waitForTimeout(12_000);
    expect(sentry.envelopes.some(envelope => envelope.raw.includes(queuedMessage))).toBe(false);

    await page.evaluate(() => window.desktopAPI!.diagnostics!.setEnabled(true));
    const enabledMessage = "synthetic report after enable";
    await app.evaluate((_electron, message) => {
      void Promise.reject(new Error(message));
    }, enabledMessage);
    await expect.poll(() => sentry.envelopes.some(envelope => envelope.raw.includes(enabledMessage)), { timeout: 20_000 }).toBe(true);
  } finally {
    await app?.close().catch(() => {});
    await sentry.close();
    rmSync(root, { recursive: true, force: true });
  }
});
