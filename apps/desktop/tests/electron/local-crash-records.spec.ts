import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";

const APP_ROOT = path.resolve(__dirname, "../..");

/**
 * エラーの記録を送らない起動 (DSN なし・開発版) で、画面のプロセスが落ちた理由が手元のログ
 * (userData/logs) に1度だけ残り、minidump が手元用のフォルダ (CrashpadLocal) に残ること。
 * Sentry が送る Crashpad には置かない。
 */
test("a renderer crash is recorded once in the local log and its dump stays out of Sentry's folder", async () => {
  const profile = await mkdtemp(path.join(os.tmpdir(), "sigma-process-gone-"));
  let app: ElectronApplication | undefined;
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.SIGMA_STUDIO_DEV_SERVER_URL;
    delete env.SIGMA_STUDIO_CRASH_REPORTING;
    env.SIGMA_STUDIO_USER_DATA_DIR = profile;
    env.HOME = path.join(profile, "home");
    env.USERPROFILE = env.HOME;
    await mkdir(env.HOME, { recursive: true });
    app = await electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env });
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.desktopAPI));

    expect(await app.evaluate(({ app: electronApp, crashReporter }) => ({
      dumps: electronApp.getPath("crashDumps"),
      uploads: crashReporter.getUploadToServer(),
    }))).toEqual({ dumps: path.join(profile, "CrashpadLocal"), uploads: false });

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.forcefullyCrashRenderer());
    const logsDir = path.join(profile, "logs");
    const readLog = async () => {
      const names = await readdir(logsDir).catch(() => [] as string[]);
      return (await Promise.all(names.map(name => readFile(path.join(logsDir, name), "utf8")))).join("\n");
    };
    await expect.poll(readLog, { timeout: 15_000 }).toMatch(/renderer gone: reason=\S+ exitCode=-?\d+/u);
    expect((await readLog()).match(/renderer.* gone/gu)).toHaveLength(1);
    const findDumps = async () => (await readdir(path.join(profile, "CrashpadLocal"), { recursive: true })).filter(name => name.endsWith(".dmp"));
    await expect.poll(async () => (await findDumps()).length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(existsSync(path.join(profile, "Crashpad"))).toBe(false);
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true });
  }
});
