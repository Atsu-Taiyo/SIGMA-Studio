import { expect, test, type Page } from "@playwright/test";
import { button } from "./notebook";

/** The app's side: it keeps what the page sends, and answers with a listing of a folder inside the iPad. */
async function library(page: Page) {
  await page.addInitScript(() => {
    const sent: object[] = [];
    Object.assign(window, { sent, webkit: { messageHandlers: { notebook: { postMessage: (message: object) => sent.push(message) } } } });
  });
  await page.goto("/");
  await page.waitForFunction(() => (window as unknown as { sent: { action: string }[] }).sent.some(m => m.action === "ready"));
  await emit(page, "sigma-workspace", { local: true, chosen: "", cloud: false, root: "root", path: [{ id: "f-math", name: "数学" }], items: [
    entry("n-1", "微分"), entry("n-2", "積分"), entry("n-3", "極限"), entry("f-sub", "演習", { folder: true }),
  ] });
  await expect(button(page, "微分")).toBeVisible();
}
const entry = (id: string, name: string, more: object = {}) =>
  ({ id, name, folder: false, modified: Date.UTC(2026, 11, 20, 3), active: false, starred: false, cloudOnly: false, ...more });
const emit = (page: Page, name: string, detail: unknown) => page.evaluate(([name, detail]) => window.dispatchEvent(new CustomEvent(name as string, { detail })), [name, detail]);
type Map = { action: string; items: { id: string; kind: string; selected: boolean; rect: { x: number; y: number; width: number; height: number } }[]; here?: string; area?: object };
const maps = (page: Page) => page.evaluate(() => (window as unknown as { sent: Map[] }).sent.filter(m => m.action === "dragmap")) as Promise<Map[]>;
const lastMap = async (page: Page) => (await maps(page)).at(-1)!;
const sent = (page: Page, operation: string) => page.evaluate(op => (window as unknown as { sent: { action: string; operation?: string }[] }).sent
  .filter(m => m.action === "workspace" && m.operation === op), operation) as Promise<Record<string, unknown>[]>;

test("the app is told where notes, folders and the path above lie, and where the list is", async ({ page }) => {
  await library(page);
  await expect.poll(async () => (await lastMap(page)).items.map(item => item.id + ":" + item.kind).sort())
    .toEqual(["f-sub:folder", "n-1:note", "n-2:note", "n-3:note", "root:crumb"]);
  const map = await lastMap(page);
  expect(map.here).toBe("f-math");
  expect(map.area).toBeTruthy();
  const note = map.items.find(item => item.id === "n-1")!, box = (await button(page, "微分").boundingBox())!;
  expect(note.rect.x).toBeLessThanOrEqual(box.x);
  expect(note.rect.y).toBeLessThanOrEqual(box.y);
  // The places follow the list when the side bar closes.
  await button(page, "サイドバーを閉じる").click();
  // The rightmost column moves less than the full sidebar width. Compare to the actual target after reflow.
  await expect.poll(async () => (await lastMap(page)).items.find(item => item.id === "n-1")!.rect.x).toBeLessThan(note.rect.x - 40);
  await expect.poll(async () => {
    const current = (await lastMap(page)).items.find(item => item.id === "n-1")!.rect;
    const buttonBox = (await button(page, "微分").boundingBox())!;
    return Math.abs(current.x-buttonBox.x) + Math.abs(current.width-buttonBox.width);
  }).toBeLessThan(2);
  // A note which is opened takes the library away, and with it every place to drop.
  await emit(page, "sigma-open", { session: "s", json: "", name: "微分" });
  await expect.poll(async () => (await lastMap(page)).items.length).toBe(0);
});

test("where a drag would land is marked, and what is in the hand is faded", async ({ page }) => {
  await library(page);
  const folder = page.locator(".tablet-folder"), list = page.locator(".tablet-items"), crumb = page.locator("nav [data-drag-kind=crumb]");
  await emit(page, "sigma-drag", { lifted: ["n-2"] });
  await expect(page.locator("article", { has: button(page, "積分") })).toHaveAttribute("data-lifted", "true");
  await emit(page, "sigma-drop", { target: "f-sub" });
  await expect(folder).toHaveAttribute("data-drop", "true");
  await expect(list).not.toHaveAttribute("data-drop");
  await page.screenshot({ path: test.info().outputPath("drop-on-folder.png") });
  await emit(page, "sigma-drop", { target: "root" });
  await expect(folder).not.toHaveAttribute("data-drop");
  await expect(crumb).toHaveAttribute("data-drop", "true");
  // Files from another app land in the folder which is shown.
  await emit(page, "sigma-drop", { target: "f-math" });
  await expect(list).toHaveAttribute("data-drop", "true");
  await emit(page, "sigma-drop", { target: "" });
  await emit(page, "sigma-drag", { lifted: [] });
  await expect(page.locator("[data-drop], [data-lifted]")).toHaveCount(0);
});

test("an item which was lifted and let go does not open", async ({ page }) => {
  await library(page);
  const folder = page.locator(".tablet-folder").getByRole("button").first();
  // The click comes at the end of the touch which lifted it, before or after the app says that the drag is over.
  await emit(page, "sigma-drag", { lifted: ["f-sub"] });
  await folder.dispatchEvent("click");
  await emit(page, "sigma-drag", { lifted: [] });
  await folder.dispatchEvent("click");
  expect(await sent(page, "enter")).toEqual([]);
  await folder.click();
  expect(await sent(page, "enter")).toHaveLength(1);
});

test("several notes are chosen and moved together, by drag or from the menu", async ({ page }) => {
  await library(page);
  await button(page, "選択").click();
  await button(page, "微分").click();
  await button(page, "極限").click();
  await expect(page.getByText("2件を選択")).toBeVisible();
  // A tap chooses: nothing is opened.
  expect(await sent(page, "enter")).toEqual([]);
  await expect.poll(async () => (await lastMap(page)).items.filter(item => item.selected).map(item => item.id).sort()).toEqual(["n-1", "n-3"]);
  await page.screenshot({ path: test.info().outputPath("chosen.png") });
  await button(page, "移動").click();
  await page.getByRole("menuitem", { name: "演習" }).click();
  expect(await sent(page, "move")).toEqual([{ action: "workspace", operation: "move", ids: ["n-1", "n-3"], to: "f-sub" }]);
  await expect(button(page, "選択")).toBeVisible();
  await expect.poll(async () => (await lastMap(page)).items.some(item => item.selected)).toBe(false);
});

test("a move or an import is taken back from its message", async ({ page }) => {
  await library(page);
  await emit(page, "sigma-undoable", { message: "「微分」を「演習」に移動しました", undo: "元のフォルダに戻す", token: "t-1" });
  await expect(page.getByText("「微分」を「演習」に移動しました")).toBeVisible();
  await button(page, "元のフォルダに戻す").click();
  expect(await sent(page, "undo")).toEqual([{ action: "workspace", operation: "undo", token: "t-1" }]);
  await expect(page.getByText("「微分」を「演習」に移動しました")).toHaveCount(0);
});
