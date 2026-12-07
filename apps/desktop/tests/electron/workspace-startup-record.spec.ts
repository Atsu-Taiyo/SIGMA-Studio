import { _electron as electron, expect, test } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { openMaterials } from "./open-material";

type RecordState = typeof globalThis & {
  startupRecordHeld?: boolean;
  releaseStartupRecord?: () => void;
  workspaceRecords?: string[];
};

/**
 * アプリは起動時に「開いている教材」を記録する。この記録の書き込みが遅いあいだに利用者がタブを
 * 切り替えても、切り替えが最後の記録として残り、次に開いたときもその教材が前に出る。
 * ログイン中の保存先はアカウントと教材一覧を待ってから書くので、起動時の記録は後から書かれうる。
 * ここでは本体の保存処理の前で起動時の記録を止めて、その状態を毎回つくる。
 */
test("a tab switch made while the startup record is still being written stays the last record", async () => {
  const root = path.resolve(__dirname, "../..");
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-startup-record-"));
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), SIGMA_STUDIO_USER_DATA_DIR: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ args: [root], cwd: root, env });
  try {
    const page = await app.firstWindow({ timeout: 60_000 });
    await page.addInitScript(() => {
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      localStorage.setItem("sigma-studio:ui-locale", "ja");
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
    });
    await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
    await expect(page.locator(".page-flow .ProseMirror").first()).toBeVisible({ timeout: 60_000 });
    const { first, second } = await page.evaluate(async () => {
      // The title box is found by its Japanese name; CI machines start the app in English.
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      const api = window.desktopAPI!.storage;
      const created = [await api.createDocument({ title: "起動時の教材" }), await api.createDocument({ title: "切り替え先の教材" })];
      return { first: created[0].file.fileId, second: created[1].file.fileId };
    });
    await openMaterials(page, [first, second]);

    // Hold the next page's startup record before the store writes it; note the order records are written in.
    await app.evaluate(({ ipcMain }) => {
      const state = globalThis as RecordState;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers;
      const original = handlers.get("storage:save-workspace")!;
      const released = new Promise<void>((resolve) => {
        state.releaseStartupRecord = resolve;
        setTimeout(resolve, 30_000);
      });
      state.workspaceRecords = [];
      let calls = 0;
      ipcMain.removeHandler("storage:save-workspace");
      ipcMain.handle("storage:save-workspace", async (...args) => {
        const record = args[1] as { activeFileId: string };
        if (calls++ === 0) {
          state.startupRecordHeld = true;
          await released;
        }
        const result = await original(...args);
        state.workspaceRecords!.push(record.activeFileId);
        return result;
      });
    });
    await page.reload();
    await expect(page.locator(`.workspace-tab.active[data-tab-id="document:${first}"]`)).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => app.evaluate(() => (globalThis as RecordState).startupRecordHeld ?? false)).toBe(true);

    await page.locator(`.workspace-tab[data-tab-id="document:${second}"]`).click();
    await expect(page.locator(`.workspace-tab.active[data-tab-id="document:${second}"]`)).toBeVisible();
    await expect(page.getByRole("textbox", { name: "教材タイトル" })).toHaveValue("切り替え先の教材");

    await app.evaluate(() => (globalThis as RecordState).releaseStartupRecord!());
    // The startup record is written first and the switch last (a tab switch may write more than one record).
    await expect.poll(async () => {
      const records = await app.evaluate(() => (globalThis as RecordState).workspaceRecords!);
      return { first: records[0], last: records.at(-1) };
    }).toEqual({ first, last: second });

    await page.reload();
    await expect(page.locator(`.workspace-tab.active[data-tab-id="document:${second}"]`)).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("textbox", { name: "教材タイトル" })).toHaveValue("切り替え先の教材");
  } finally {
    await app.evaluate(() => (globalThis as RecordState).releaseStartupRecord?.()).catch(() => {});
    await app.close().catch(() => {});
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
});
