import { expect, test, type Page } from "@playwright/test";
import { filledNote } from "./fixtures";
import { button, line, shapesOf, stylus } from "./notebook";

/**
 * The app's side of the tabs, played by hand: it opens notes under sessions, says which tab is in front, and keeps
 * what each screen saves. Two notes have screens at once, the one in front and the one behind.
 */
declare global { interface Window { app: { saves: Record<string, string>; sent: Record<string, unknown>[] } } }
const note = (id: string) => ({ ...filledNote(2, 0), docId: id });
const A = note("doc_tab_math"), B = note("doc_tab_english");
type Tab = { id: string; name: string; session?: string };

async function start(page: Page) {
  await page.addInitScript(() => {
    window.app = { saves: {}, sent: [] };
    const notebook = { postMessage(message: { action: string; json?: string; session?: string }) {
      if (message.action === "save") window.app.saves[message.session!] = message.json!;
      else window.app.sent.push({ ...message, json: undefined });
    } };
    Object.defineProperty(window, "webkit", { value: { messageHandlers: { notebook } } });
  });
  await page.goto("/");
  await page.waitForFunction(() => window.app.sent.some(m => m.action === "ready"));
}
const emit = (page: Page, name: string, detail: unknown) => page.evaluate(([name, detail]) => window.dispatchEvent(new CustomEvent(name as string, { detail })), [name, detail] as const);
const open = (page: Page, doc: object, session: string, name: string, more: object = {}) =>
  emit(page, "sigma-open", { json: JSON.stringify(doc), session, name, ...more });
const tabs = (page: Page, list: Tab[], front: string, live = list.flatMap(tab => tab.session ? [tab.session] : [])) =>
  emit(page, "sigma-tabs", { tabs: list, front, live });
const shown = (page: Page) => page.locator(".tablet-editor:not([hidden])");
const strokesIn = async (page: Page, session: string) => {
  const json = await page.evaluate(s => window.app.saves[s], session);
  return json ? shapesOf(JSON.parse(json)).length : 0;
};
const tabMessages = (page: Page) => page.evaluate(() => window.app.sent.filter(m => m.action === "tabs"));

/** 数学 is open in front with one stroke, then 英語 opens next to it. */
async function twoNotes(page: Page) {
  await start(page);
  await open(page, A, "a1", "数学");
  await tabs(page, [{ id: "A", name: "数学", session: "a1" }], "a1");
  await expect(shown(page).locator(".editor-canvas .page-canvas")).toBeVisible();
  // One note: no row of tabs.
  await expect(page.locator(".note-tabs")).toHaveCount(0);
  await page.waitForTimeout(700);
  await stylus(page, line(260, 420, 420, 440));
  await expect.poll(() => strokesIn(page, "a1")).toBe(1);
  await open(page, B, "b1", "英語", { keep: "a1" });
  await tabs(page, [{ id: "A", name: "数学", session: "a1" }, { id: "B", name: "英語", session: "b1" }], "b1");
  await expect(shown(page)).toHaveAttribute("data-note-session", "b1");
  await expect(shown(page).locator(".editor-canvas .page-canvas")).toBeVisible();
  await page.waitForTimeout(500);
}

test("two open notes have tabs; the one behind comes back at once, with its history of changes", async ({ page }) => {
  await twoNotes(page);
  const row = page.locator(".note-tabs");
  await expect(row.getByRole("tab")).toHaveText(["数学", "英語"]);
  await expect(row.getByRole("tab", { name: "英語" })).toHaveAttribute("aria-selected", "true");
  // The note behind is still there, hidden, and takes no input.
  await expect(page.locator(".tablet-editor[hidden]")).toHaveAttribute("data-note-session", "a1");
  await page.screenshot({ path: test.info().outputPath("tabs.png") });

  await row.getByRole("tab", { name: "数学" }).click();
  expect(await tabMessages(page)).toEqual([{ action: "tabs", operation: "switch", id: "A" }]);
  // The app answers by bringing it to the front. It is on the screen with its tools within 0.3 s.
  const took = await page.evaluate(async () => {
    const began = performance.now();
    window.dispatchEvent(new CustomEvent("sigma-tabs", { detail: {
      tabs: [{ id: "A", name: "数学", session: "a1" }, { id: "B", name: "英語", session: "b1" }], front: "a1", live: ["a1", "b1"] } }));
    for (;;) {
      await new Promise(requestAnimationFrame);
      const front = document.querySelector('.tablet-editor[data-note-session="a1"]:not([hidden])');
      if (front?.querySelector(".notebook-tools, [data-notebook-tools], .editor-canvas .page-canvas")) return performance.now() - began;
      if (performance.now() - began > 5000) return Infinity;
    }
  });
  test.info().annotations.push({ type: "switch ms", description: took.toFixed(0) });
  expect(took).toBeLessThan(300);
  await expect(page.locator(".tablet-editor[hidden]")).toHaveAttribute("data-note-session", "b1");
  // Undo goes on where it stopped: the stroke written before 英語 opened goes away, in the file of 数学.
  await button(page, "取り消す").click();
  await expect.poll(() => strokesIn(page, "a1")).toBe(0);
  expect(await strokesIn(page, "b1")).toBe(0);
});

test("a stroke written just before the switch goes into its own note", async ({ page }) => {
  await twoNotes(page);
  await tabs(page, [{ id: "A", name: "数学", session: "a1" }, { id: "B", name: "英語", session: "b1" }], "a1");
  await expect(shown(page)).toHaveAttribute("data-note-session", "a1");
  await page.waitForTimeout(400);
  // The pencil leaves the glass, and at once the app takes in what is held back and brings 英語 to the front.
  await stylus(page, line(260, 560, 420, 580));
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("sigma-flush", { detail: true }));
    window.dispatchEvent(new CustomEvent("sigma-tabs", { detail: {
      tabs: [{ id: "A", name: "数学", session: "a1" }, { id: "B", name: "英語", session: "b1" }], front: "b1", live: ["a1", "b1"] } }));
  });
  await expect(shown(page)).toHaveAttribute("data-note-session", "b1");
  await expect.poll(() => strokesIn(page, "a1")).toBe(2);
  expect(await strokesIn(page, "b1")).toBe(0);
});

test("the list of pages is open or closed for all tabs, and shows the note in front beside a paper of the same width", async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  await twoNotes(page);
  const front = (session: string) => tabs(page, [{ id: "A", name: "数学", session: "a1" }, { id: "B", name: "英語", session: "b1" }], session);
  const list = shown(page).locator(".notebook-side");
  /** Where the paper lies once it has come to rest. */
  const paper = async () => {
    await expect.poll(() => shown(page).locator(".page-stack").evaluate(el => el.style.transform + el.getAnimations().length)).toBe("0");
    await page.waitForTimeout(80);
    return (await shown(page).locator(".page-canvas").boundingBox())!;
  };
  const wide = await paper();
  await shown(page).locator(".notebook-count").click();
  await expect(list.locator(".notebook-thumb-page")).toHaveCount(2);
  await expect(list.locator("[data-ink-brush]")).toHaveCount(0);
  const beside = await paper();
  expect(beside.width).toBeLessThan(wide.width - 100);
  // 数学 was behind when the list opened: its paper has made room as well, and its stroke is in the list.
  await front("a1");
  await expect(list.locator("[data-ink-brush]")).toHaveCount(1);
  await expect.poll(paper).toEqual(beside);
  await stylus(page, line(500, 560, 660, 580));
  await expect(list.locator("[data-ink-brush]")).toHaveCount(2);
  await shown(page).locator(".notebook-count").click();
  await expect(list).toBeHidden();
  await front("b1");
  await expect(list).toBeHidden();
  await expect.poll(paper).toEqual(wide);
});

test("a note behind is read again when its file changes, and stays behind", async ({ page }) => {
  await twoNotes(page);
  const changed = { ...A, metadata: { ...A.metadata, title: "数学（直した）" } };
  await open(page, changed, "a2", "数学", { replaces: "a1", again: true });
  await tabs(page, [{ id: "A", name: "数学", session: "a2" }, { id: "B", name: "英語", session: "b1" }], "b1");
  await expect(shown(page)).toHaveAttribute("data-note-session", "b1");
  await expect(page.locator(".tablet-editor[hidden]")).toHaveAttribute("data-note-session", "a2");
  await expect(page.locator(".tablet-editor")).toHaveCount(2);
});

test("tabs close by their ×, move along the row, and a note without a screen is let go", async ({ page }) => {
  await twoNotes(page);
  const row = page.locator(".note-tabs");
  await row.getByRole("button", { name: "英語を閉じる" }).click();
  // Pulled sideways past the other one, by a finger.
  const from = (await row.getByRole("tab", { name: "数学" }).boundingBox())!, to = (await row.getByRole("tab", { name: "英語" }).boundingBox())!;
  await page.mouse.move(from.x + 40, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 80, from.y + from.height / 2, { steps: 4 });
  await page.mouse.move(to.x + to.width - 10, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  await row.getByRole("button", { name: "ノートをタブで開く" }).click();
  expect(await tabMessages(page)).toEqual([
    { action: "tabs", operation: "close", id: "B" },
    { action: "tabs", operation: "order", ids: ["B", "A"] },
    { action: "tabs", operation: "new" },
  ]);
  // A third note opens: the app keeps 英語 behind it and lets 数学 go.
  await open(page, note("doc_tab_physics"), "c1", "物理", { keep: "b1" });
  await tabs(page, [{ id: "A", name: "数学" }, { id: "B", name: "英語", session: "b1" }, { id: "C", name: "物理", session: "c1" }], "c1");
  await expect(page.locator(".tablet-editor")).toHaveCount(2);
  await expect(page.locator('.tablet-editor[data-note-session="a1"]')).toHaveCount(0);
  await expect(row.getByRole("tab")).toHaveText(["数学", "英語", "物理"]);
});

test("holding a tab offers to close it or the others; a hold is not a press", async ({ page }) => {
  await twoNotes(page);
  const tab = page.locator(".note-tabs").getByRole("tab", { name: "数学" });
  const box = (await tab.boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(700);
  // The finger slides on under the menu. The tab stays where it is.
  await page.mouse.move(box.x + 110, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText(["閉じる", "ほかのタブを閉じる"]);
  await expect(page.locator("[data-pulled]")).toHaveCount(0);
  expect(await tabMessages(page)).toEqual([]);
  await menu.getByRole("menuitem", { name: "ほかのタブを閉じる" }).click();
  expect(await tabMessages(page)).toEqual([{ action: "tabs", operation: "others", id: "A" }]);
  await expect(menu).toHaveCount(0);
});

test("tabs narrow before the row scrolls, and a long name is cut short", async ({ page }) => {
  await start(page);
  await open(page, A, "a1", "数学");
  const many = Array.from({ length: 12 }, (_, i) => ({ id: "T" + i, name: i === 3 ? "とても長い名前のノート、二学期の期末試験の復習" : "ノート" + i }));
  await tabs(page, [{ id: "A", name: "数学", session: "a1" }, ...many], "a1");
  const widths = await page.locator(".note-tab").evaluateAll(tabs => tabs.map(tab => tab.getBoundingClientRect().width));
  expect(Math.min(...widths)).toBeGreaterThanOrEqual(96);
  expect(Math.max(...widths)).toBeLessThan(150);
  const row = page.locator(".note-tabs");
  expect(await row.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  // The one in front is scrolled into view.
  await tabs(page, [{ id: "A", name: "数学" }, ...many.slice(0, 11), { ...many[11], session: "a1" }], "a1");
  await expect(row.locator("[data-front]")).toBeInViewport();
  await expect(row.getByRole("tab", { name: many[3].name })).toHaveAttribute("title", many[3].name);
});

test("the tabs take the place of the name on the bar, and a row above it where there is less room", async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  await twoNotes(page);
  const bar = shown(page).locator(".notebook-tools"), row = page.locator(".note-tabs");
  // The name is on the tab, and nowhere else on the bar.
  await expect(bar.locator(".notebook-start .note-tabs")).toBeVisible();
  await expect(bar.locator(".notebook-title")).toHaveCount(0);
  const tools = await bar.locator(".notebook-primary-tools").boundingBox();
  await page.screenshot({ path: test.info().outputPath("bar.png") });
  // Another name, from the menu of the tab in front.
  await row.getByRole("tab", { name: "英語" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "名前を変える" }).click();
  await page.getByRole("textbox", { name: "名前" }).fill("英文法");
  await page.getByRole("button", { name: "変更" }).click();
  await expect.poll(() => page.evaluate(() => window.app.sent.filter(m => m.operation === "rename"))).toEqual([{ action: "workspace", operation: "rename", name: "英文法" }]);
  await expect.poll(() => page.evaluate(() => JSON.parse(window.app.saves["b1"] ?? "{}").metadata?.title)).toBe("英文法");

  const top = async () => (await shown(page).locator(".editor-canvas").boundingBox())!.y;
  for (const [width, height, chrome] of [[834, 1194, 152], [375, 834, 200]]) {
    await page.setViewportSize({ width, height });
    await expect(bar.locator(".notebook-above .note-tabs")).toBeVisible();
    await expect(bar.locator(".notebook-title")).toHaveCount(0);
    // The paper begins where the bar ends.
    await expect.poll(top).toBe(chrome);
    expect((await bar.boundingBox())!.height).toBeLessThanOrEqual(chrome);
    await page.screenshot({ path: test.info().outputPath(`row-${width}.png`) });
  }
  // One note left: its name is back, and the tools are where they were.
  await page.setViewportSize({ width: 1194, height: 834 });
  await tabs(page, [{ id: "B", name: "英語", session: "b1" }], "b1");
  await expect(row).toHaveCount(0);
  await expect(bar.locator(".notebook-title")).toBeVisible();
  expect((await bar.locator(".notebook-primary-tools").boundingBox())!.x).toBe(tools!.x);
});

test("with the row of tabs, a long menu ends above the edge of the screen and leaves its own button in sight", async ({ page }) => {
  await page.setViewportSize({ width: 834, height: 700 });
  await twoNotes(page);
  const more = shown(page).locator(".notebook-tools").getByRole("button", { name: "その他", exact: true });
  await more.click();
  const menu = page.locator('.notebook-pop[data-menu="more"]');
  await expect(menu).toBeVisible();
  const [button, list] = [(await more.boundingBox())!, (await menu.boundingBox())!];
  expect(list.y).toBeGreaterThanOrEqual(button.y + button.height);
  expect(list.y + list.height).toBeLessThanOrEqual(700);
  await more.click();
  await expect(menu).toHaveCount(0);
});
