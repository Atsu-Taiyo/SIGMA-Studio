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

const watch = (page: Page) => page.evaluate(() => {
  const log: unknown[][] = [];
  Object.assign(window, { log });
  const name = (el: unknown) => el instanceof Element ? el.tagName.toLowerCase() + (el.getAttribute("data-grip") ? "#" + el.getAttribute("data-grip") : "") + "." + String(el.getAttribute("class")).slice(0, 22) + (el.textContent?.length && el.textContent.length < 6 ? ":" + el.textContent : "") : el === window ? "window" : "document";
  for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "gotpointercapture", "lostpointercapture", "mousedown", "mousemove", "mouseup", "dragstart", "selectstart", "blur", "contextmenu"])
    window.addEventListener(type, e => log.push([Math.round(performance.now()), type, name(e.target), Math.round((e as PointerEvent).clientX), Math.round((e as PointerEvent).clientY), (e as PointerEvent).buttons]), true);
});
/** One line for each run, and all of it when something is missing. */
const told = async (page: Page, kind: string, moves: number, right: boolean, more: unknown) => {
  const log = await page.evaluate(() => (window as unknown as { log: unknown[][] }).log);
  const from = log.findIndex(row => row[1] === "pointerdown"), after = log.slice(from), count = (type: string) => after.filter(row => row[1] === type).length;
  const odd = !right || count("pointermove") !== moves || count("pointerup") !== 1;
  console.log(odd ? "ODD" : "GOOD", kind, JSON.stringify({ right, moves: count("pointermove"), of: moves, up: count("pointerup"), upOn: after.find(row => row[1] === "pointerup")?.[2], more }), odd ? JSON.stringify(after.filter(row => !String(row[1]).startsWith("mouse") || row[1] === "mouseup")) : "");
};

test("linux diag: tabs", async ({ page }) => {
  await twoNotes(page);
  const row = page.locator(".note-tabs");
  await row.getByRole("button", { name: "英語を閉じる" }).click();
  await watch(page);
  const from = (await row.getByRole("tab", { name: "数学" }).boundingBox())!, to = (await row.getByRole("tab", { name: "英語" }).boundingBox())!;
  await page.mouse.move(from.x + 40, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 80, from.y + from.height / 2, { steps: 4 });
  await page.mouse.move(to.x + to.width - 10, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(1000);
  const pulled = await page.locator("[data-pulled]").count(), menu = await page.getByRole("menu").count();
  await told(page, "tabs", 12, !pulled, { pulled, menu, sent: await tabMessages(page) });
});
