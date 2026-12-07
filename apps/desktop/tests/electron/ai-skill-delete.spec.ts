import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type Locator, type TestInfo } from "@playwright/test";

const APP_ROOT = path.resolve(__dirname, "../..");

// AI設定のスキルを削除する: 一覧の「削除」は無彩色 (ホバーで赤) のまま、確認ダイアログの「削除する」だけが
// はじめから赤い面 (`Button` の `danger-solid`) で出ること、押すと実際にスキルが消えることを実アプリで確かめる。
// AIのCLIは使わない (実在しないパスを指す)。

async function keep(testInfo: TestInfo, name: string, target: Locator) {
  const body = await target.screenshot();
  writeFileSync(testInfo.outputPath(`${name}.png`), body);
  await testInfo.attach(name, { body, contentType: "image/png" });
}

function launchEnv(profile: string): Record<string, string> {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  const missing = path.join(profile, "missing-cli");
  env.SIGMA_STUDIO_CODEX_BIN = `${missing}-codex`;
  env.SIGMA_STUDIO_CLAUDE_BIN = `${missing}-claude`;
  env.SIGMA_STUDIO_ANTIGRAVITY_BIN = `${missing}-agy`;
  return env;
}

test.skip(!existsSync(path.join(APP_ROOT, "out", "index.html")), "run `pnpm run electron:prepare` first");

test("the skill delete confirmation shows a red run button and deletes the skill", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const profile = mkdtempSync(path.join(os.tmpdir(), "sigma-delete-confirm-"));
  mkdirSync(path.join(profile, "data"), { recursive: true });
  writeFileSync(path.join(profile, "data", "settings.json"), JSON.stringify({ uiLocale: "ja" }));
  const app = await electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env: launchEnv(profile) });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.desktopAPI));
    await page.evaluate(() => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
    });
    await page.reload();
    await expect(page.locator(".startup-splash")).toBeHidden();
    await page.getByRole("button", { name: "AI", exact: true }).click();
    await page.getByRole("menuitem", { name: "AI設定", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "AI設定", exact: true });
    await settings.getByRole("button", { name: "スキル", exact: true }).first().click();
    await settings.getByRole("button", { name: "スキルを追加" }).click();
    await settings.getByPlaceholder("スキル名（例: 図の作図ルール）").fill("確認用スキル");
    await settings.getByPlaceholder("このスキルをいつ使うかを一言で").fill("削除の確認を試すとき");
    await settings.getByPlaceholder("AIに従わせる手順やルールをMarkdownで書けます。").fill("テスト用の本文");
    await settings.getByRole("button", { name: "保存", exact: true }).click();

    const openDelete = settings.locator('footer button[data-tone="danger"]', { hasText: "削除" });
    await expect(openDelete).toBeVisible();
    // ダイアログを開くボタンは無彩色のまま (ホバーで赤)。
    const restBg = await openDelete.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(restBg).toBe("rgb(255, 255, 255)");
    await openDelete.click();

    const confirm = page.getByRole("dialog", { name: "スキルを削除" });
    await expect(confirm).toBeVisible();
    const run = confirm.getByRole("button", { name: "削除する" });
    await expect(run).toHaveAttribute("data-tone", "danger-solid");
    const colors = () => run.evaluate((el) => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, color: s.color, border: s.borderTopColor };
    });
    // `--danger` (#B42318) の面に白い文字。色の切り替えには短いトランジションがあるので、落ち着くまで待つ。
    await expect.poll(colors).toEqual({ bg: "rgb(180, 35, 24)", color: "rgb(255, 255, 255)", border: "rgb(180, 35, 24)" });
    await keep(testInfo, "skill-delete-confirm", confirm);
    await run.hover();
    await expect.poll(async () => (await colors()).bg).not.toBe("rgb(180, 35, 24)");

    await run.click();
    await expect(confirm).toBeHidden();
    await expect(settings.getByText("確認用スキル")).toHaveCount(0);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
