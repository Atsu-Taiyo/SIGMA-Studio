import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type TestInfo } from "@playwright/test";

const APP_ROOT = path.resolve(__dirname, "../..");

// AI設定の「最新にする」: 実アプリで CLI の版を読み、CLI 自身の `update` を走らせ、新しい版を表示する。
// 本物の CLI は更新しない。`--version` と `update` だけに答える偽の Claude Code を
// SIGMA_STUDIO_CLAUDE_BIN で渡し、どの引数で起動されたかを記録させる。

function writeFakeClaude(dir: string): { bin: string; argsLog: string; versionFile: string } {
  const versionFile = path.join(dir, "version.txt");
  const argsLog = path.join(dir, "args.log");
  writeFileSync(versionFile, "2.1.336");
  const bin = path.join(dir, "claude");
  writeFileSync(bin, `#!/bin/sh
echo "$*" >> "${argsLog}"
case "$1" in
  --version) echo "$(cat "${versionFile}") (Claude Code)" ;;
  update) echo "Checking for updates..."; echo "2.1.337" > "${versionFile}"; echo "Successfully updated" ;;
  *) exit 64 ;;
esac
`);
  chmodSync(bin, 0o755);
  return { bin, argsLog, versionFile };
}

function launchEnv(profile: string, claudeBin: string): Record<string, string> {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  delete env.SIGMA_AI_GATEWAY_URL;
  delete env.SIGMA_AI_GATEWAY_TOKEN;
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  const missing = path.join(profile, "missing-cli");
  env.SIGMA_STUDIO_CODEX_BIN = `${missing}-codex`;
  env.SIGMA_STUDIO_CLAUDE_BIN = claudeBin;
  env.SIGMA_STUDIO_ANTIGRAVITY_BIN = `${missing}-agy`;
  if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
  return env;
}

async function keep(testInfo: TestInfo, name: string, body: Buffer) {
  writeFileSync(testInfo.outputPath(`${name}.png`), body);
  await testInfo.attach(name, { body, contentType: "image/png" });
}

test.skip(process.platform === "win32", "the fake CLI is a POSIX shell script");
test.skip(!existsSync(path.join(APP_ROOT, "out", "index.html")), "run `pnpm run electron:prepare` first");

test("updates the Claude Code CLI from the AI settings screen", async ({}, testInfo) => {
  const profile = mkdtempSync(path.join(os.tmpdir(), "sigma-ai-cli-update-"));
  mkdirSync(path.join(profile, "data"), { recursive: true });
  writeFileSync(path.join(profile, "data", "settings.json"), JSON.stringify({ uiLocale: "ja" }));
  const cliDir = path.join(profile, "cli");
  mkdirSync(cliDir);
  const fake = writeFakeClaude(cliDir);
  const app = await electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env: launchEnv(profile, fake.bin) });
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
    await settings.getByRole("tab", { name: "Claude", exact: true }).click();

    const versionRow = settings.locator("#desktop-settings-claude-version");
    await expect(versionRow).toContainText("Claude Codeのバージョン");
    await expect(versionRow).toContainText("2.1.336");
    await versionRow.scrollIntoViewIfNeeded();
    await keep(testInfo, "cli-version-before", await settings.screenshot());

    await versionRow.getByRole("button", { name: "最新にする" }).click();

    await expect(settings.getByText("Claude Codeを 2.1.336 から 2.1.337 に更新しました。")).toBeVisible();
    await expect(versionRow).toContainText("2.1.337");
    await keep(testInfo, "cli-version-after", await settings.screenshot());

    // `update` は 1 回だけ。ほかはアプリがもともと使う読み取りの引数 (`--version` / `--help`) だけ。
    const invocations = readFileSync(fake.argsLog, "utf8").trim().split("\n");
    expect(invocations.filter((args) => args === "update")).toHaveLength(1);
    expect(invocations.filter((args) => !["--version", "--help", "update"].includes(args))).toEqual([]);
    expect(readFileSync(fake.versionFile, "utf8").trim()).toBe("2.1.337");
  } finally {
    await app.close();
    rmSync(profile, { force: true, recursive: true });
  }
});
