import { expect, test, type Page } from "@playwright/test";
import { button, ERASED, erased, open, openEraser, pick, reopen, sample, setEraser, strokes, stylus, text } from "./notebook";

const note = () => sample([text("p1", "図を描く")], [], "2.1");
async function settings(page: Page, section: string) {
  await button(page, "その他").click();
  await button(page, "設定").click();
  const dialog = page.getByRole("dialog", { name: "設定", exact: true });
  await dialog.getByRole("button", { name: section, exact: true }).click();
  return dialog;
}

test("筆記と消しゴムはその他・道具の島・設定で共通", async ({ page }) => {
  await open(page, note());
  const dialog = await settings(page, "書く");
  await dialog.getByRole("switch", { name: "指で書く" }).click();
  await dialog.getByRole("button", { name: "消しゴムの大きさ 16" }).click();
  await dialog.getByText("部分", { exact: true }).click();
  await dialog.getByText("鉛筆", { exact: true }).click();
  await dialog.getByText("消したら前の道具に戻る", { exact: true }).click();
  // The page in sight is erased from the island only: here it lies under the settings.
  await expect(dialog.getByRole("button", { name: /消す$/ })).toHaveCount(0);
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await reopen(page);
  await button(page, "その他").click();
  await expect(page.getByRole("switch", { name: "指で書く" })).toBeChecked();
  await button(page, "その他").click();
  await pick(page, "消しゴム");
  await expect(button(page, "消しゴムの大きさ 16")).toHaveAttribute("aria-pressed", "true");
  const pop = await openEraser(page);
  await expect(pop.getByRole("radio", { name: "部分" })).toBeChecked();
  await expect(pop.getByRole("switch", { name: "消したら前の道具に戻る" })).toBeChecked();
  expect(await erased(pop)).toEqual(ERASED.filter(kind => kind !== "鉛筆"));
  await pop.getByText("消したら前の道具に戻る", { exact: true }).click();
  await setEraser(page, { mode: "線ごと", size: 4, takes: ERASED.filter(kind => kind !== "ペン") });
  await settings(page, "書く");
  await expect(dialog.getByRole("button", { name: "消しゴムの大きさ 4" })).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByRole("radio", { name: "線ごと" })).toBeChecked();
  await expect(dialog.getByRole("switch", { name: "消したら前の道具に戻る" })).not.toBeChecked();
  expect(await erased(dialog)).toEqual(ERASED.filter(kind => kind !== "ペン"));
});

test("図形化を止めると長く止めても手書きのまま", async ({ page }) => {
  await open(page, note());
  const dialog = await settings(page, "書く");
  await dialog.getByRole("button", { name: "オフ" }).click();
  await dialog.getByRole("button", { name: "閉じる" }).click();
  const stroke = () => stylus(page, Array.from({ length: 20 }, (_, i) => [160 + 12 * i, 470 + 5 * Math.sin(i / 6)]), { hold: 900 });
  await stroke();
  expect((await strokes(page)).at(-1).props.points.length).toBeGreaterThan(2);
  await settings(page, "書く");
  await dialog.getByRole("button", { name: "標準" }).click();
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await stroke();
  expect((await strokes(page)).at(-1).props.points.length).toBe(2);
});

test("表示の倍率と言語を変えて開き直す", async ({ page }) => {
  await open(page, note());
  const dialog = await settings(page, "見る");
  await dialog.getByLabel("表示倍率", { exact: true }).fill("150");
  await dialog.getByRole("button", { name: "English" }).click();
  await dialog.getByRole("button", { name: "Close" }).click();
  await button(page, "More").click();
  await expect(page.getByRole("switch", { name: "Draw with finger" })).toBeVisible();
  await expect(page.getByText("150%", { exact: true })).toBeVisible();
  await reopen(page);
  await expect(button(page, "More")).toBeVisible();
});

test("狭い幅でもPencilと消しゴムを項目名の隣で選べる", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, note());
  const dialog = await settings(page, "書く");
  for (const label of ["指で書く", "ダブルタップ", "握る", ...ERASED, "消したら前の道具に戻る"]) {
    const control = dialog.getByRole(["ダブルタップ", "握る"].includes(label) ? "combobox" : "switch", { name: label, exact: true });
    const row = await dialog.getByText(label, { exact: true }).boundingBox();
    const box = await control.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(row!.x + row!.width);
    expect(Math.abs((box!.y + box!.height / 2) - (row!.y + row!.height / 2))).toBeLessThan(2);
  }
  // The rows of the two ways have a line which explains them, and the choice in the middle beside both.
  for (const mode of ["部分", "線ごと"]) {
    const { x, y, width, height } = (await dialog.getByRole("radio", { name: mode }).boundingBox())!, name = (await dialog.getByText(mode, { exact: true }).boundingBox())!;
    expect([width, height]).toEqual([16, 16]);
    expect(x).toBeGreaterThan(name.x + name.width);
    expect(y + height / 2).toBeGreaterThan(name.y);
    expect(y + height / 2).toBeLessThan(name.y + 44);
  }
  await expect(dialog.getByRole("combobox", { name: "ダブルタップ" })).toHaveText("iPadの設定に合わせる");
});
