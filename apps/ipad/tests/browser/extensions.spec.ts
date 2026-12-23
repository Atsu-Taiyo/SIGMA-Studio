import { expect, test, type Page } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { button, open, reopen, sample, text } from "./notebook";

const id = "font_0123456789abcdef";
const hash = "a".repeat(64);
const family = `"Sigma Custom Font ${id}"`;
const assets = resolve(__dirname, "../../Web/assets");
const font = readFileSync(resolve(assets, readdirSync(assets).find(name => /^KaTeX_Typewriter-Regular-.*\.ttf$/.test(name))!));

async function show(page: Page) {
  await button(page, "その他").click();
  await expect(button(page, "拡張機能")).toHaveCount(0);
  await button(page, "設定").click();
  await button(page, "拡張機能").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByText("ファイルを教材に変換する拡張機能は、PC の SIGMA Studio で使えます。変換した教材は iPad で開けます。")).toBeVisible();
}

test("追加・更新・有効無効・削除と、PCで選んだ書体の復元", async ({ page }) => {
  let name = "", enabled = true, fail = true;
  await page.exposeFunction("nativeFont", (request: { method: string; operation: string; id: string; name: string; data: string }) => {
    if (request.method !== "fonts") return { configured: false, user: null };
    if (request.operation === "add") {
      if (fail) { fail = false; throw Error("TEMPORARY"); }
      if (request.id !== id || request.data !== font.toString("base64")) throw Error("INVALID");
      name = request.name.slice(0,-4);
    }
    if (request.operation === "disable") enabled = false;
    if (request.operation === "enable") enabled = true;
    if (request.operation === "remove") name = "";
    return { failed: false, rows: name ? [{ id, name, enabled, installed: true }] : [],
      fonts: name && enabled ? [{ id, name, hash, format: "ttf", enabled }] : [] };
  });
  await page.addInitScript(() => {
    Object.assign(window, { webkit: { messageHandlers: { sigmaShared: { postMessage: (window as any).nativeFont } } } });
  });
  await page.route("sigma-app-font://**", route => route.fulfill({ body: font, contentType: "font/ttf", headers: { "Access-Control-Allow-Origin":"*" } }));
  const paragraph = text("p_a", "ABC 123");
  Object.assign(paragraph.children[0], { fontFamily: family });
  await open(page, sample([paragraph], [], "2.1"));
  await show(page);
  const pick = async (label: string, file: string) => {
    const choose = page.waitForEvent("filechooser");
    await button(page, label).click();
    await (await choose).setFiles({ name: file + ".ttf", mimeType: "font/ttf", buffer: font });
  };
  await pick("ファイルを選択", "等幅");
  await page.getByRole("dialog").getByRole("button", { name: "やり直す", exact: true }).click();
  const toggle = page.getByRole("switch", { name: "等幅" });
  await expect(toggle).toHaveAttribute("aria-checked","true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked","false");
  await expect(page.locator("#sigma-custom-font-faces")).toHaveJSProperty("textContent", "");
  await toggle.click();
  await expect(button(page, "更新")).toHaveCount(0);
  await pick("差し替え", "等幅書体");
  await expect(page.getByRole("switch", { name: "等幅書体" })).toHaveAttribute("aria-checked","true");
  await expect.poll(() => page.locator("#sigma-custom-font-faces").textContent()).toContain(family);
  const loaded = () => page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].filter(face => face.family.includes("Sigma Custom")).map(face => face.status);
  });
  await expect.poll(loaded).toEqual(["loaded"]);
  if (process.env.SIGMA_FONT_SHOTS) await page.screenshot({ path: resolve(process.env.SIGMA_FONT_SHOTS, "fonts.png") });
  await reopen(page);
  await expect.poll(() => page.locator("#sigma-custom-font-faces").textContent()).toContain(family);
  await button(page, "テキスト・数式").click();
  await button(page, "書式").click();
  await page.getByRole("button", { name: "書式・数式ツール" }).click();
  await page.locator(".editor-canvas").getByText("ABC 123", { exact: true }).first().click();
  await button(page, "フォント: 等幅書体").click();
  await expect(page.locator(".font-family-menu").getByText("等幅書体", { exact: true }).first()).toBeVisible();
  await reopen(page);
  await button(page, "その他").click();
  await button(page, "PDFにする").click();
  const preview = page.locator(".preview-drawer .paged-surface-page").first();
  await expect(preview).toBeVisible();
  for (const area of [page.locator(".editor-canvas"), preview]) {
    const run = area.getByText("ABC 123", { exact: true }).first();
    await expect(run).toHaveCSS("font-family", /Sigma Custom Font/);
  }
  await expect.poll(loaded).toEqual(["loaded"]);
  await reopen(page);
  await show(page);
  await button(page, "等幅書体を削除").click();
  await button(page, "削除する").click();
  await expect(button(page, "ファイルを選択")).toBeVisible();
  await expect(page.locator("#sigma-custom-font-faces")).toHaveJSProperty("textContent", "");
});

test("権限を失うと配布書体は表示と書体一覧から外れる", async ({ page }) => {
  let permitted = true, installed = false, updated = false;
  await page.exposeFunction("nativeFont", (request: { method: string; operation: string }) => {
    if (request.method !== "fonts") return { configured: false, user: null };
    if (request.operation === "install") {
      updated = installed;
      installed = true;
    }
    return {
      failed: false,
      rows: permitted ? [{ id: "sample", name: "配布書体", installed, enabled: installed, version: updated ? "2.0.0" : "1.0.0", update: installed && !updated }] : [],
      fonts: permitted && installed ? [{ id: "plugin-" + hash, name: "等幅", hash, format: "ttf", enabled: true }] : [],
    };
  });
  await page.addInitScript(() => {
    Object.assign(window, { webkit: { messageHandlers: { sigmaShared: { postMessage: (window as any).nativeFont } } } });
  });
  await page.route("sigma-app-font://**", route => route.fulfill({ body: font, contentType: "font/ttf", headers: { "Access-Control-Allow-Origin":"*" } }));
  const paragraph = text("p_a", "ABC 123");
  Object.assign(paragraph.children[0], { fontFamily: `"Sigma Plugin Font ${hash}"` });
  await open(page, sample([paragraph], [], "2.1"));
  await show(page);
  await expect(button(page, "更新")).toHaveCount(0);
  await button(page, "入れる").click();
  await expect.poll(() => page.locator("#sigma-custom-font-faces").textContent()).toContain("Sigma Plugin Font " + hash);
  await button(page, "更新").click();
  await expect(page.getByText("フォント · 2.0.0")).toBeVisible();
  await expect(button(page, "更新")).toHaveCount(0);
  permitted = false;
  await button(page, "一覧を読み直す").click();
  await expect(page.getByRole("group", { name: "配布書体" })).toHaveCount(0);
  await expect(page.locator("#sigma-custom-font-faces")).toHaveJSProperty("textContent", "");
});

test("設定の分類から書体を管理し、開き直しても状態を保つ", async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  await page.addInitScript(({ id, hash }) => {
    let enabled = true;
    const name = "等幅書体";
    const postMessage = async ({ method, operation }: { method: string; operation: string }) => {
      if (method !== "fonts") return { configured: false, user: null };
      if (operation === "disable") enabled = false;
      if (operation === "enable") enabled = true;
      return { failed: false, rows: [{ id, name, installed: true, enabled }],
        fonts: enabled ? [{ id, name, hash, format: "ttf", enabled }] : [] };
    };
    Object.assign(window, { webkit: { messageHandlers: { sigmaShared: { postMessage } } } });
  }, { id, hash });
  await page.route("sigma-app-font://**", route => route.fulfill({ body: font, contentType: "font/ttf", headers: { "Access-Control-Allow-Origin":"*" } }));
  await open(page, sample([text("p_a", "三角形の面積")], [], "2.1"));
  await button(page, "その他").click();
  await button(page, "設定").click();
  const dialog = page.getByRole("dialog", { name: "設定", exact: true });
  await dialog.getByRole("button", { name: "拡張機能" }).click();
  await expect(dialog.getByRole("button", { name: "拡張機能" })).toHaveAttribute("aria-current", "true");
  const toggle = page.getByRole("switch", { name: "等幅書体" });
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(dialog.getByRole("button", { name: "一覧を読み直す" })).toBeVisible();
  await expect(button(page, "更新")).toHaveCount(0);
  await page.evaluate(async () => { await document.fonts.ready; });
  if (process.env.SIGMA_FONT_SHOTS) await page.screenshot({ path: resolve(process.env.SIGMA_FONT_SHOTS, "settings.png"), animations: "disabled", scale: "css" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await dialog.getByRole("searchbox").fill("書体");
  await expect(dialog.getByRole("button", { name: "拡張機能" })).toBeVisible();
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await show(page);
  await expect(toggle).toHaveAttribute("aria-checked", "false");
});
