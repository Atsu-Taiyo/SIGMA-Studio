import { expect, test, type Locator, type Page } from "@playwright/test";
import { filledNote } from "./fixtures";
import { button, line, shapesOf, slowPage, stylus } from "./notebook";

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
  await expect(page.locator(".note-tabs").getByRole("tab")).toHaveText(["数学"]);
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
  if (!slowPage) expect(took).toBeLessThan(300);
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
  /** Where the paper lies once it has come to rest. How much of its blank edge is under the islands follows from its size. */
  const paper = async () => {
    await expect.poll(() => shown(page).locator(".page-stack").evaluate(el => el.style.transform + el.getAnimations().length)).toBe("0");
    await page.waitForTimeout(80);
    const { x, width } = (await shown(page).locator(".page-canvas").boundingBox())!;
    return { x, width };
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
  await row.getByRole("button", { name: "英語 のタブを閉じる" }).click();
  // Pulled sideways past the other one, by a finger.
  const from = (await row.getByRole("tab", { name: "数学" }).boundingBox())!, to = (await row.getByRole("tab", { name: "英語" }).boundingBox())!;
  await page.mouse.move(from.x + 40, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 80, from.y + from.height / 2, { steps: 4 });
  await page.mouse.move(to.x + to.width - 10, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => tabMessages(page)).toEqual([
    { action: "tabs", operation: "close", id: "B" },
    { action: "tabs", operation: "order", ids: ["B", "A"] },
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
  await page.mouse.up();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText(["閉じる", "ほかを閉じる"]);
  expect(await tabMessages(page)).toEqual([]);
  await menu.getByRole("menuitem", { name: "ほかを閉じる" }).click();
  expect(await tabMessages(page)).toEqual([{ action: "tabs", operation: "others", id: "A" }]);
  await expect(menu).toHaveCount(0);
});

test("tabs narrow before the row scrolls, and a long name is cut short", async ({ page }) => {
  await start(page);
  await open(page, A, "a1", "数学");
  const many = Array.from({ length: 12 }, (_, i) => ({ id: "T" + i, name: i === 3 ? "とても長い名前のノート、二学期の期末試験の復習" : "ノート" + i }));
  await tabs(page, [{ id: "A", name: "数学", session: "a1" }, ...many], "a1");
  await expect(page.locator(".note-tab")).toHaveCount(13);
  const widths = await page.locator(".note-tab").evaluateAll(tabs => tabs.map(tab => tab.getBoundingClientRect().width));
  expect(Math.min(...widths)).toBeGreaterThanOrEqual(104);
  expect(Math.max(...widths)).toBeLessThan(150);
  const row = page.locator(".note-tabs");
  expect(await row.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  // The one in front is scrolled into view.
  await tabs(page, [{ id: "A", name: "数学" }, ...many.slice(0, 11), { ...many[11], session: "a1" }], "a1");
  await expect(row.locator("[data-front]")).toBeInViewport();
  await expect(row.getByRole("tab", { name: many[3].name })).toHaveAttribute("title", many[3].name);
});

/** Landscape and portrait of an 11-inch iPad, both of a smaller one, and the narrow sides of Split View and Slide Over. */
const WINDOWS = [[1194, 834], [834, 1194], [1133, 744], [744, 1133], [375, 834], [320, 834]] as const;
/** What a row shows, from left to right: its name, and whether it has words. */
const buttons = (row: Locator) => row.getByRole("button").evaluateAll(all => all.map(el => {
  const { left, right, top, bottom } = el.getBoundingClientRect();
  return { name: el.getAttribute("aria-label")!, words: el.textContent!.trim(), left, right, top, bottom };
}).sort((a, b) => a.left - b.left));

test("one tab looks like one of two, and its × closes it", async ({ page }) => {
  await start(page);
  await open(page, A, "a1", "数学");
  const one: Tab[] = [{ id: "A", name: "数学", session: "a1" }];
  await tabs(page, one, "a1");
  await expect(shown(page).locator(".editor-canvas .page-canvas")).toBeVisible();
  const tab = page.locator(".note-tab").first(), row = page.locator(".note-tabs");
  const look = () => tab.evaluate(el => {
    const box = (part: Element) => { const { x, y, width, height } = part.getBoundingClientRect(); return [x, y, width, height].map(Math.round); };
    const face = getComputedStyle(el, "::before"), { fontSize, fontWeight, color } = getComputedStyle(el.querySelector("[role=tab]")!);
    return { boxes: [el, ...el.querySelectorAll("button")].map(box), background: face.backgroundColor, border: face.borderColor, fontSize, fontWeight, color };
  });
  for (const [width, height] of WINDOWS) {
    await page.setViewportSize({ width, height });
    await tabs(page, one, "a1");
    await expect(row.getByRole("tab")).toHaveCount(1);
    const single = await look();
    await tabs(page, [...one, { id: "B", name: "英語" }], "a1");
    await expect(row.getByRole("tab")).toHaveCount(2);
    const { boxes: [[x, y, , h]], ...rest } = await look();
    // In a narrow window two tabs share the row; nothing else of the first one changes.
    if (width >= 600) expect(await look(), String(width)).toEqual(single);
    else expect({ x, y, h, ...rest }, String(width)).toEqual({ x: single.boxes[0][0], y: single.boxes[0][1], h: single.boxes[0][3], background: single.background, border: single.border, fontSize: single.fontSize, fontWeight: single.fontWeight, color: single.color });
  }
  await tabs(page, one, "a1");
  await row.getByRole("button", { name: "数学 のタブを閉じる" }).click();
  expect(await tabMessages(page)).toEqual([{ action: "tabs", operation: "close", id: "A" }]);
  // Held, it offers another name and to close it. There are no others to close.
  await row.getByRole("tab", { name: "数学" }).click({ button: "right" });
  await expect(page.getByRole("menuitem")).toHaveText(["名前を変更", "閉じる"]);
});

test("the upper row has the logo, the tabs and the search, the lower one the tools as pictures", async ({ page }) => {
  await twoNotes(page);
  const bar = shown(page).locator(".notebook-tools"), top = bar.locator(".notebook-top"), tools = bar.locator(":scope > .notebook-file");
  for (const [width, height] of WINDOWS) {
    await page.setViewportSize({ width, height });
    // The name is on the tab, and nowhere else on the bar.
    await expect(bar.locator(".notebook-title")).toHaveCount(0);
    await expect.poll(async () => (await buttons(top)).map(b => b.name)).toEqual(["ホーム", "数学 のタブを閉じる", "英語 のタブを閉じる", "検索"]);
    const narrow = width < 600, tight = width < 420, slim = width < 360;
    await expect.poll(async () => (await buttons(tools)).map(b => b.name), { message: String(width) }).toEqual(["ページ一覧", ...(narrow ? [] : ["このページにしおりを付ける"]), "書く", "消しゴム", "なげなわ", "図形", "テキスト・数式",
      ...(tight ? [] : ["赤のポインタ"]), ...(slim ? [] : ["挿入"]), ...(narrow ? [] : ["赤シート", "赤シートの設定"]), "その他"]);
    const upper = await buttons(top), lower = await buttons(tools);
    // Only the number of the page is written out.
    expect([...upper, ...lower].filter(b => b.words && b.name !== "ページ一覧")).toEqual([]);
    expect(lower[0].words.replaceAll(" ", "")).toBe("1/2");
    for (const row of [upper, lower]) for (const [i, b] of row.entries()) {
      expect(b.right - b.left, `${width} ${b.name}`).toBeGreaterThanOrEqual(44);
      expect(b.bottom - b.top, `${width} ${b.name}`).toBeGreaterThanOrEqual(44);
      expect(b.left, `${width} ${b.name}`).toBeGreaterThanOrEqual(i ? row[i - 1].right - .5 : 0);
      expect(b.right, `${width} ${b.name}`).toBeLessThanOrEqual(width);
    }
    // The tools are right below the tabs, and the logo and the search are at the ends.
    expect(Math.min(...lower.map(b => b.top)) - Math.max(...upper.map(b => b.bottom))).toBeLessThanOrEqual(8);
    expect(upper[0].left).toBeLessThanOrEqual(8);
    expect(upper.at(-1)!.right).toBeGreaterThanOrEqual(width - 8);
    await page.screenshot({ path: test.info().outputPath(`bar-${width}.png`) });
  }
});

test("the logo leads home, the search opens under its button, and the note gets another name from its tab", async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  await twoNotes(page);
  const bar = shown(page).locator(".notebook-tools"), row = page.locator(".note-tabs");
  await bar.getByRole("button", { name: "ホーム", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.app.sent.filter(m => m.action === "workspace"))).toEqual([{ action: "workspace" }]);
  const search = bar.getByRole("button", { name: "検索", exact: true });
  await search.click();
  const field = page.locator('.notebook-pop[data-menu="search"]');
  await expect(field.getByRole("searchbox")).toBeFocused();
  const [at, list] = [(await search.boundingBox())!, (await field.boundingBox())!];
  expect(list.y).toBeGreaterThanOrEqual(at.y + at.height);
  expect(Math.abs(list.x + list.width - (at.x + at.width))).toBeLessThanOrEqual(8);
  await search.click();
  await expect(field).toHaveCount(0);
  // Another name, from the menu of the tab in front.
  await row.getByRole("tab", { name: "英語" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "名前を変更" }).click();
  await page.getByRole("textbox", { name: "名前" }).fill("英文法");
  await page.getByRole("dialog", { name: "名前を変更" }).getByRole("button", { name: "閉じる" }).click();
  await expect.poll(() => page.evaluate(() => window.app.sent.filter(m => m.operation === "rename"))).toEqual([{ action: "workspace", operation: "rename", name: "英文法" }]);
  await expect.poll(() => page.evaluate(() => JSON.parse(window.app.saves["b1"] ?? "{}").metadata?.title)).toBe("英文法");
});

test("a long menu ends above the edge of the screen and leaves its own button in sight", async ({ page }) => {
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
