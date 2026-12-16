import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { ensurePageLayout } from "@/features/document";
import { sampleDocument } from "@/lib/sample-document";
import { openMaterial } from "./open-material";

const APP_ROOT = path.resolve(__dirname, "../..");
const SILENT_PROPOSAL_WATCH = path.join(__dirname, "silent-proposal-watch.cjs");
/** "Within a few seconds": the app checks the proposals folder once a second and gives the watcher one second. */
const SHOWN_WITHIN_MS = 5_000;

/**
 * An AI edit proposal shows up while macOS's file watching delivers nothing (fseventsd busy). The MCP server is a
 * process of its own and writes the proposal file, and the app's watcher on that folder is attached but silent.
 * The 「適用」 bar still appears within a few seconds, approving it saves the edit, and a second proposal shows up
 * the same way.
 */
test("an AI proposal shows up within seconds while the file watcher reports nothing", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const profile = mkdtempSync(path.join(os.tmpdir(), "sigma-ai-proposal-without-watch-"));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
  const app = await electron.launch({ args: ["-r", SILENT_PROPOSAL_WATCH, APP_ROOT], cwd: APP_ROOT, env });
  const client = new Client({ name: "ai-proposal-without-watch", version: "1" });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.desktopAPI));
    await expect(page.locator(".page-flow .ProseMirror").first()).toBeVisible();
    await page.evaluate(async () => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      await window.desktopAPI!.settings!.setUiLocale!("ja");
    });
    const source = ensurePageLayout({ ...sampleDocument, docId: "ai_proposal_without_watch", metadata: { title: "監視の通知が届かない編集案" }, content: [
      { type: "paragraph", id: "p_target", children: [{ type: "text", text: "変更前の本文です。" }] },
    ] });
    const created = await page.evaluate((document) => window.desktopAPI!.storage.createFileFromDocument({ document }), source);
    const fileId = created.file.fileId;
    await openMaterial(page, fileId);
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="p_target"]')).toBeVisible();
    await expect(page.locator(".startup-splash")).toBeHidden();
    expect(await app.evaluate(() => (globalThis as { silencedProposalWatches?: number }).silencedProposalWatches),
      "the app's watcher on the proposals folder is the silenced one").toBeGreaterThan(0);

    await client.connect(new StdioClientTransport({
      command: await app.evaluate(() => process.execPath),
      args: [path.join(APP_ROOT, "dist-electron/sigma-doc-mcp-server.cjs")],
      env: { PATH: process.env.PATH ?? "", HOME: os.homedir(), ELECTRON_RUN_AS_NODE: "1", SIGMA_STUDIO_USER_DATA_DIR: profile },
      stderr: "pipe",
    }));
    const revision = async () => (await page.evaluate(() => window.desktopAPI!.storage.listFiles())).find((file) => file.fileId === fileId)!.revision;
    const replace = async (from: string, to: string) => {
      const result = await client.callTool({ name: "edit_text", arguments: { fileId, expectedRevision: await revision(),
        edit: { action: "patch", operations: [{ op: "replace_text", target: { type: "text", blockId: "p_target", text: from }, replacement: to }] } } });
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
    };
    const approve = page.locator(".page-controls-layer > .ai-proposal-card-head").getByRole("button", { name: "適用", exact: true });
    const savedText = async () => JSON.stringify((await page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), fileId))?.content);

    await replace("変更前", "一回目");
    await expect(approve).toBeVisible({ timeout: SHOWN_WITHIN_MS });
    await page.screenshot({ path: testInfo.outputPath("proposal-shown.png") });
    await approve.click();
    await expect(approve).toBeHidden();
    await expect.poll(savedText).toContain("一回目の本文です。");

    await replace("一回目", "二回目");
    await expect(approve).toBeVisible({ timeout: SHOWN_WITHIN_MS });
    await approve.click();
    await expect.poll(savedText).toContain("二回目の本文です。");
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="p_target"]')).toHaveText("二回目の本文です。");
  } finally {
    await client.close().catch(() => undefined);
    await app.close().catch(() => undefined);
    rmSync(profile, { recursive: true, force: true });
  }
});
