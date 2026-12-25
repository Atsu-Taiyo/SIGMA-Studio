import { expect, test, type Locator, type Page } from "@playwright/test";
import { filledNote } from "./fixtures";
import { button, open, sample, text } from "./notebook";

/**
 * Dialogs without a button to save: what is typed is taken when the dialog closes, by its × at the top right, a press
 * outside, Escape or the return key. A name half typed is kept until then, and is there again after the app has ended.
 */
type Message = { action: string; operation?: string; id?: string; name?: string; token?: string };
declare global { interface Window { heard: Message[] } }
const FRONT = { width: 1194, height: 834 }, UPRIGHT = { width: 834, height: 1194 }, SPLIT = { width: 375, height: 834 };
const emit = (page: Page, name: string, detail: unknown) => page.evaluate(([name, detail]) => window.dispatchEvent(new CustomEvent(name as string, { detail })), [name, detail] as const);
/** What the page told the app about names, in order. */
const heard = (page: Page) => page.evaluate(() => window.heard.filter(m => m.action === "workspace").map(({ action, ...rest }) => rest));
const dialog = (page: Page) => page.getByRole("dialog", { name: "名前を変更" });
const field = (page: Page) => dialog(page).getByRole("textbox", { name: "名前" });
const toast = (page: Page) => page.locator("[data-toast]:not([data-toast=empty])");
/** The ways out of a dialog. */
const LEAVE = {
  "×": (page: Page) => dialog(page).getByRole("button", { name: "閉じる" }).click(),
  外側: (page: Page) => page.mouse.click(20, 700),
  完了キー: (page: Page) => field(page).press("Enter"),
};

async function start(page: Page) {
  await page.addInitScript(() => {
    window.heard = [];
    Object.defineProperty(window, "webkit", { value: { messageHandlers: { notebook: { postMessage: (message: Message) => window.heard.push(message) } } } });
  });
  await page.goto("/");
  await page.waitForFunction(() => window.heard.some(m => m.action === "ready"));
}
async function library(page: Page) {
  await start(page);
  const items = ["力学", "英語"].map(name => ({ id: name, name, folder: false, modified: 1, active: false, starred: false, cloudOnly: false }));
  await emit(page, "sigma-workspace", { local: true, chosen: "", cloud: false, root: "root", path: [], items });
}
const rename = async (page: Page) => {
  await button(page, "力学 の操作").click();
  await page.getByRole("menuitem", { name: "名前を変更" }).click();
  await expect(field(page)).toBeFocused();
};
const note = (id: string) => JSON.stringify({ ...filledNote(1, 0), docId: id });
/** Two notes in tabs, `front` in front, as the app lists them. */
async function tabs(page: Page, front: "a" | "b" = "a") {
  for (const [session, name] of [["b", "英語"], ["a", "力学"]]) await emit(page, "sigma-open", { session, name, json: note("doc_" + session), keep: "b" });
  await switchTo(page, front);
}
async function switchTo(page: Page, front: "a" | "b") {
  await emit(page, "sigma-tabs", { front, live: ["a", "b"], tabs: [{ id: "A", name: "力学", session: "a" }, { id: "B", name: "英語", session: "b" }] });
  await expect(page.locator(".tablet-editor:not([hidden])")).toHaveAttribute("data-note-session", front);
  await expect(page.locator(".tablet-editor:not([hidden]) .page-canvas")).toBeVisible();
}
const renameTab = async (page: Page) => {
  await page.locator(".note-tabs").getByRole("tab", { name: "力学" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "名前を変更" }).click();
  await expect(field(page)).toBeFocused();
};

for (const [way, leave] of Object.entries(LEAVE)) test(`一覧の名前は、${way}で閉じたときに1回だけ保存され、打っている間は端末の控えにだけ入る`, async ({ page }) => {
  await library(page);
  await rename(page);
  // Nothing to press but the ×.
  expect(await dialog(page).getByRole("button").evaluateAll(all => all.map(b => b.getAttribute("aria-label") ?? b.textContent))).toEqual(["閉じる"]);
  for (const typed of ["運", "運動", "運動量"]) await field(page).fill(typed);
  expect(await heard(page)).toEqual(["運", "運動", "運動量"].map(name => ({ operation: "naming", id: "力学", name })));
  await leave(page);
  await expect(dialog(page)).toHaveCount(0);
  expect((await heard(page)).slice(3)).toEqual([{ operation: "rename", id: "力学", name: "運動量" }, { operation: "naming", id: "力学" }]);
});

test("名前を空にして閉じても、変えずに閉じても、元の名前のまま", async ({ page }) => {
  await library(page);
  for (const typed of ["", "　 ", "力学"]) {
    await rename(page);
    await field(page).fill(typed);
    await LEAVE["×"](page);
    await expect(dialog(page)).toHaveCount(0);
  }
  const messages = await heard(page);
  expect(messages.filter(m => m.operation === "rename")).toEqual([]);
  expect(messages.at(-1)).toEqual({ operation: "naming", id: "力学" });
});

test("一覧でした操作の直後に、何が戻るかを書いたボタンが出る", async ({ page }) => {
  await library(page);
  await emit(page, "sigma-undoable", { message: "名前を変更しました", undo: "前の名前に戻す", token: "t1" });
  await expect(toast(page)).toContainText("名前を変更しました");
  await button(page, "前の名前に戻す").click();
  expect(await heard(page)).toEqual([{ operation: "undo", token: "t1" }]);
  await expect(toast(page)).toHaveCount(0);
});

test("開いているノートの名前も閉じたときに保存され、直後に前の名前へ戻せる", async ({ page }) => {
  await page.setViewportSize(FRONT);
  await start(page);
  await tabs(page);
  await renameTab(page);
  await field(page).fill("運動量");
  expect(await heard(page)).toEqual([]);
  await LEAVE["×"](page);
  await expect(toast(page)).toContainText("名前を変更しました");
  expect(await heard(page)).toEqual([{ operation: "rename", name: "運動量" }]);
  await button(page, "前の名前に戻す").click();
  await expect(toast(page)).toHaveCount(0);
  expect((await heard(page)).at(-1)).toEqual({ operation: "rename", name: "力学" });
  await page.waitForTimeout(400);
  await expect(toast(page)).toHaveCount(0);
});

test("名前を打っている途中でアプリが閉じても、開き直すと打ったところから続けられる", async ({ page }) => {
  await page.setViewportSize(FRONT);
  await start(page);
  await tabs(page);
  await renameTab(page);
  await field(page).fill("運動量と力");
  // The page ends without a word, as when the app is ended.
  await page.reload();
  await page.waitForFunction(() => window.heard.some(m => m.action === "ready"));
  await tabs(page, "b");
  // Not over another note.
  await page.waitForTimeout(300);
  await expect(dialog(page)).toHaveCount(0);
  await switchTo(page, "a");
  await expect(field(page)).toHaveValue("運動量と力");
  await LEAVE["×"](page);
  expect((await heard(page)).filter(m => m.operation === "rename")).toEqual([{ operation: "rename", name: "運動量と力" }]);
  // It was taken: the next start does not ask again.
  await page.reload();
  await page.waitForFunction(() => window.heard.some(m => m.action === "ready"));
  await tabs(page);
  await page.waitForTimeout(300);
  await expect(dialog(page)).toHaveCount(0);
});

test("名前を打っている間に別のノートが前に来ても、そのノートの名前は変わらない", async ({ page }) => {
  await page.setViewportSize(FRONT);
  await start(page);
  await tabs(page);
  await renameTab(page);
  await field(page).fill("運動量");
  await switchTo(page, "b");
  await expect(dialog(page)).toHaveCount(0);
  expect((await heard(page)).filter(m => m.operation === "rename")).toEqual([]);
  await switchTo(page, "a");
  await expect(field(page)).toHaveValue("運動量");
});

/** × stands at the top right of `surface`, and is 44 pt or more to press. */
async function closesAtTheRight(surface: Locator) {
  const close = surface.getByRole("button", { name: "閉じる", exact: true }).first();
  const at = (await close.boundingBox())!, on = (await surface.boundingBox())!;
  expect(on.x + on.width - (at.x + at.width), "from the right").toBeLessThanOrEqual(24);
  expect(at.y - on.y, "from the top").toBeLessThanOrEqual(20);
  // The area to press is larger than what is drawn, and not the same on each side.
  const reach = await close.evaluate(el => {
    const { left, top, width, height } = el.getBoundingClientRect(), x = left + width / 2, y = top + height / 2;
    const far = (dx: number, dy: number) => { let n = 0; while (n < 60 && el.contains(document.elementFromPoint(x + dx * (n + 1), y + dy * (n + 1)))) n++; return n; };
    return [far(-1, 0) + far(1, 0) + 1, far(0, -1) + far(0, 1) + 1];
  });
  expect(Math.min(...reach), "44 pt to press").toBeGreaterThanOrEqual(43);
}

for (const [view, size] of Object.entries({ 横向き: FRONT, 縦向き: UPRIGHT, "Split View": SPLIT })) test(`${view}: どのダイアログも×は右上にあり、画面からはみ出さず、保存や完了のボタンが無い`, async ({ page }) => {
  await page.setViewportSize(size);
  const surface = page.getByRole("dialog"), leave = () => surface.getByRole("button", { name: "閉じる", exact: true }).first().click();
  const check = async () => {
    await expect(surface).toBeVisible();
    await closesAtTheRight(surface);
    const box = (await surface.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(size.width);
    const named = await surface.getByRole("button").evaluateAll(all => all.map(b => b.getAttribute("aria-label") ?? b.textContent ?? ""));
    expect(named.filter(name => /^(完了|保存|変更|適用)/.test(name))).toEqual([]);
    await leave();
    await expect(surface).toHaveCount(0);
  };
  await library(page);
  await rename(page);
  await check();
  for (const name of ["ノート", "新しいフォルダ"]) {
    await button(page, "新しく作る").click();
    await page.getByRole("menuitem", { name, exact: true }).click();
    await check();
  }
  await emit(page, "sigma-notice", { title: "取り込めませんでした", message: "別のファイルを選んでください。" });
  await check();
});

test("設定と、挿入から開くダイアログも×は右上にあり、狭い幅で一覧へ戻る操作は同じ行の左上にある", async ({ page }) => {
  await page.setViewportSize(SPLIT);
  await open(page, sample([text("p_a", "数列の極限")], [], "2.1"));
  const surface = page.getByRole("dialog");
  await button(page, "その他").click();
  await button(page, "設定").click();
  await closesAtTheRight(surface);
  await surface.getByRole("button", { name: "背景の模様" }).click();
  // The way back takes the left of the same line, and the name of what is shown stands beside it.
  await closesAtTheRight(surface);
  const back = surface.getByRole("button", { name: "設定の一覧に戻る" }), at = (await back.boundingBox())!, on = (await surface.boundingBox())!;
  expect(at.x - on.x).toBeLessThanOrEqual(24);
  expect(at.y - on.y).toBeLessThanOrEqual(20);
  await expect(surface.getByRole("heading", { name: "背景の模様" })).toBeVisible();
  await back.click();
  await expect(surface.getByRole("heading", { name: "設定", exact: true })).toBeVisible();
  await surface.getByRole("button", { name: "閉じる" }).click();
  await button(page, "挿入").click();
  await page.locator(".notebook-pop[data-menu=insert]").getByRole("button", { name: "動画", exact: true }).click();
  await closesAtTheRight(surface);
});
