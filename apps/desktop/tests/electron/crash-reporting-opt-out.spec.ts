import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";

import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";

import { handleSessionPrompts } from "./session-prompts";

/**
 * 「エラーの記録を送る」をオフにしている間に落ちた記録は、後でオンに戻しても送らず、手元 (CrashpadLocal) に残すこと。
 * オンの間に落ちた記録は、今までどおり次の起動で送ること。
 */

const APP_ROOT = path.resolve(__dirname, "../..");

async function startReceiver() {
  const bodies: string[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(chunk as Buffer));
    request.on("end", () => {
      const body = Buffer.concat(chunks);
      bodies.push((request.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body).toString("latin1"));
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return {
    bodies,
    dumps: () => bodies.filter(body => body.includes("event.minidump")).length,
    dsn: `http://publickey@127.0.0.1:${(server.address() as AddressInfo).port}/1`,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

test("a crash while reporting is off stays on this computer after reporting is turned back on", async () => {
  test.setTimeout(240_000);
  const root = mkdtempSync(path.join(os.tmpdir(), "sigma-crash-opt-out-"));
  const profile = path.join(root, "profile");
  const receiver = await startReceiver();
  const env: Record<string, string> = {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    SIGMA_STUDIO_USER_DATA_DIR: profile, SIGMA_STUDIO_CODEX_BIN: path.join(profile, "no-codex"),
    SIGMA_COLLABORATION_URL: "", SIGMA_SUPABASE_URL: "", SIGMA_SUPABASE_ANON_KEY: "",
    SIGMA_STUDIO_CRASH_REPORTING: "force", SIGMA_SENTRY_DSN: receiver.dsn,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  let app: ElectronApplication | undefined;
  const launch = async () => {
    app = await electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env, chromiumSandbox: true });
    const page = await app.firstWindow();
    await handleSessionPrompts(page);
    await page.waitForFunction(() => Boolean(window.desktopAPI?.diagnostics));
    return { app, page };
  };
  const crashMain = async (target: ElectronApplication) => {
    const closed = target.waitForEvent("close").catch(() => undefined);
    await target.evaluate(() => {
      setTimeout(() => process.crash(), 100);
    });
    await closed;
  };
  const dumpsIn = (name: string) => {
    const directory = path.join(profile, name);
    return existsSync(directory) ? readdirSync(directory, { recursive: true }).filter(file => String(file).endsWith(".dmp")).length : 0;
  };
  try {
    // 送る起動の途中でオフにし、画面のプロセスと main が落ちる。
    const first = await launch();
    const sessionFile = path.join(profile, "sentry", "session.json");
    await expect.poll(() => existsSync(sessionFile)).toBe(true);
    const { sid } = JSON.parse(readFileSync(sessionFile, "utf8")) as { sid: string };
    await first.page.evaluate(() => window.desktopAPI!.diagnostics!.setEnabled(false));
    await first.app.evaluate(({ BrowserWindow }) => {
      void new BrowserWindow({ show: false }).loadURL("chrome://crash").catch(() => {});
    });
    await expect.poll(() => dumpsIn("CrashpadLocal"), { timeout: 20_000 }).toBe(1);
    await crashMain(first.app);

    // オフのままの起動。どちらの記録も手元に移っている。
    const second = await launch();
    await expect.poll(() => dumpsIn("CrashpadLocal"), { timeout: 20_000 }).toBe(2);
    expect(dumpsIn("Crashpad")).toBe(0);
    await second.page.evaluate(() => window.desktopAPI!.diagnostics!.setEnabled(true));
    await second.app.close();

    // オンに戻した後の起動。今度はオンの間に落ちる。
    const third = await launch();
    await crashMain(third.app);
    await launch();
    await expect.poll(() => receiver.dumps(), { timeout: 60_000 }).toBe(1);
    await new Promise(resolve => setTimeout(resolve, 3000));
    expect(receiver.dumps()).toBe(1);
    expect(receiver.bodies.some(body => body.includes(sid))).toBe(false);
    expect(dumpsIn("CrashpadLocal")).toBe(2);
  } finally {
    await app?.close().catch(() => {});
    await receiver.close();
    rmSync(root, { recursive: true, force: true });
  }
});
