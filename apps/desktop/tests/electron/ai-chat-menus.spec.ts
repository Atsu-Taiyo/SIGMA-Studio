import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page, type TestInfo } from "@playwright/test";
import { sampleDocument } from "@/lib/sample-document";
import { ensurePageLayout } from "@/features/document";
import { startGatewayFixture } from "./sigma-ai-gateway-fixture";

const APP_ROOT = path.resolve(__dirname, "../..");

// AIチャットの「AIの権限」とモデルのメニュー (`components/ui/Menu.tsx`、Radix UI の DropdownMenu) を
// 実アプリで操作する。マウスとキーボードの両方で開閉・選択・サブメニューを確かめ、
// 選んだ値がボタンへ戻ること、外側を押すとその操作もそのまま効くことを見る。
// SIGMA AI は偽のゲートウェイへ、Claude は `--version` と `--help` だけに答える偽の CLI へつなぐ。
// 本物のCLIやログイン状態には頼らない。

function writeFakeClaude(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const bin = path.join(dir, "claude");
  // モデル一覧は `--help` の別名から組み立てられる (claude-stream-client.ts の listModels)。
  writeFileSync(bin, `#!/bin/sh
case "$1" in
  --version) echo "2.1.336 (Claude Code)" ;;
  --help) echo "  --model <model>  Model for the current session. Provide an alias for the latest model (e.g. 'sonnet' or 'opus')" ;;
  *) exit 64 ;;
esac
`);
  chmodSync(bin, 0o755);
  return bin;
}

async function viewportBox(locator: Locator) {
  return locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, vw: window.innerWidth, vh: window.innerHeight };
  });
}

async function keep(testInfo: TestInfo, name: string, page: Page) {
  const body = await page.screenshot();
  writeFileSync(testInfo.outputPath(`${name}.png`), body);
  await testInfo.attach(name, { body, contentType: "image/png" });
}

async function launch(profile: string, gateway: { url: string; token: string }): Promise<{ app: ElectronApplication; page: Page }> {
  mkdirSync(path.join(profile, "data"), { recursive: true });
  mkdirSync(path.join(profile, "home"), { recursive: true });
  writeFileSync(path.join(profile, "data", "settings.json"), JSON.stringify({ uiLocale: "ja" }));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  // 各AIの設定フォルダーへの書き込みを、この一時プロファイルの中に閉じ込める。
  for (const key of ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "GEMINI_CLI_HOME", "XDG_CONFIG_HOME"]) delete env[key];
  env.HOME = path.join(profile, "home");
  env.USERPROFILE = env.HOME;
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  env.SIGMA_STUDIO_NODE_BIN = process.execPath;
  env.SIGMA_AI_GATEWAY_URL = gateway.url;
  env.SIGMA_AI_GATEWAY_TOKEN = gateway.token;
  const missing = path.join(profile, "missing-cli");
  env.SIGMA_STUDIO_CODEX_BIN = `${missing}-codex`;
  env.SIGMA_STUDIO_CLAUDE_BIN = writeFakeClaude(path.join(profile, "cli"));
  env.SIGMA_STUDIO_ANTIGRAVITY_BIN = `${missing}-agy`;
  const source = ensurePageLayout({
    ...sampleDocument,
    docId: "chat_menus",
    metadata: { title: "メニューの確認" },
    content: [{ type: "paragraph", id: "lead", children: [{ type: "text", text: "次の図を見て答えなさい。" }] }],
  });
  const sourceFile = path.join(profile, "メニューの確認.sigma");
  writeFileSync(sourceFile, JSON.stringify(source));
  const app = await electron.launch({ args: [APP_ROOT, sourceFile], cwd: APP_ROOT, env });
  const page = await app.firstWindow();
  await page.waitForURL(/^(https?|file):/u, { timeout: 120_000 });
  await page.waitForFunction(() => Boolean(window.desktopAPI));
  await page.evaluate(() => {
    localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true, ribbonCollapsed: false }));
    localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
    localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
  });
  await page.reload();
  await expect(page.getByText("次の図を見て答えなさい。").first()).toBeVisible({ timeout: 180_000 });
  await expect(page.locator(".startup-splash")).toBeHidden();
  return { app, page };
}

async function openChatSidebar(page: Page): Promise<Locator> {
  const sidebar = page.locator(".ai-chat-host--sidebar");
  if (!(await sidebar.isVisible().catch(() => false))) {
    const toolbarButton = page.getByRole("button", { name: "AIチャットを開く" }).first();
    if (await toolbarButton.isVisible().catch(() => false)) await toolbarButton.click();
    else {
      await page.locator(".app-menu-button", { hasText: /^AI$/ }).click();
      await page.getByRole("menuitem", { name: "AIチャットを開く" }).click();
    }
  }
  await expect(sidebar).toBeVisible();
  return sidebar;
}

test.skip(process.platform === "win32", "the fake CLI is a POSIX shell script");
test.skip(!existsSync(path.join(APP_ROOT, "out", "index.html")), "run `pnpm run electron:prepare` first");

test("chat permission and model menus work with mouse and keyboard", async ({}, testInfo) => {
  test.setTimeout(300_000);
  const profile = mkdtempSync(path.join(os.tmpdir(), "sigma-ai-chat-menus-"));
  const gateway = await startGatewayFixture(() => ({ text: "了解です。" }));
  const { app, page } = await launch(profile, gateway);
  try {
    const sidebar = await openChatSidebar(page);
    const textarea = sidebar.locator(".ai-chat-composer textarea");
    await expect(textarea).toBeVisible();

    // --- AIの権限 ---
    const permission = sidebar.getByRole("button", { name: /^AIの権限: / });
    await expect(permission).toHaveAttribute("aria-haspopup", "menu");
    await permission.click();
    const permissionMenu = page.getByRole("menu", { name: "権限" });
    await expect(permissionMenu).toBeVisible();
    await expect(permissionMenu.getByRole("menuitemradio")).toHaveCount(3);
    await expect(permissionMenu.getByRole("menuitemradio", { name: /^承認を求める/ })).toHaveAttribute("aria-checked", "true");
    await expect(permission).toHaveAttribute("aria-expanded", "true");
    // modal にしないので、メニューを開いても入力欄は隠されない。
    await expect(textarea).not.toHaveAttribute("aria-hidden", "true");
    await keep(testInfo, "permission-menu", page);
    const permissionBox = await viewportBox(permissionMenu);
    expect(permissionBox.top).toBeGreaterThanOrEqual(0);
    expect(permissionBox.bottom).toBeLessThanOrEqual(permissionBox.vh);
    await page.keyboard.press("Escape");
    await expect(permissionMenu).toHaveCount(0);
    await expect(permission).toBeFocused();
    await permission.press("Enter");
    await expect(permissionMenu.getByRole("menuitemradio").first()).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(permission).toHaveAccessibleName("AIの権限: 読み取りのみ");
    await expect(permission).toBeFocused();
    await permission.click();
    await permissionMenu.getByRole("menuitemradio", { name: /^承認を求める/ }).click();
    await expect(permission).toHaveAccessibleName("AIの権限: 承認を求める");

    // --- 使用状況: メニューではない ToolbarPopover。面 (白・枠・影) を持ち、Esc で閉じる ---
    const usageButton = sidebar.getByRole("button", { name: /^使用状況/ });
    await usageButton.click();
    const usage = page.getByRole("dialog", { name: "使用状況" });
    await expect(usage).toBeVisible();
    const surface = await usage.evaluate((element) => {
      const style = getComputedStyle(element);
      return { background: style.backgroundColor, border: style.borderTopWidth, shadow: style.boxShadow };
    });
    expect(surface.background).toBe("rgb(255, 255, 255)");
    expect(surface.border).toBe("1px");
    expect(surface.shadow).not.toBe("none");
    await keep(testInfo, "usage-popover", page);
    await page.keyboard.press("Escape");
    await expect(usage).toHaveCount(0);

    // --- モデル: AIを選んでもメニューは開いたまま。モデルとエフォートはサブメニュー ---
    const modelButton = sidebar.locator(".ai-chat-model-button");
    await modelButton.click();
    const modelMenu = page.locator(".ai-chat-model-menu");
    await expect(modelMenu).toBeVisible();
    await expect(modelMenu.getByRole("menuitemradio")).toHaveCount(4);
    await expect(modelMenu.getByRole("menuitemradio", { name: "SIGMA AI", exact: true })).toHaveAttribute("aria-checked", "true");
    await modelMenu.getByRole("menuitemradio", { name: "Claude", exact: true }).click();
    await expect(modelMenu).toBeVisible();
    await expect(modelMenu.getByRole("menuitemradio", { name: "Claude", exact: true })).toHaveAttribute("aria-checked", "true");
    const modelTrigger = modelMenu.locator('.ai-chat-model-submenu-trigger[data-kind="model"]');
    await expect(modelTrigger).toBeVisible();
    await modelTrigger.hover();
    const modelSubmenu = page.locator('.ai-chat-model-submenu[data-kind="model"]');
    await expect(modelSubmenu).toBeVisible();
    await expect(modelSubmenu.getByRole("menuitemradio").first()).toBeVisible();
    const submenuBox = await viewportBox(modelSubmenu);
    expect(submenuBox.left).toBeGreaterThanOrEqual(0);
    expect(submenuBox.right).toBeLessThanOrEqual(submenuBox.vw);
    expect(submenuBox.top).toBeGreaterThanOrEqual(0);
    expect(submenuBox.bottom).toBeLessThanOrEqual(submenuBox.vh);
    await keep(testInfo, "model-submenu", page);

    const effortTrigger = modelMenu.locator('.ai-chat-model-submenu-trigger[data-kind="effort"]');
    await effortTrigger.hover();
    const effortSubmenu = page.locator('.ai-chat-model-submenu[data-kind="effort"]');
    await expect(effortSubmenu).toBeVisible();
    await expect(modelSubmenu).toHaveCount(0);
    const lastEffort = effortSubmenu.getByRole("menuitemradio").last();
    const lastLabel = (await lastEffort.locator(".ai-chat-model-submenu-copy > span").textContent())!.trim();
    // 人の手と同じく、ポインタを少しずつ動かしてサブメニューの項目へ移る (一度に飛ぶと Radix は
    // サブメニューの外へ出たとみなして閉じる)。
    const target = (await lastEffort.boundingBox())!;
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
    await lastEffort.click();
    await expect(modelMenu).toHaveCount(0);
    await expect(modelButton).toContainText(lastLabel);

    // --- キーボード: Enter で先頭、↓4 で「モデル」、→ でサブメニューの先頭、← で戻り、Esc で閉じて焦点が戻る ---
    await modelButton.focus();
    await modelButton.press("Enter");
    await expect(modelMenu.getByRole("menuitemradio", { name: "SIGMA AI", exact: true })).toBeFocused();
    for (let step = 0; step < 4; step += 1) {
      await page.keyboard.press("ArrowDown");
      // Radix の焦点移動は次のタスクで起きるので、人の打鍵程度の間を空ける。
      await page.waitForTimeout(100);
    }
    await expect(modelTrigger).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(modelSubmenu.getByRole("menuitemradio").first()).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(modelSubmenu).toHaveCount(0);
    await expect(modelTrigger).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(modelMenu).toHaveCount(0);
    await expect(modelButton).toBeFocused();

    // --- 外側を押すと閉じ、その操作 (入力欄への焦点) もそのまま効く ---
    await modelButton.click();
    await expect(modelMenu).toBeVisible();
    // メニューに隠れていない、入力欄の左端を押す。
    await textarea.click({ position: { x: 8, y: 8 } });
    await expect(modelMenu).toHaveCount(0);
    await expect(textarea).toBeFocused();

    // SIGMA AI を選ぶとメニューは閉じる (モデルを選ぶ段がない)。
    await modelButton.click();
    await modelMenu.getByRole("menuitemradio", { name: "SIGMA AI", exact: true }).click();
    await expect(modelMenu).toHaveCount(0);
    await expect(modelButton).toHaveAttribute("aria-label", "SIGMA AI");
  } finally {
    await app.close();
    await gateway.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
