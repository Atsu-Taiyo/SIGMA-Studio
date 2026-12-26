import { expect, test, type Locator, type Page } from "@playwright/test";
import { bodyOf, button, open, reopen, sample, saved, sheetsOf, text } from "./notebook";

async function settings(page: Page) {
  await button(page, "その他").click();
  await button(page, "設定").click();
  return page.getByRole("dialog", { name: "設定", exact: true });
}

/** Whether a number stands right beside its unit and the unit beside ＋, as on the PC, and how wide the box around them is. */
const numberField = (input: Locator) => input.evaluate(number => {
  const box = number.closest("div:has(> button)")!, [from, unit, more, all] = [number, number.nextElementSibling!, box.lastElementChild!, box].map(el => el.getBoundingClientRect());
  return { beside: unit.left - from.right < 2 && more.left - unit.right < 2, width: Math.round(all.width) };
});

test("用紙を変更して開き直す。本文と背景の区切りを保つ", async ({ page }) => {
  await open(page, sample([text("p1", "三角形の面積")], [], "2.1"));
  const dialog = await settings(page);
  await dialog.getByRole("button", { name: "背景の模様" }).click();
  await dialog.getByRole("radio", { name: "方眼" }).click();
  await dialog.getByRole("button", { name: "用紙と余白" }).click();
  await expect(dialog.getByTestId("page-setup-preview")).toHaveCSS("background-image", /linear-gradient/);
  await dialog.getByRole("radio", { name: "横" }).click();
  await dialog.locator("#margin-left").fill("23");
  await dialog.getByRole("radio", { name: "2段" }).click();
  await dialog.getByRole("searchbox").fill("フッター");
  await dialog.getByRole("button", { name: "ヘッダーと番号" }).click();
  await dialog.getByRole("switch", { name: "フッターを表示" }).setChecked(true);
  await dialog.locator("#page-number-start").fill("4");
  await dialog.getByRole("button", { name: "閉じる" }).click();
  expect((await saved(page)).pageLayout).toMatchObject({ orientation: "landscape", marginsMm: { left: 23 },
    flow: { columnCount: 2 }, footer: { enabled: true }, pageNumberStart: 4 });
  expect(sheetsOf(await saved(page))).toMatchObject([{ background: "grid" }]);
  await reopen(page);
  expect(bodyOf(await saved(page))[0].children[0].text).toBe("三角形の面積");
  await settings(page);
  await expect(dialog.locator("#margin-left")).toHaveValue("23");
});

for (const [name, width, height] of [["wide", 1194, 834], ["tall", 834, 1194], ["narrow", 390, 844]] as const) {
  test(`用紙を見ながら設定する ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, sample([text("p1", "三角形の面積")], [], "2.1"));
    const dialog = await settings(page);
    await dialog.getByRole("button", { name: "用紙と余白" }).click();
    await expect(dialog.getByTestId("page-setup-preview")).toBeVisible();
    await page.waitForTimeout(300);
    expect(await numberField(dialog.locator("#margin-left"))).toMatchObject({ beside: true });
    if (process.env.NOTE_SETTINGS_IMAGES) await page.screenshot({ path: process.env.NOTE_SETTINGS_IMAGES + "/" + name + ".png", scale: "css" });
    expect(await dialog.evaluate(d => d.scrollWidth - d.clientWidth)).toBeLessThan(2);
    if (name === "narrow") await dialog.getByRole("button", { name: "設定の一覧に戻る" }).click();
    await dialog.getByRole("button", { name: "見る" }).click();
    expect(await numberField(dialog.getByLabel("表示倍率", { exact: true }))).toEqual({ beside: true, width: 260 });
  });
}

test("画面のキーボードで設定が低くなっても、書いている数字の欄は見える所に残る", async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 810 });
  await open(page, sample([text("p1", "三角形の面積")], [], "2.1"));
  const dialog = await settings(page), field = dialog.locator("#margin-left");
  await dialog.getByRole("button", { name: "用紙と余白" }).click();
  await field.click();
  await expect(field).toBeInViewport({ ratio: 1 });
  // On the iPad the page is lower first, and the dialog, whose height is in dvh, only some frames later.
  await dialog.evaluate(el => { el.style.height = "340px"; });
  await expect.poll(async () => {
    const [number, all] = await Promise.all([field, dialog].map(async part => (await part.boundingBox())!));
    return number.y > all.y && number.y + number.height <= all.y + all.height;
  }).toBe(true);
  await expect(field).toBeFocused();
});

test("新規ノートの既定は今のノートに書き込まない", async ({ page }) => {
  await open(page, sample([text("p1", "元のノート")], [], "2.1"));
  const dialog = await settings(page);
  await dialog.getByRole("button", { name: "新規ノート" }).click();
  await dialog.getByRole("radio", { name: "五線譜" }).click();
  await expect(dialog.getByTestId("page-setup-preview")).toHaveCSS("background-image", /url/);
  await dialog.getByRole("radio", { name: "横", exact: true }).click();
  await dialog.locator("#margin-top").fill("25");
  await dialog.getByRole("button", { name: "閉じる" }).click();
  expect((await saved(page)).pageLayout?.marginsMm?.top).not.toBe(25);
  await page.evaluate(() => localStorage.removeItem("sigma-ipad"));
  // The browser fixture seeds the original on reload. Open a new blank note through the host instead.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-open", { detail: { session: "new" } })));
  await expect(page.locator(".tablet-editor:not([hidden])")).toHaveAttribute("data-note-session", "new");
  await settings(page);
  await expect(dialog.locator("#margin-top")).toHaveValue("25");
  await expect(dialog.getByRole("radio", { name: "横" })).toHaveAttribute("aria-checked", "true");
  await dialog.getByRole("button", { name: "背景の模様" }).click();
  await expect(dialog.getByRole("radio", { name: "五線譜" })).toHaveAttribute("aria-checked", "true");
});

test("異なる背景を既定と同じ無地にまとめて戻せる", async ({ page }) => {
  await open(page, sample([text("p1", "背景")], [], "2.1"));
  const dialog = await settings(page);
  await dialog.getByRole("button", { name: "背景の模様" }).click();
  await dialog.getByRole("radio", { name: "方眼" }).click();
  await dialog.getByRole("button", { name: "ノート全体" }).click();
  await expect(dialog.getByRole("radio", { checked: true })).toHaveCount(0);
  await dialog.getByRole("radio", { name: "無地" }).click();
  await expect(dialog.getByRole("radio", { name: "無地" })).toHaveAttribute("aria-checked", "true");
  expect(sheetsOf(await saved(page))[0].background).toBeUndefined();
});
