import { expect, test, type Page } from "@playwright/test";
import { ask, open, PRO, sent } from "./ask-page";
import { button } from "./notebook";

async function settings(page: Page) {
  await button(page, "その他").click();
  await button(page, "設定").click();
  const dialog = page.getByRole("dialog", { name: "設定" });
  await dialog.getByRole("button", { name: "SIGMA AI" }).click();
  return dialog;
}

test("使用量・指示と履歴の範囲を質問に反映する", async ({ page }) => {
  await open(page);
  const dialog = await settings(page);
  await expect(dialog.locator(".note-ai").getByText("SIGMA AI", { exact: true })).toBeVisible();
  await expect(dialog.getByText("10%")).toBeVisible();
  await dialog.getByRole("radio", { name: "回答のみ" }).click();
  await dialog.getByRole("radio", { name: "選択範囲と今回の質問" }).click();
  await dialog.getByLabel("答えの書き方").fill("最後に検算する");
  await dialog.getByRole("button", { name: "閉じる" }).click();
  const panel = await ask(page);
  await panel.getByRole("button", { name: "解き方を教えて" }).click();
  await expect(panel.locator(".tablet-ask-answer[aria-busy=false]")).toHaveCount(1);
  await expect(panel.getByRole("button", { name: "ノートに貼る" })).toHaveCount(0);
  await panel.getByRole("textbox").fill("次の式は？");
  await panel.getByRole("button", { name: "送る" }).click();
  const request = (await sent(page, "method", "aiAsk"))[1];
  expect(request.system).toContain("最後に検算する");
  expect(request.turns).toEqual([{ role: "user", text: "次の式は？" }]);
  expect(request.tools).toBeUndefined();
});

test("自動挿入は検証した数式を一度だけ加える", async ({ page }) => {
  await open(page, PRO, { tool: "formula" });
  const dialog = await settings(page);
  await dialog.getByRole("radio", { name: "自動で挿入" }).click();
  await dialog.getByRole("button", { name: "閉じる" }).click();
  const panel = await ask(page);
  await panel.getByRole("button", { name: "解き方を教えて" }).click();
  await expect(panel.getByRole("button", { name: "ノートに入れました" })).toBeDisabled();
  await expect(page.locator(".editor-canvas .page-canvas [data-overlay-shape-id] .ML__latex")).toHaveCount(1);
  await expect(page.locator(".ProseMirror p", { hasText: "二次方程式を解く。" })).toBeVisible();
});

test("利用枠がないときは設定と購入導線を出さない", async ({ page }) => {
  await open(page, { included: false, plan: "free" });
  const dialog = await settings(page);
  await expect(dialog.getByRole("status")).toContainText("Pro");
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  await expect(dialog.getByRole("link")).toHaveCount(0);
});
