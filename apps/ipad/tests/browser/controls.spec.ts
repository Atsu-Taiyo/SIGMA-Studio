import { expect, test, type Page } from "@playwright/test";
import { button, line, LONG, open, sample, strokes, stylus, stylusTap, text, writingSettings } from "./notebook";

/**
 * Only the paper is a place to write. Everything which lies over it is pressed with the pencil like with a finger.
 * `PencilControlTests` in the app goes through all dialogs with touches of a pencil.
 */
const note = () => sample([text("p_a", LONG), text("p_b", LONG)], [], "2.1");
const isOn = (page: Page, name: string) => page.getByRole("switch", { name, exact: true }).getAttribute("aria-checked");
async function tapAt(page: Page, target: ReturnType<Page["locator"]>) {
  await target.scrollIntoViewIfNeeded();
  const { x, y, width, height } = (await target.boundingBox())!;
  const app = (writes: boolean) => page.evaluate(detail => { window.dispatchEvent(new CustomEvent("sigma-writing", { detail })); }, writes);
  await app(true);
  await page.waitForTimeout(60);
  await page.touchscreen.tap(x + width / 2, y + height / 2);
  await app(false);
  await page.waitForTimeout(80);
}

test("「…」の設定は、ペンシルで押しても効く", async ({ page }) => {
  await open(page, note());
  await tapAt(page, dialog.getByRole("button", { name: "閉じる" }));
  await expect(page.getByRole("switch")).toHaveCount(1);
  await stylusTap(page, "設定");
  const dialog = page.getByRole("dialog", { name: "設定" });
  await tapAt(page, dialog.getByRole("button", { name: "書く", exact: true }));
  for (const [name, before, after] of [["指で書く", "false", "true"], ["ぐちゃぐちゃに書いて消す", "true", "false"], ["書いた線を紙面に固定する", "false", "true"]]) {
    expect(await isOn(page, name), name).toBe(before);
    await tapAt(page, page.getByRole("switch", { name, exact: true }));
    expect(await isOn(page, name), name).toBe(after);
  }
  await tapAt(page, page.getByRole("combobox", { name: "消し方" }));
  await tapAt(page, page.getByRole("option", { name: "なぞった所だけ消す" }));
  await expect(page.getByRole("combobox", { name: "消し方" })).toHaveText("なぞった所だけ消す");
  await tapAt(page, dialog.getByRole("button", { name: "閉じる" }));
  await expect(page.getByRole("switch", { name: "指で書く" })).toHaveCount(0);
  await stylusTap(page, "消しゴム");
  await expect(button(page, "なぞった所だけ消す")).toHaveAttribute("aria-pressed", "true");
  expect(await strokes(page)).toEqual([]);
});

test("ダブルタップと握る操作は、設定で選んだ動きをする", async ({ page }) => {
  await open(page, note());
  const side = (gesture: string, system: string) => page.evaluate(detail => { window.dispatchEvent(new CustomEvent("sigma-pencil-action", { detail })); }, { gesture, system });
  await writingSettings(page);
  for (const [name, choice] of [["ダブルタップ", "何もしない"], ["握る", "消しゴムと切り替え"]]) {
    await page.getByRole("combobox", { name }).click();
    await page.getByRole("option", { name: choice }).click();
  }
  await page.getByRole("dialog", { name: "設定" }).getByRole("button", { name: "閉じる" }).click();
  await side("tap", "eraser");
  await expect(button(page, "書く")).toHaveAttribute("aria-pressed", "true");
  await side("squeeze", "nothing");
  await expect(button(page, "消しゴム")).toHaveAttribute("aria-pressed", "true");
});

test("ダイアログを開いている間は、下の紙に線が引かれない", async ({ page }) => {
  await open(page, note());
  await stylusTap(page, "その他");
  await stylusTap(page, "新しく作る");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await stylus(page, line(300, 420, 520, 600));
  await expect(dialog).toBeVisible();
  await tapAt(page, page.getByRole("radio", { name: "ホワイトボード" }));
  await expect(page.getByRole("radio", { name: "ホワイトボード" })).toHaveAttribute("aria-checked", "true");
  await tapAt(page, page.getByRole("button", { name: "キャンセル" }));
  await expect(dialog).toHaveCount(0);
  // Beside a dialog the paper shows through, and is not written on either.
  await stylusTap(page, "その他");
  await stylusTap(page, "新しく作る");
  await stylus(page, line(60, 300, 60, 700));
  if (await dialog.count()) await tapAt(page, page.getByRole("button", { name: "キャンセル" }));
  expect(await strokes(page)).toEqual([]);
  // The paper takes the pencil again at once.
  await stylus(page, line(200, 500, 300, 520));
  expect(await strokes(page)).toHaveLength(1);
});
