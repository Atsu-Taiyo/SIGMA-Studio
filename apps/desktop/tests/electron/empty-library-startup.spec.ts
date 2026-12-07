import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";

const APP_ROOT = path.resolve(__dirname, "../..");
const PREPARED = existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")) && existsSync(path.join(APP_ROOT, "out/index.html"));

async function launch(env: Record<string, string>) {
  const app = await electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
  await expect(page.locator("[data-startup-splash]")).toHaveCount(0, { timeout: 60_000 });
  return { app, page };
}

/** 起動時に空の教材を作った回数 (MISS R3: 教材が残っている起動では増えない)。 */
function startupDocumentsCreated(profile: string): number {
  const log = path.join(profile, "data", "logs", "ledger.log");
  if (!existsSync(log)) return 0;
  return readFileSync(log, "utf8").split("\n").filter((line) => line.includes('"event":"startup-document-created"')).length;
}

async function listFileIds(page: Page): Promise<string[]> {
  return page.evaluate(() => window.desktopAPI!.storage.listFiles().then((files) => files.map((file) => file.fileId)));
}

/**
 * 起動直後の「無題の教材」に何も書かずに終了すると、その教材は片付けられる。次の起動で
 * 開ける教材が1つも無くても、空の教材で編集を始められ、書いたものは保存されて残る。
 * 以前は起動が「保存済み教材ファイルがありません」で止まり、題名を入れても保存できなかった。
 */
test("quitting with only an untouched new material still starts into a material that saves", async () => {
  test.skip(!PREPARED, "Build Electron and the static renderer first.");
  test.setTimeout(180_000);
  const root = mkdtempSync(path.join(tmpdir(), "sigma-empty-library-"));
  const profile = path.join(root, "profile");
  // The CI Mac uses an English OS locale; this test reads Japanese labels.
  mkdirSync(path.join(profile, "data"), { recursive: true });
  writeFileSync(path.join(profile, "data", "settings.json"), JSON.stringify({ uiLocale: "ja" }));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(env));
    await expect(page.getByRole("tab", { name: "無題の教材" })).toBeVisible();
    const [untouched] = await listFileIds(page);
    expect(untouched).toBeTruthy();
    expect(startupDocumentsCreated(profile)).toBe(0);
    await app.close();

    ({ app, page } = await launch(env));
    await expect.poll(() => listFileIds(page)).toHaveLength(1);
    const [blank] = await listFileIds(page);
    expect(blank).not.toBe(untouched);
    expect(startupDocumentsCreated(profile)).toBe(1);
    await expect(page.getByRole("tab", { name: "無題の教材" })).toBeVisible();
    await expect(page.getByText("保存済み教材ファイルがありません")).toHaveCount(0);

    const title = page.getByRole("textbox", { name: "教材タイトル" });
    await title.fill("起動し直して書いた教材");
    await title.press("Enter");
    await page.locator(".page-flow .ProseMirror").first().click();
    await page.keyboard.type("片付けのあとに書いた本文");
    await expect(page.getByText("このPCに自動保存済み")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("revisionを確認できない")).toHaveCount(0);
    await app.close();

    ({ app, page } = await launch(env));
    await expect(page.getByRole("tab", { name: "起動し直して書いた教材" })).toBeVisible();
    await expect(page.locator(".page-flow .ProseMirror").first()).toContainText("片付けのあとに書いた本文");
    expect(await listFileIds(page)).toEqual([blank]);
    expect(startupDocumentsCreated(profile)).toBe(1);
  } finally {
    await app?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
