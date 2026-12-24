import { _electron as electron, expect, test } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createBlankDocument } from "@/lib/blank-document";
import { launchEnv, seedProfile } from "./ai-proposal-fixtures";
import { openMaterials } from "./open-material";

/** Stands in for the CLI: it answers what the app asks about it, and its answer to a message never comes. */
const WAITING_CLI = `#!/usr/bin/env node
const args = process.argv.slice(2);
const says = args.includes("--version") ? "2.1.336 (Claude Code)"
  : args.includes("--help") ? "--input-format --output-format --settings --model"
  : args[0] === "models" ? "gemini-e2e\\tGemini E2E"
  : args[0] === "auth" ? JSON.stringify({ loggedIn: true }) : null;
if (says) { console.log(says); process.exit(0); }
require("node:fs").writeFileSync(__filename + ".pid", String(process.pid));
setInterval(() => {}, 1000);
`;

const isRunning = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

for (const [provider, variable] of [["antigravity", "SIGMA_STUDIO_ANTIGRAVITY_BIN"], ["claude", "SIGMA_STUDIO_CLAUDE_BIN"]] as const) {
  test(`quitting while ${provider} is still answering ends its process too`, async ({}, testInfo) => {
    const root = path.resolve(__dirname, "../..");
    const profile = await seedProfile("sigma-ai-answer-ends-");
    const home = path.join(profile, "home");
    const cli = path.join(profile, "cli", provider);
    await mkdir(home);
    await mkdir(path.dirname(cli));
    await writeFile(cli, WAITING_CLI);
    await chmod(cli, 0o755);
    // The other CLIs are missing, and none of them sees this computer's own settings.
    const missing = path.join(profile, "cli", "missing");
    const env = launchEnv(profile, { HOME: home, USERPROFILE: home,
      SIGMA_STUDIO_CODEX_BIN: missing, SIGMA_STUDIO_CLAUDE_BIN: missing, SIGMA_STUDIO_ANTIGRAVITY_BIN: missing, [variable]: cli });
    const app = await electron.launch({ args: [root], cwd: root, env });
    let pid: number | undefined;
    try {
      const page = await app.firstWindow();
      await page.waitForFunction(() => Boolean(window.desktopAPI));
      const fileId = await page.evaluate(async ({ document, provider }) => {
        localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
        localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
        localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
        localStorage.setItem("sigma-studio:ai-edit-model-preferences", JSON.stringify({ provider }));
        return (await window.desktopAPI!.storage.createFileFromDocument({ document })).file.fileId;
      }, { document: createBlankDocument("回答の途中で終える"), provider });
      await openMaterials(page, [fileId]);
      await page.getByRole("button", { name: "AI", exact: true }).click();
      await page.getByRole("menuitem", { name: "AIチャットを開く" }).click();
      const composer = page.locator(".ai-sidebar-panel .ai-chat-composer:not(.ai-chat-composer--inline)");
      await composer.locator("textarea").fill("この教材を直してください。");
      await expect(composer.locator(".ai-chat-send-button")).toBeEnabled({ timeout: 30_000 });
      await composer.locator(".ai-chat-send-button").click();
      await expect.poll(() => existsSync(`${cli}.pid`), { timeout: 30_000 }).toBe(true);
      pid = Number(readFileSync(`${cli}.pid`, "utf8"));
      await page.screenshot({ path: testInfo.outputPath(`${provider}-answering.png`) });

      // `close` waits for this process as well, so the check comes first.
      const closing = app.close();
      await expect.poll(() => isRunning(pid!), { timeout: 60_000 }).toBe(false);
      await closing;
    } finally {
      if (pid && isRunning(pid)) process.kill(pid, "SIGKILL");
      await app.close();
      await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
    }
  });
}
