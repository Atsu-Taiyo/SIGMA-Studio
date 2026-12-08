import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { openMaterials } from "./open-material";

type Held = typeof globalThis & {
  holding?: boolean;
  release?: () => void;
  records?: string[];
};
type Handler = (...args: unknown[]) => Promise<unknown>;

/*
 * アプリは起動時に「開いている教材」を記録し、利用者がタブを切り替えるたびにも記録する。起動の処理や
 * その記録が遅いあいだに利用者がタブを切り替えても、切り替えが最後に残り、次に開いたときもその教材が
 * 前に出ることを確かめる。遅さは main プロセスの受け口で止めてつくる。止めは時間では外さず、
 * クリックの時点でまだ止まっていることも確かめる (外れていたら、直す前の版でも通ってしまう)。
 * 記録を書く順番そのもの (届いた順に書く・アカウントが変わったら書かない) は catalog.test.ts が確かめる。
 */
async function launchWithTwoMaterials(): Promise<{ app: ElectronApplication; page: Page; first: string; second: string; profile: string }> {
  const root = path.resolve(__dirname, "../..");
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-startup-record-"));
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), SIGMA_STUDIO_USER_DATA_DIR: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ args: [root], cwd: root, env });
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
  return { app, page, first, second, profile };
}

/**
 * Replaces main-process handlers: notes the file of every workspace record that arrives, and holds the
 * first call on `channel` (for `fileId` when given) until the test releases it. With `holdAnswerOnly` the
 * handler runs at once and only its answer to the page waits.
 */
async function holdFirstCall(app: ElectronApplication, channel: string, options: { holdAnswerOnly: boolean; fileId?: string }) {
  await app.evaluate(({ ipcMain }, { channel, holdAnswerOnly, fileId }) => {
    const state = globalThis as Held;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers;
    const replace = (name: string, wrap: (original: Handler) => Handler) => {
      const original = handlers.get(name)!;
      ipcMain.removeHandler(name);
      ipcMain.handle(name, wrap(original));
    };
    state.records = [];
    replace("storage:save-workspace", (original) => async (...args) => {
      state.records!.push((args[1] as { activeFileId: string }).activeFileId);
      return original(...args);
    });
    const released = new Promise<void>((resolve) => { state.release = resolve; });
    let held = false;
    replace(channel, (original) => async (...args) => {
      if (held || (fileId && args[1] !== fileId)) return original(...args);
      held = true;
      state.holding = true;
      const answer = holdAnswerOnly ? original(...args) : null;
      answer?.catch(() => {});
      await released;
      state.holding = false;
      return answer ?? original(...args);
    });
  }, { channel, ...options });
}

const isHolding = (app: ElectronApplication) => app.evaluate(() => (globalThis as Held).holding ?? false);
const records = (app: ElectronApplication) => app.evaluate(() => (globalThis as Held).records!);

async function close(app: ElectronApplication, profile: string) {
  await app.evaluate(() => (globalThis as Held).release?.()).catch(() => {});
  await app.close().catch(() => {});
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}

test("a tab switch reaches the app even when the page reloads before the startup record is answered", async () => {
  const { app, page, first, second, profile } = await launchWithTwoMaterials();
  try {
    // The startup record is written at once; only its answer to the page is held.
    await holdFirstCall(app, "storage:save-workspace", { holdAnswerOnly: true });
    await page.reload();
    await expect(page.locator(`.workspace-tab.active[data-tab-id="document:${first}"]`)).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => isHolding(app)).toBe(true);
    expect(await records(app)).toEqual([first]);

    await page.locator(`.workspace-tab[data-tab-id="document:${second}"]`).click();
    await expect(page.locator(`.workspace-tab.active[data-tab-id="document:${second}"]`)).toBeVisible();
    await expect(page.getByRole("textbox", { name: "教材タイトル" })).toHaveValue("切り替え先の教材");
    // The switch reaches the app while the startup record still waits for its answer...
    expect(await isHolding(app)).toBe(true);
    await expect.poll(async () => (await records(app)).at(-1)).toBe(second);
    expect(await isHolding(app)).toBe(true);

    // ...so a reload right away keeps it.
    await page.reload();
    await expect(page.locator(`.workspace-tab.active[data-tab-id="document:${second}"]`)).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("textbox", { name: "教材タイトル" })).toHaveValue("切り替え先の教材");
  } finally {
    await close(app, profile);
  }
});

test("a tab opened while startup is still reading its material stays open", async () => {
  const { app, page, first, second, profile } = await launchWithTwoMaterials();
  try {
    // Startup shows the tabs, then reads the material it will show; that read is held.
    await holdFirstCall(app, "storage:load-document-with-recovery", { holdAnswerOnly: false, fileId: first });
    await page.reload();
    await expect.poll(() => isHolding(app), { timeout: 60_000 }).toBe(true);

    await page.locator(`.workspace-tab[data-tab-id="document:${second}"]`).click({ timeout: 60_000 });
    await expect(page.locator(`.workspace-tab.active[data-tab-id="document:${second}"]`)).toBeVisible();
    await expect(page.getByRole("textbox", { name: "教材タイトル" })).toHaveValue("切り替え先の教材");
    // Startup has not shown its material yet: its read is still held.
    expect(await isHolding(app)).toBe(true);
    await expect.poll(async () => (await records(app)).at(-1)).toBe(second);
    const before = (await records(app)).length;

    await app.evaluate(() => (globalThis as Held).release!());
    await expect.poll(() => isHolding(app)).toBe(false);
    // Give startup time to finish: it used to show its own material here, and record it.
    await page.waitForTimeout(1_500);
    await expect(page.locator(`.workspace-tab.active[data-tab-id="document:${second}"]`)).toBeVisible();
    await expect(page.getByRole("textbox", { name: "教材タイトル" })).toHaveValue("切り替え先の教材");
    expect((await records(app)).slice(before)).not.toContain(first);

    await page.reload();
    await expect(page.locator(`.workspace-tab.active[data-tab-id="document:${second}"]`)).toBeVisible({ timeout: 60_000 });
  } finally {
    await close(app, profile);
  }
});

test("an AI tab selected while startup is still reading its material stays selected", async () => {
  const { app, page, first, second, profile } = await launchWithTwoMaterials();
  try {
    // Save tabs that include a conversation about the first material, and check they come back.
    await page.evaluate(async ({ first, second }) => {
      const now = new Date().toISOString();
      await window.desktopAPI!.aiEdit!.saveChatRoom!({ version: 1, id: "room-startup", documentIdentityKey: first, title: "起動中の会話", agentThreadId: null, createdAt: now, updatedAt: now, turns: [] });
      const tabs = [
        { id: `document:${first}`, kind: "document", fileId: first },
        { id: `document:${second}`, kind: "document", fileId: second },
        { id: "ai:room-startup", kind: "ai", roomId: "room-startup", documentFileId: first },
      ];
      await window.desktopAPI!.storage.saveWorkspace({
        openFileIds: [first, second],
        activeFileId: first,
        layout: { version: 2, groups: [{ id: "group-1", tabs, activeTabId: `document:${first}` }], root: { kind: "group", groupId: "group-1" }, focusedGroupId: "group-1", lastDocumentFileId: first },
      } as never);
    }, { first, second });
    await page.reload();
    await expect(page.locator(`.workspace-tab.active[data-tab-id="document:${first}"]`)).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('.workspace-tab[data-tab-id="ai:room-startup"]')).toBeVisible();

    // Startup shows the tabs, then reads the material it will show; that read is held.
    await holdFirstCall(app, "storage:load-document-with-recovery", { holdAnswerOnly: false, fileId: first });
    await page.reload();
    await expect.poll(() => isHolding(app), { timeout: 60_000 }).toBe(true);

    await page.locator('.workspace-tab[data-tab-id="ai:room-startup"] .document-tab-main').click({ timeout: 60_000 });
    await expect(page.locator('.workspace-tab.active[data-tab-id="ai:room-startup"]')).toBeVisible();
    expect(await isHolding(app)).toBe(true);

    await app.evaluate(() => (globalThis as Held).release!());
    await expect.poll(() => isHolding(app)).toBe(false);
    // Give startup time to finish: it used to put the material's own tab back in front here.
    await page.waitForTimeout(1_500);
    await expect(page.locator('.workspace-tab.active[data-tab-id="ai:room-startup"]')).toBeVisible();
    await expect(page.locator(`.workspace-tab.active[data-tab-id="document:${first}"]`)).toHaveCount(0);
  } finally {
    await close(app, profile);
  }
});
