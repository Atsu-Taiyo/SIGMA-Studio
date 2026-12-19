import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";

const APP_ROOT = path.resolve(__dirname, "../..");

/**
 * 画面のプロセスが落ちたとき、理由がデータフォルダの logs/process-gone.jsonl に残り、
 * 手元だけのクラッシュダンプの置き場 (Crashpad) ができていること。配布版には端末が無いので、
 * Windows で窓が消える報告を調べるにはこれが要る。
 */
test("a renderer crash is recorded in the data folder and crash dumps stay local", async () => {
  const profile = await mkdtemp(path.join(os.tmpdir(), "sigma-process-gone-"));
  let app: ElectronApplication | undefined;
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.SIGMA_STUDIO_DEV_SERVER_URL;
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
    }))).toEqual({ dumps: path.join(profile, "Crashpad"), uploads: false });

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.forcefullyCrashRenderer());
    const log = path.join(profile, "data", "logs", "process-gone.jsonl");
    await expect.poll(async () => readFile(log, "utf8").catch(() => ""), { timeout: 15_000 }).toContain("\"kind\":\"renderer\"");
    const entry = JSON.parse((await readFile(log, "utf8")).trim().split("\n")[0]) as { reason: string; exitCode: number };
    expect(typeof entry.reason).toBe("string");
    expect(await readdir(profile)).toContain("Crashpad");
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true });
  }
});
