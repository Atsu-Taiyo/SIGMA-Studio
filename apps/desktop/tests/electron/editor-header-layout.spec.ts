import { _electron as electron, expect, test } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

test("desktop header keeps the title, menus and sharing controls inside its two rows", async ({}, testInfo) => {
  const appRoot = path.resolve(__dirname, "../..");
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-header-layout-"));
  // This layout regression runs without cloud credentials or a signed-in profile.
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => (
    entry[1] !== undefined && /^(PATH|HOME|TMPDIR|USER|LOGNAME|SHELL|SystemRoot|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|SIGMA_STUDIO_DEV_SERVER_URL)$/.test(entry[0])
  )));
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  const app = await electron.launch({ args: [appRoot], cwd: appRoot, env });
  try {
    const page = await app.firstWindow({ timeout: 60_000 });
    const editorShell = page.locator(".app-shell[data-workspace-editor-file]");
    await editorShell.waitFor({ state: "visible", timeout: 60_000 });
    await page.addInitScript(() => {
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      localStorage.setItem("sigma-studio:ui-locale", "ja");
    });
    await page.evaluate(async () => { await window.desktopAPI!.settings!.setUiLocale!("ja"); });
    await page.evaluate(() => localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true })));
    await page.reload();
    for (const width of [1400, 900]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(editorShell).toHaveAttribute("data-ui-layout", "docs");
      await expect(page.locator(".startup-splash")).toBeHidden();
      const header = page.locator(".menubar-row");
      const bounds = await header.boundingBox();
      expect(bounds).not.toBeNull();
      const controls = [page.getByRole("textbox", { name: "教材タイトル" }), page.getByRole("button", { name: "共有", exact: true }), page.getByRole("button", { name: "ワークスペース", exact: true }).and(page.locator(".workspace-open-button")), page.locator(".app-menu-list"), page.locator(".document-tabs-row")];
      for (const control of controls) {
        await expect(control).toBeVisible();
        const box = await control.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.y).toBeGreaterThanOrEqual(bounds!.y);
        expect(box!.y + box!.height).toBeLessThanOrEqual(bounds!.y + bounds!.height + 1);
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      }
      const share = await controls[1].boundingBox();
      const workspace = await controls[2].boundingBox();
      expect(share!.x + share!.width).toBeLessThanOrEqual(workspace!.x);
      // Sharing is a per-document action: it sits directly left of the version history.
      const history = await page.getByRole("button", { name: "過去の版", exact: true }).boundingBox();
      expect(share!.x + share!.width).toBeLessThanOrEqual(history!.x);
      expect(Math.abs((share!.y + share!.height / 2) - (history!.y + history!.height / 2))).toBeLessThan(2);
      await page.screenshot({ path: testInfo.outputPath(`header-${width}.png`) });
      await controls[1].click();
      // One heading names what is being shared; the name is not repeated in the body.
      await expect(page.getByRole("dialog").getByRole("heading", { level: 2 })).toHaveText("「無題の教材」を共有");
      await page.getByRole("dialog").getByRole("button", { name: "閉じる", exact: true }).click();
      await expect(page.getByRole("dialog")).toBeHidden();
      await page.reload();
    }
  } finally {
    await app.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// With the right sidebar open at its widest, the column under the title bar is at its narrowest. The
// buttons keep their full width; the long title is what shrinks (ellipsis, full name on hover). English
// menus are wider than Japanese ones, which is where the share button used to slip under "Past versions".
test("a narrow title bar shortens the title, not the share and version buttons", async ({}, testInfo) => {
  const appRoot = path.resolve(__dirname, "../..");
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-header-narrow-"));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => (
    entry[1] !== undefined && /^(PATH|HOME|TMPDIR|USER|LOGNAME|SHELL|SystemRoot|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|SIGMA_STUDIO_DEV_SERVER_URL)$/.test(entry[0])
  )));
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  const app = await electron.launch({ args: [appRoot], cwd: appRoot, env });
  const title = "二次関数の最大・最小と場合分けの演習（定義域が動く場合を含む応用問題集）";
  try {
    const page = await app.firstWindow({ timeout: 60_000 });
    const editorShell = page.locator(".app-shell[data-workspace-editor-file]");
    await editorShell.waitFor({ state: "visible", timeout: 60_000 });
    await page.setViewportSize({ width: 1100, height: 800 });
    for (const locale of ["ja", "en"] as const) {
      await page.evaluate(async (value) => {
        localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
        localStorage.setItem("sigma-studio:ui-locale", value);
        localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
        await window.desktopAPI!.settings!.setUiLocale!(value);
      }, locale);
      await page.reload();
      await expect(editorShell).toHaveAttribute("data-ui-layout", "docs");
      await expect(page.locator(".startup-splash")).toBeHidden();
      const titleInput = page.locator(".document-title-input");
      await titleInput.fill(title);
      await titleInput.press("Enter");
      await page.getByRole("button", { name: locale === "ja" ? "サイドバーを開く" : "Open sidebar", exact: true }).click();
      await expect(editorShell).toHaveAttribute("data-right-dock-open", "true");
      // Widen the sidebar as far as it goes by dragging its edge.
      const handle = page.getByRole("button", { name: locale === "ja" ? "サイドバーの幅を変更" : "Resize sidebar", exact: true });
      const handleBox = (await handle.boundingBox())!;
      await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + 300);
      await page.mouse.down();
      await page.mouse.move(handleBox.x - 400, handleBox.y + 300, { steps: 8 });
      await page.mouse.up();

      const header = (await page.locator(".menubar-row").boundingBox())!;
      expect(header.width).toBeLessThan(600);
      const share = page.getByRole("button", { name: locale === "ja" ? "共有" : "Share", exact: true });
      const history = page.locator(".version-history-button");
      // Nothing is cut off inside the share button, and it ends before "Past versions" begins.
      await expect.poll(async () => {
        const [shareBox, historyBox] = [(await share.boundingBox())!, (await history.boundingBox())!];
        return historyBox.x - (shareBox.x + shareBox.width);
      }).toBeGreaterThanOrEqual(0);
      expect(await share.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      const shareBox = (await share.boundingBox())!;
      const historyBox = (await history.boundingBox())!;
      expect(historyBox.x + historyBox.width).toBeLessThanOrEqual(header.x + header.width);
      // The title gives way: it is cut with an ellipsis and the full name stays on hover.
      const titleBox = (await titleInput.boundingBox())!;
      expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(shareBox.x);
      expect(await titleInput.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
      await expect(titleInput).toHaveAttribute("title", title);
      // The menus are not cut by the narrower title, and the document tabs start after them.
      const menu = page.locator(".app-menu-list");
      expect(await menu.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      const menuBox = (await menu.boundingBox())!;
      const tabsBox = (await page.locator(".document-tabs-row").boundingBox())!;
      expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(tabsBox.x);
      await page.screenshot({ path: testInfo.outputPath(`header-narrow-${locale}.png`) });
    }
  } finally {
    await app.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
