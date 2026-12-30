import { expect, test, type Page } from "@playwright/test";
import "../../../desktop/tests/electron/node-mathlive";
import { SPLASH_MAX_VISIBLE_MS } from "../../../desktop/src/components/StartupSplash";
import { createTableShapeProps } from "../../../desktop/src/components/editor/overlay-canvas/shapes/table";
import type { SigmaDocument } from "../../../desktop/src/features/document";
import { ShareService } from "../../../desktop/tests/helpers/share-service";
import { touch } from "./fingers";
import { make, material } from "./material";
import { button, line, LONG, marked, ready, sample, sheetsOf, stored, strokes, stylus, text, transfer } from "./notebook";
import { TabletApp } from "./tablet-app";
import { expectMark, lettersOf, withWriting, type Written } from "./written";

/** The app side of the bridge: it records what the page asks for, and answers with a listing. */
async function library(page: Page, items: object[] = [], more: object = {}, path = "/") {
  await page.addInitScript(() => {
    const sent: object[] = [];
    const host = window as unknown as {preview?(message:object):Promise<unknown>};
    Object.assign(window, { sent, webkit: { messageHandlers: { sigmaShared: host.preview && { postMessage: (m: object)=>host.preview?.(m) }, notebook: { postMessage: (message: object) => sent.push(message) },
      convert: { postMessage: async (message: object) => { sent.push(message); return (window as unknown as { convert(message: object): unknown }).convert(message); } } } } });
  });
  await page.goto(path);
  await page.waitForFunction(() => (window as unknown as { sent: { action: string }[] }).sent.some(m => m.action === "ready"));
  await list(page, items, more);
}
const list = (page: Page, items: object[], more: object = {}) => page.evaluate(detail => window.dispatchEvent(new CustomEvent("sigma-workspace", { detail })),
  { local: true, chosen: "", cloud: false, root: "root", path: [], items, ...more });
const sent = (page: Page, action: string) => page.evaluate(name => (window as unknown as { sent: { action: string }[] }).sent.filter(m => m.action === name), action) as Promise<Record<string, unknown>[]>;
const note = (name: string, more: object = {}) => ({ id: name, name, folder: false, modified: Date.UTC(2026, 11, 20, 3), active: false, starred: false, cloudOnly: false, ...more });
const made = async (page: Page) => {
  const { name, json } = (await sent(page, "workspace")).findLast(m => m.operation === "create")!;
  return { name, doc: JSON.parse(json as string) };
};

/** Notes when the logo begins to go, how many ms it has been whole and at rest by then. */
const timeLogo = (page: Page) => page.addInitScript(() => new MutationObserver(changes => {
  for (const { target } of changes) if ((target as Element).matches(".startup-splash.is-leaving")) {
    const [motion] = (target as Element).querySelector(".startup-splash-logo")!.getAnimations();
    // Under the splash it does not move.
    if (motion) Object.assign(window, { seen: performance.now() - Number(motion.startTime) - Number(motion.effect!.getComputedTiming().endTime) });
  }
}).observe(document, { subtree: true, attributeFilter: ["class"] }));
/** The last one. */
const seen = (page: Page) => page.evaluate(() => (window as unknown as { seen: number }).seen);

for (const [name, path, turnA] of [["starts with ∀, and then writes its logo", "/index.html", true], ["writes its logo at once when its page is loaded once more", "/again.html", false]] as const) {
  test(`the app ${name}, until the library is there`, async ({ page, request }) => {
    const wrong: string[] = [];
    page.on("console", message => { if (message.type() === "error") wrong.push(message.text()); });
    page.on("pageerror", error => wrong.push(error.message));
    // It is in the page itself, and moves before any script has run.
    const drawn = await (await request.get(path)).text();
    expect(drawn).toContain("startup-splash-logo");
    expect(drawn.includes("startup-splash-mark")).toBe(turnA);
    await timeLogo(page);
    await library(page, [note("数学")], {}, path);
    await expect(page.locator(".note-loading, [data-startup-splash]")).toHaveCount(0);
    expect(await seen(page)).toBeGreaterThan(999);
    await button(page, "数学").click();
    expect((await sent(page, "workspace")).at(-1)).toEqual({ action: "workspace", operation: "enter", id: "数学" });
    // The page takes over what was drawn into it as it is.
    expect(wrong).toEqual([]);
  });
}

const splash = (page: Page) => page.locator("[data-startup-splash]");
/** The app starts with a splash which does not go by itself: its motion takes a minute, and its limit does not come. */
const waits = (page: Page) => page.addInitScript(limit => {
  addEventListener("DOMContentLoaded", () => document.head.insertAdjacentHTML("beforeend", "<style>.startup-splash * { animation-duration:60s !important; }</style>"));
  const timer = window.setTimeout;
  // The timers of the slow page (`late.js`) are a little longer.
  window.setTimeout = ((run: () => void, ms = 0, ...rest: unknown[]) => ms >= limit && ms < limit + 100 ? 0 : timer(run, ms, ...rest)) as typeof setTimeout;
}, SPLASH_MAX_VISIBLE_MS);

test("who touches the splash does not wait for its motion, and what is under it hears nothing of that touch", async ({ page }) => {
  await waits(page);
  await library(page, [note("数学")], {}, "/index.html");
  const { x, y, width, height } = (await button(page, "数学").boundingBox())!, at = [x + width / 2, y + height / 2] as const;
  await splash(page).evaluate(cover => {
    const heard: string[] = [];
    for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "click"]) addEventListener(type, () => heard.push(type), true);
    // Unless this is prevented, iPadOS makes a press or a drag of the touch.
    addEventListener("touchstart", event => { if (!event.defaultPrevented) heard.push("touchstart"); });
    // A touch which comes just as the splash begins to go is still one on the splash.
    const kept = new Promise<string[]>(done => new MutationObserver((_, watch) => {
      watch.disconnect();
      const motion = cover.getAnimations().find(motion => (motion as CSSAnimation).animationName === "splash-held")!;
      done([0, 149, 151].map(ms => { motion.currentTime = ms; return getComputedStyle(cover).pointerEvents; }));
    }).observe(cover, { attributeFilter: ["class"] }));
    Object.assign(window, { heard, kept });
  });
  await touch(page, "touchStart", at);
  expect(await page.evaluate(() => (window as unknown as { kept: Promise<string[]> }).kept)).toEqual(["auto", "auto", "none"]);
  // The card is under the finger now.
  await expect(splash(page)).toHaveCount(0);
  await touch(page, "touchMove", [at[0] + 4, at[1]]);
  await touch(page, "touchEnd", [at[0] + 4, at[1]]);
  await page.touchscreen.tap(...at);
  await expect.poll(async () => (await sent(page, "workspace")).filter(m => m.operation === "enter")).toHaveLength(1);
  const heard = () => page.evaluate(() => (window as unknown as { heard: string[] }).heard.splice(0));
  expect(await heard()).toEqual(["pointerdown", "touchstart", "pointerup", "click"]);

  // The logo of a load is touched in the same way.
  const cover = page.locator(".note-loading");
  await loading(page, true);
  await penComes(page);
  await loading(page, false);
  await touch(page, "touchStart", at);
  await expect(cover).toHaveCount(0);
  await touch(page, "touchEnd", at);
  expect(await heard()).toEqual([]);
  // A button under it is pressed as any other.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-import-progress", { detail: { name: "教科書" } })));
  await button(page, "キャンセル").tap();
  expect(await sent(page, "open")).toEqual([{ action: "open", operation: "stop" }]);
});

test("a pencil which lands on the splash before the app is there does not wait either, and writes from its next stroke on", async ({ page }) => {
  let land = () => {};
  const landed = new Promise<void>(done => { land = done; });
  await page.route("**/notebook.js", async route => { await landed; await route.continue(); });
  await page.addInitScript(json => localStorage.setItem("sigma-ipad", json), JSON.stringify(stored(sample([text("p_1", "本文の一行目")]))));
  await waits(page);
  await page.goto("/index.html", { waitUntil: "commit" });
  await splash(page).waitFor();
  await stylus(page, line(300, 500, 340, 540), { lift: false });
  land();
  // It is still on the glass when the note comes out under it, and goes on over the paper.
  await expect(splash(page)).toHaveCount(0);
  await ready(page);
  await stylus(page, line(340, 540, 500, 700), { down: false });
  expect(await strokes(page)).toHaveLength(0);
  await stylus(page, line(300, 500, 500, 700));
  expect(await strokes(page)).toHaveLength(1);
});

const loading = (page: Page, on: boolean) => page.evaluate(detail => window.dispatchEvent(new CustomEvent("sigma-loading", { detail })), on);
/** The quiet second is over, in the time of the logo itself. */
const penComes = (page: Page) => page.waitForFunction(() => {
  const start = document.querySelector(".note-loading .startup-splash-logo")?.getAnimations()[0]?.startTime;
  return typeof start === "number" && performance.now() > start + 1000;
});
/** What is seen of the logo over the app at a moment of its motion, however slow the machine is: how much of each part, and the picture. */
async function at(page: Page, ms: number) {
  const parts = await page.locator(".note-loading").evaluate((cover, ms) => {
    for (const motion of cover.getAnimations({ subtree: true })) { motion.pause(); motion.currentTime = ms; }
    const seen = (part: string, pseudo?: string) => Math.round(Number(getComputedStyle(part ? cover.querySelector(part)! : cover, pseudo).opacity) * 100) / 100;
    return { ground: seen("", "::before"), stage: seen(".startup-splash-stage"), logo: seen(".startup-splash-logo"), pen: seen(".note-reveal") * seen(".note-reveal > :last-child") };
  }, ms);
  const { x, y, width, height } = (await page.locator(".note-loading .startup-splash-logo-frame").boundingBox())!;
  /** From a share of its height on. */
  const picture = (from = 0) => page.screenshot({ clip: { x, y: y + height * from, width, height: height * (1 - from) }, animations: "allow" });
  return { parts, picture };
}

test("a note on its way shows nothing for a second, then the logo as when the app starts, and a way back when it takes long", async ({ page }) => {
  await timeLogo(page);
  await library(page, [note("数学")]);
  const cover = page.locator(".note-loading");
  await loading(page, true);
  // The stage is never transparent: WebKit would not have its parts ready when the note keeps the page busy.
  expect((await at(page, 0)).parts).toEqual({ ground: 0, stage: 1, logo: 0, pen: 0 });
  expect((await at(page, 800)).parts).toEqual({ ground: 0, stage: 1, logo: 0, pen: 0 });
  const begin = await at(page, 1000), empty = await begin.picture(.58);
  expect(begin.parts).toEqual({ ground: 1, stage: 1, logo: 0, pen: 0 });
  // The pen is in the middle of the Σ. Nothing is seen yet of what it writes after that.
  const middle = await at(page, 1408);
  expect(middle.parts).toEqual({ ground: 1, stage: 1, logo: 0, pen: 1 });
  expect(empty.equals(await middle.picture(.58))).toBe(true);
  const whole = await at(page, 1930), written = await whole.picture();
  expect(whole.parts).toEqual({ ground: 1, stage: 1, logo: 1, pen: 0 });
  expect(empty.equals(await whole.picture(.58))).toBe(false);
  // What is written is the logo in every pixel, as it stands where less motion is asked for.
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(written.equals(await (await at(page, 1930)).picture())).toBe(true);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(cover).toContainText("ノートを開いています");
  await button(page, "ノートの一覧へ").click();
  expect((await sent(page, "workspace")).at(-1)).toEqual({ action: "workspace" });
  await expect(cover).toHaveCount(0);

  // A file which cannot be opened, and one which can.
  await loading(page, true);
  await loading(page, false);
  await expect(cover).toHaveCount(0);
  await loading(page, true);
  await page.evaluate(json => window.dispatchEvent(new CustomEvent("sigma-open", { detail: { session: "s", json, name: "数学" } })), JSON.stringify(sample([text("p_1", "本文の一行目")])));
  await expect(page.locator(".editor-canvas .page-canvas")).toContainText("本文の一行目");
  await expect(cover).toHaveCount(0);

  // Once the pen has come it writes the logo to its end, however soon after that the load is over.
  await loading(page, true);
  await penComes(page);
  await loading(page, false);
  await expect(cover).toHaveCount(0);
  expect(await seen(page)).toBeGreaterThan(999);
});

test("where less motion is asked for, the whole logo is there at once, or after the same second, and is seen as long", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await timeLogo(page);
  await library(page, [], {}, "/index.html");
  await expect(splash(page)).toHaveCount(0);
  expect(await seen(page)).toBeGreaterThan(999);
  await loading(page, true);
  await penComes(page);
  await loading(page, false);
  await expect(page.locator(".note-loading")).toHaveCount(0);
  expect(await seen(page)).toBeGreaterThan(999);
  await loading(page, true);
  await expect(page.locator(".note-loading .note-reveal")).toBeHidden();
  expect((await at(page, 800)).parts).toMatchObject({ ground: 0, stage: 0, logo: 1 });
  expect((await at(page, 1000)).parts).toMatchObject({ ground: 1, stage: 1, logo: 1 });
});

test("the root is a single heading and only child folders have a path back", async ({ page }) => {
  await library(page);
  const nav = page.getByRole("navigation", { name: "現在のフォルダ" });
  const heading = nav.getByRole("heading");
  const root = { id: "root", name: "このiPad内" };
  await expect(heading).toHaveText(root.name);
  await expect(nav.getByRole("button")).toHaveCount(0);

  // Some listings include the root in the path as well as in the root field.
  await list(page, [], { path: [root] });
  await expect(nav).toHaveText(root.name);
  await expect(nav.getByRole("button")).toHaveCount(0);

  const child = { id: "child", name: root.name };
  await list(page, [], { path: [root, child, { id: "lesson", name: "数学" }] });
  await expect(heading).toHaveText("数学");
  await expect(nav.getByRole("button")).toHaveText([root.name, child.name]);
  await nav.getByRole("button").first().click();
  expect((await sent(page, "workspace")).at(-1)).toMatchObject({ operation: "enter", id: root.id });
  await list(page, []);
  await expect(nav).toHaveText(root.name);
});

test("a new note starts on the chosen paper, and the choice is kept", async ({ page }) => {
  await library(page);
  await button(page, "ノート").click();
  await page.getByRole("radio", { name: "コーネル" }).click();
  await page.getByRole("button", { name: "B5" }).click();
  await page.getByRole("button", { name: "横", exact: true }).click();
  await page.getByRole("textbox", { name: "名前" }).fill("英語");
  await button(page, "作成").click();
  const first = await made(page);
  expect(first.name).toBe("英語");
  expect(first.doc).toMatchObject({ metadata: { title: "英語" }, pageLayout: { preset: "B5", orientation: "landscape", background: "cornell" } });
  expect(first.doc.pageLayout.pageSize.widthMm).toBeGreaterThan(first.doc.pageLayout.pageSize.heightMm);
  expect(first.doc.content.map((block: { type: string }) => block.type)).toEqual(["pageSection", "paragraph"]);
  // The creation menu keeps the chosen paper.
  await button(page, "新しく作る").click();
  await page.getByRole("menuitem", { name: "ノート", exact: true }).click();
  await button(page, "作成").click();
  const second = await made(page);
  expect(second.name).toBe("無題のノート");
  expect(second.doc.pageLayout).toMatchObject({ preset: "B5", background: "cornell" });
  expect(second.doc.docId).not.toBe(first.doc.docId);
});

test("on an iPad on its side, what makes the note is in sight without moving the list", async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 810 });
  await library(page);
  await button(page, "ノート").click();
  const make = button(page, "作成");
  await expect(make).toBeInViewport({ ratio: 1 });
  // The rest of the choices go under it, and the last one can be brought above it.
  const name = page.getByRole("textbox", { name: "名前" });
  await name.scrollIntoViewIfNeeded();
  await name.click();
  await name.fill("横向き");
  await make.click();
  expect((await made(page)).name).toBe("横向き");
});

test("above the keyboard of the screen the dialog is lower, and the name which is written stays in sight", async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 810 });
  await library(page);
  await button(page, "ノート").click();
  const name = page.getByRole("textbox", { name: "名前" }), make = button(page, "作成"), leave = button(page, "閉じる");
  await name.click();
  // The app makes the page as high as the keyboard leaves it (`App.swift`).
  await page.setViewportSize({ width: 1194, height: 420 });
  for (const way of [make, leave]) await expect(way).toBeInViewport({ ratio: 1 });
  await expect.poll(async () => {
    const [field, above, below] = await Promise.all([name, leave, make].map(async item => (await item.boundingBox())!));
    return field.y > above.y + above.height && field.y + field.height < below.y;
  }).toBe(true);
  await expect(name).toBeFocused();
});

test("a whiteboard is made with its background, and opens with the pens", async ({ page }) => {
  await library(page);
  await button(page, "ホワイトボード").click();
  await expect(page.getByRole("radio", { name: "コーネル" })).toHaveCount(0);
  await page.getByRole("radio", { name: "方眼" }).click();
  await button(page, "作成").click();
  const { name, doc } = await made(page);
  expect(name).toBe("無題のボード");
  expect(doc).toMatchObject({ content: [], pageLayout: { preset: "whiteboard", background: "grid" } });
  await page.evaluate(json => window.dispatchEvent(new CustomEvent("sigma-open", { detail: { session: "s", json, name: "板書" } })), JSON.stringify(doc));
  await expect(page.locator(".editor-canvas .whiteboard-canvas")).toBeVisible();
  await expect(button(page, "書く")).toBeVisible();
  await expect(page.locator(".note-tabs").getByRole("tab")).toHaveText(["板書"]);
});

/** 「PDFに書き込む」 takes a PDF in with room to write. The app picks it and draws its pages; here a small picture stands in for each. */
async function pdf(page: Page, room: string, size = { width: 595, height: 842, count: 2 }) {
  await page.evaluate(size => {
    (window as unknown as { convert: unknown }).convert = (message: { pick?: string[]; pdf?: string }) =>
      message.pick ? { name: "第3章.pdf", base64: btoa("%PDF-1.4") } : message.pdf ? { src: "data:image/png;base64,iVBORw0KGgo=", ...size } : true;
    // Only the WebKit of Apple's systems draws a PDF as a picture. An empty one, as large as the page, stands in for it.
    const make = URL.createObjectURL, { width, height } = size;
    URL.createObjectURL = source => (source as Blob).type === "application/pdf"
      ? "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>`) : make(source);
  }, size);
  await button(page, "PDFに書き込む").click();
  const dialog = transfer(page, "取り込む"), take = dialog.getByRole("button", { name: "取り込む", exact: true });
  await expect(dialog.getByRole("radio", { name: "PDF", exact: true })).toBeChecked();
  await dialog.getByRole("group", { name: "書き込む余白" }).getByRole("button", { name: room, exact: true }).click();
  // Nothing comes in before the last button is pressed, and that waits for a file.
  await expect(take).toBeDisabled();
  await button(page, "ファイルを選ぶ").click();
  await expect(dialog.getByRole("figure")).toHaveText("第3章.pdf");
  await expect(dialog.locator("figure img")).toBeVisible();
  const shown = await dialog.locator("figure img").evaluate(img => { const { width, height } = img.parentElement!.getBoundingClientRect(); return width / height; });
  await take.click();
  await expect(dialog).toHaveCount(0);
  expect(await sent(page, "imported")).toEqual([{ action: "imported", report: "" }]);
  const doc = await page.evaluate(() => JSON.parse((window as unknown as { sent: { json?: string }[] }).sent.find(m => m.json)!.json!));
  // The dialog has shown the first page on the paper it lies on now, with the same room beside it.
  expect(shown).toBeCloseTo(doc.pageLayout.pageSize.widthMm / doc.pageLayout.pageSize.heightMm, 1);
  return doc;
}
for (const [room, width, height] of [["なし", 210, 297.2], ["下", 210, 445.8], ["右", 336, 297.2]] as const) {
  test(`a PDF becomes pages to write on (${room})`, async ({ page }) => {
    await library(page);
    const doc = await pdf(page, room);
    expect(doc.pageLayout.pageSize.widthMm).toBeCloseTo(width, 0);
    expect(doc.pageLayout.pageSize.heightMm).toBeCloseTo(height, 0);
    expect(sheetsOf(doc)).toHaveLength(2);
    expect(doc.pageLayout.background).toBe(room === "なし" ? undefined : "lines");
    const { shapes } = doc.pageLayout.overlay.overlaySnapshot;
    expect(shapes).toHaveLength(2);
    for (const picture of shapes) expect(picture).toMatchObject({ type: "image", locked: true, stackLayer: "background", x: 0 });
    // The page of the PDF keeps its shape, whatever room there is.
    expect(shapes[0].props.w / shapes[0].props.h).toBeCloseTo(595 / 842, 1);
  });
}

for (const [name, width, height, count] of [["A4", 595.28, 841.89, 1], ["B5", 515.91, 728.5, 1], ["a slide", 960, 540, 1], ["A4 of three pages", 595.28, 841.89, 3]] as const) {
  test(`a PDF lies exactly on its paper and adds no page (${name})`, async ({ page }) => {
    await library(page);
    const doc = await pdf(page, "なし", { width, height, count });
    await page.evaluate(json => window.dispatchEvent(new CustomEvent("sigma-open", { detail: { session: "s", json, name: "資料" } })), JSON.stringify(doc));
    const canvas = page.locator(".editor-canvas .page-canvas"), pictures = canvas.locator("[data-overlay-shape-id]");
    const off = () => canvas.evaluate(root => {
      const scale = root.getBoundingClientRect().width / root.offsetWidth;
      const sheets = Array.from(root.querySelectorAll(".a4-page-sheet"), el => el.getBoundingClientRect());
      return Array.from(root.querySelectorAll("[data-overlay-shape-id]"), (el, i) => {
        const at = el.getBoundingClientRect(), paper = sheets[i];
        return Math.max(...[at.left - paper.left, at.top - paper.top, at.right - paper.right, at.bottom - paper.bottom].map(Math.abs)) / scale;
      });
    });
    await expect(pictures).toHaveCount(count);
    await expect.poll(async () => Math.max(...await off())).toBeLessThan(.7);
    await expect(canvas).toHaveAttribute("data-page-count", String(count));
    // The colours lie above the first page, not on it, however wide the page is.
    // The paper starts a little below the islands, which cover nothing of a page without a blank edge.
    const island = (await page.locator(".notebook-island").first().boundingBox())!, top = (await canvas.boundingBox())!.y;
    expect(top).toBeGreaterThanOrEqual(island.y + island.height); expect(top).toBeLessThan(island.y + island.height + 16);
    if (count < 2) return;
    // The next page takes the place of the first one, and nothing is left behind.
    await button(page, "ページ一覧").click();
    await button(page, "1 ページ").click();
    await expect(button(page, "2 ページ").locator(".overlay-shape-image")).toHaveCount(1);
    await expect(button(page, "選ぶ")).toBeVisible();
    await button(page, "選ぶ").click();
    await button(page, "1 ページ").click();
    await button(page, "削除").click();
    await expect(pictures).toHaveCount(count - 1);
    await expect.poll(async () => Math.max(...await off())).toBeLessThan(.7);
    await expect(canvas).toHaveAttribute("data-page-count", String(count - 1));
  });
}

test("a long import shows how far it is and can be stopped", async ({ page }) => {
  await library(page);
  await page.evaluate(() => { (window as unknown as { convert: unknown }).convert = async (message: { page: number }) => {
    if (message.page > 2) await new Promise(done => setTimeout(done, 400));
    return { src: "data:image/png;base64,iVBORw0KGgo=", width: 595, height: 842, count: 40 };
  }; });
  await page.evaluate(base64 => window.dispatchEvent(new CustomEvent("sigma-import", { detail: { name: "教科書.pdf", base64 } })), Buffer.from("%PDF-1.4").toString("base64"));
  await expect(page.getByText(/^\d+ \/ 40 ページ$/)).toBeVisible();
  await button(page, "キャンセル").click();
  expect(await sent(page, "open")).toEqual([{ action: "open", operation: "stop" }]);
  await expect.poll(() => sent(page, "imported")).toMatchObject([{ operation: "close" }]);
  await expect(page.locator(".note-loading")).toHaveCount(0);
  expect((await page.evaluate(() => (window as unknown as { sent: { json?: string }[] }).sent.filter(m => m.json))).length).toBe(0);
});

test("notes are found, sorted, renamed, copied, moved and deleted", async ({ page }) => {
  await library(page, [note("数学", { folder: true }), note("力学", { modified: 3 }), note("英語", { modified: 9 }), note("数列", { modified: 5, starred: true })]);
  const names = () => page.locator(".tablet-notes article > button:first-child").evaluateAll(all => all.map(el => el.getAttribute("aria-label")));
  await expect.poll(names).toEqual(["英語", "数列", "力学"]);
  await button(page, "新しい順").click();
  await page.getByRole("menuitemradio", { name: "名前順" }).click();
  await expect.poll(names).toEqual([...["英語", "数列", "力学"]].sort((a, b) => a.localeCompare(b, "ja")));
  await page.getByRole("searchbox", { name: "すべてを検索" }).fill("数");
  await expect.poll(names).toEqual(["数列"]);
  await page.getByRole("searchbox", { name: "すべてを検索" }).fill("");
  const pick = async (item: string) => { await button(page, "力学 の操作").click(); await page.getByRole("menuitem", { name: item }).click(); };
  await pick("名前を変更");
  await page.getByRole("textbox", { name: "名前" }).fill("運動量");
  await button(page, "閉じる").click();
  await pick("複製");
  await button(page, "力学 の操作").click();
  await page.getByRole("menuitem", { name: "移動" }).click();
  await page.getByRole("menuitem", { name: "数学" }).click();
  await pick("削除");
  await expect(page.getByText("「ファイル」アプリの「最近削除した項目」から元に戻せます。")).toBeVisible();
  await button(page, "削除する").click();
  expect((await sent(page, "workspace")).filter(m => m.id === "力学" && m.operation !== "naming").map(({ operation, name, to }) => ({ operation, name, to })))
    .toEqual([{ operation: "rename", name: "運動量" }, { operation: "duplicate" }, { operation: "move", to: "数学" }, { operation: "remove" }]);
});

const searchField = (page: Page) => page.getByRole("searchbox", { name: "すべてを検索" });
/** The results as they stand in the list: the name, and the words around what was found inside. */
const results = (page: Page) => page.locator(".tablet-notes article").evaluateAll(all => all.map(item =>
  [item.querySelector("strong")!.textContent, item.querySelector(".workspace-search-excerpt")?.getAttribute("title") ?? "", item.querySelector("mark")?.textContent ?? ""]));

test("検索は、名前の結果をすぐ出し、本文で見つかったノートを前後の文と一緒にあとから足す。端末に無いノートは名前だけを探す", async ({ page }) => {
  const words: Record<string, string> = { 演習: "はじめに\u001f正三角形の面積を求めよ", 力学: "三角台を滑る物体", 英語: "Triangle", 三角比: "三角" }, read: string[] = [];
  let answer = () => {};
  const answered = new Promise<void>(done => { answer = done; });
  const inLibrary = (name: string, modified: number, more: object = {}) => note(name, { body: "body_" + name, modified, ...more });
  await page.exposeFunction("preview", async ({ method, id, bodies, search }: { method: string; id: string; bodies: string[]; search: boolean }) => {
    if (method === "account") return { configured: false, user: null };
    if (method === "libraryIndex") return search ? [inLibrary("力学", 9, { location: "このiPad内 / 物理" })] : [];
    // The words of one note were kept from the last time.
    if (method === "libraryTexts") return bodies.includes("body_英語") ? [{ body: "body_英語", modified: 5, text: "doc_英語\n正三角形 equilateral triangle" }] : [];
    if (method !== "libraryText") return null;
    read.push(id);
    await answered;
    return `doc_${id}\n${words[id]}`;
  });
  await library(page, [note("物理", { folder: true }), inLibrary("演習", 7), inLibrary("三角比", 3), inLibrary("英語", 5), inLibrary("三角の復習", 1, { cloudOnly: true })]);
  await searchField(page).fill("三角");
  // Those with the words in their names are there at once, and what was kept. The rest is still being read.
  await expect.poll(() => results(page)).toEqual([["三角比", "", ""], ["三角の復習", "", ""], ["英語", "正三角形 equilateral triangle", "三角"]]);
  await expect(page.getByText("本文も検索中…")).toBeVisible();
  await expect(page.getByText("このiPadにまだ届いていないノート1件は、名前だけを探しました")).toBeVisible();
  answer();
  await expect.poll(() => results(page)).toEqual([["三角比", "", ""], ["三角の復習", "", ""],
    ["力学", "三角台を滑る物体", "三角"], ["演習", "正三角形の面積を求めよ", "三角"], ["英語", "正三角形 equilateral triangle", "三角"]]);
  await expect(page.getByText("本文も検索中…")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "演習", exact: true })).toHaveAccessibleDescription(/正三角形の面積を求めよ$/);
  // Nothing is fetched from the cloud for the search.
  expect([...read].sort()).toEqual(["三角比", "演習", "力学"].sort());
  await searchField(page).fill("四角");
  await expect(page.getByText("「四角」は見つかりません")).toBeVisible();
  expect(read).toHaveLength(3);
  await button(page, "すべて表示").click();
  await expect(searchField(page)).toHaveValue("");
  await expect(page.locator(".tablet-notes article")).toHaveCount(4);
});

/** A note of several pages with words in each kind of place: far down in the text and over two formats, in a formula, a text box, a table, and the header from the second page on. */
function everyPlace(): SigmaDocument {
  const content: object[] = Array.from({ length: 90 }, (_, i) => text("p_" + i, LONG));
  content[60] = { id: "mixed", type: "paragraph", children: [{ type: "text", text: "一辺が等しい正三" }, { type: "text", text: "角形の", marks: ["bold"] }, { type: "text", text: "面積を求めよ。" }] };
  content[75] = { id: "formula", type: "paragraph", children: [{ type: "text", text: "次の関数" }, { type: "mathInline", id: "cosh", tex: "\\cosh x", display: "inline" }] };
  const box = make("text", "box", 300, 2700, 200, 27), { w, h, table } = createTableShapeProps("plain", 300, 80), [cell] = table.cells;
  Object.assign(box.props, { blocks: [text("box_p", "余白の注")] });
  const cells = [{ ...cell, content: [text("cell_p", "合計点")] }, ...table.cells.slice(1)];
  const doc = material([box, { id: "table", type: "tableShape", x: 200, y: 4000, rotation: 0, props: { w, h, table: { ...table, cells } } }], {}, content);
  doc.pageLayout!.header = { enabled: true, heightMm: 12, offsetMm: 6, showOnFirstPage: false, blocks: [text("head", "期末考査の範囲")] } as never;
  return { ...doc, docId: "doc_every_place", metadata: { ...doc.metadata, title: "演習" } };
}

test("本文で見つかった結果を押すと、その教材の見つかった所を開く", async ({ page }) => {
  // As iPadOS 26 does it: at once, and once more when it draws (`scroll-by.ts`).
  await page.addInitScript(() => {
    const by = Element.prototype.scrollBy as (this: Element, to: ScrollToOptions) => void;
    Element.prototype.scrollBy = function (this: Element, x?: ScrollToOptions | number, y?: number) {
      const to = typeof x === "object" ? x : { left: x, top: y };
      by.call(this, to);
      if (to.behavior !== "smooth") requestAnimationFrame(() => by.call(this, to));
    };
  });
  const actor = "00000000-0000-4000-8000-0000000000a1", tablet = new TabletApp(page, new ShareService([actor]), null, { actorId: actor, email: "alice@example.test", displayName: "alice" });
  tablet.put(everyPlace());
  tablet.put({ ...material([], {}, [text("only", "正三角形")]), docId: "doc_other", metadata: { title: "正三角形" } } as SigmaDocument);
  const far = make("text", "far", 3000, 2600, 200, 27), board = material([{ ...far, props: { ...far.props, blocks: [text("far_p", "遠くの箱")] } }], {}, []);
  tablet.put({ ...board, docId: "doc_board", metadata: { title: "板書" }, pageLayout: { ...board.pageLayout, preset: "whiteboard", canvas: { type: "whiteboard" } } } as SigmaDocument);
  await tablet.start();
  const seen = async () => (await marked(page, true)).map(({ words, box }) => [words, box]);
  // It opens with the first one, and comes back to the front with the others.
  for (const [words, place] of [["正三角形の面", ["正三角形の面", null]], ["cosh", ["coshx", null]], ["余白", ["余白", "box"]], ["合計点", ["合計点", "table"]], ["考査", ["考査", null]]] as const) {
    await searchField(page).fill(words);
    await page.getByRole("button", { name: "演習", exact: true }).click();
    await expect.poll(seen, words).toEqual([place]);
    await expect(page.locator(".notebook-found[data-now]"), words).toBeInViewport({ ratio: 1 });
    // The paper comes to rest with them.
    await expect.poll(() => page.locator(".editor-canvas").evaluate(async view => {
      const places = new Set<number>();
      for (let i = 0; i < 10; i++) { places.add(view.scrollTop); await new Promise(requestAnimationFrame); }
      return places.size;
    }), words).toBe(1);
    await button(page, "ホーム").click();
  }
  // A board does not scroll: it is moved until they are in its middle.
  await searchField(page).fill("遠くの箱");
  await page.getByRole("button", { name: "板書", exact: true }).click();
  await expect.poll(async () => {
    const [mark, room] = await Promise.all([".whiteboard-canvas > .notebook-found[data-now]", ".whiteboard-page-canvas"].map(async at => (await page.locator(at).boundingBox({ timeout: 8_000 }))!));
    return Math.round(Math.hypot(mark.x + mark.width / 2 - room.x - room.width / 2, mark.y + mark.height / 2 - room.y - room.height / 2));
  }).toBeLessThanOrEqual(2);
  await button(page, "ホーム").click();
  // One which has the words in its name opens as it was left.
  await searchField(page).fill("正三角形");
  await page.getByRole("button", { name: "正三角形", exact: true }).click();
  await ready(page);
  expect(await seen()).toEqual([]);
});

test("手書きの文字でも見つかり、読み終えたノートから結果に加わる。押すと、書いた所を開いて印を付ける", async ({ page }) => {
  const actor = "00000000-0000-4000-8000-0000000000a1", tablet = new TabletApp(page, new ShareService([actor]), null, { actorId: actor, email: "alice@example.test", displayName: "alice" });
  const put = (title: string, words: string, layout: object, ...written: Written[]) => {
    const doc = material([], {}, words ? [text("p_" + title, words)] : []);
    tablet.put(withWriting({ ...doc, docId: "doc_" + title, metadata: { title }, pageLayout: { ...doc.pageLayout, ...layout } } as SigmaDocument, ...written));
  };
  const circle: Written = { words: "円の面積", x: 100, y: 200 }, area: Written = { words: "三角形の面積", x: 420, y: 700, sheet: 2 }, far: Written = { words: "三角比", x: 3000, y: 2600 };
  put("合同", "次の図で、底辺と高さが等しい二つの三角形は合同", {}, { words: "三角定規", x: 100, y: 300 });
  put("平面", "", {}, circle, area);
  put("板書", "", { preset: "whiteboard", canvas: { type: "whiteboard" } }, { words: "斜面の上の物体の", x: 100, y: 100 }, far);
  put("小テスト", "", {}, { words: "三角関数", x: 100, y: 200, sheet: 1 });
  tablet.unread.add("小テスト");
  await tablet.start();
  await searchField(page).fill("三角");
  /** What is shown before the words of the results which are written by hand. */
  const places = () => page.locator(".workspace-search-place").evaluateAll(all => all.map(place => {
    const kind = place.previousElementSibling as HTMLElement | null;
    return (kind?.offsetWidth ? kind.textContent : "") + place.textContent!;
  }));
  // The words of the text come before those written by hand, and only one place of each note is shown.
  await expect.poll(() => results(page)).toEqual([["合同", "…の図で、底辺と高さが等しい二つの三角形は合同", "三角"], ["板書", "…面の上の物体の 三角比", "三角"], ["平面", "三角形の面積", "三角"]]);
  // The words around it give way in a card which is this narrow, and not the word which was found.
  expect(await page.locator(".workspace-search-words").evaluateAll(all => all.map(line => {
    const box = (part: Element | Range) => part.getBoundingClientRect(), before = line.firstElementChild!, words = document.createRange();
    words.selectNodeContents(before);
    const mark = box(line.querySelector("mark")!), from = box(line).left + 8, to = box(line).right - 24;
    return [before.textContent && box(words).left < from - 1 ? "cut" : "whole", mark.left > from - 1 && mark.right < to + 1 ? "in sight" : `${mark.left - from} ${to - mark.right}`];
  }))).toEqual([["cut", "in sight"], ["cut", "in sight"], ["whole", "in sight"]]);
  expect(await places()).toEqual(["手書き", "3ページ"]);
  const upright = page.viewportSize()!;
  await page.setViewportSize({ width: upright.height, height: upright.width });
  await expect.poll(places).toEqual(["手書き", "手書き・3ページ"]);
  await page.setViewportSize(upright);
  // It does not say that there is nothing, as long as something is still to be read.
  await expect(page.getByText("手書きも検索中…（残り 1 件）")).toBeVisible();
  // Without room for the number it goes as a whole, and the words stay.
  const told = () => page.locator(".workspace-body-search-progress").evaluate(line => [...line.querySelectorAll(":scope > * > span")]
    .filter(part => part.getBoundingClientRect().top < line.getBoundingClientRect().bottom && part.scrollWidth <= part.clientWidth).map(part => part.textContent));
  expect(await told()).toEqual(["手書きも検索中…", "（残り 1 件）"]);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(told).toEqual(["手書きも検索中…"]);
  await page.setViewportSize(upright);
  await searchField(page).fill("三角関数");
  await expect.poll(() => results(page)).toEqual([]);
  // Also not for a moment, when the last one has been read and its result comes in.
  const missing = await page.evaluateHandle(() => {
    const said: string[] = [], look = () => { const message = document.querySelector(".tablet-empty"); if (message) said.push(message.textContent!); };
    look();
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true });
    return said;
  });
  await tablet.readHandwriting("小テスト");
  await expect.poll(() => results(page)).toEqual([["小テスト", "三角関数", "三角関数"]]);
  expect(await missing.jsonValue()).toEqual([]);
  // The places slide in beside the results again since the window became wider: until they are there, the card is wide enough for both words.
  await expect.poll(places).toEqual(["2ページ"]);
  await expect(page.getByText(/手書きも検索中/)).toHaveCount(0);
  await searchField(page).fill("三角錐");
  await expect(page.getByText("「三角錐」は見つかりません")).toBeVisible();

  // It opens at the place which is shown: of two words the first which is there, and not the one on a later page.
  await searchField(page).fill("三角形 面積");
  await expect.poll(async () => (await results(page)).find(([name]) => name === "平面")).toEqual(["平面", "円の面積", "面積"]);
  await page.getByRole("button", { name: "平面", exact: true }).click();
  await expectMark(page, lettersOf(circle).slice(2));
  // It is shown for a moment, and nothing is chosen.
  await expect(page.locator(".notebook-found")).toHaveCount(0, { timeout: 8000 });
  await expect(page.locator(".notebook-selection")).toHaveCount(0);
  await button(page, "ホーム").click();
  await searchField(page).fill("三角形");
  await page.getByRole("button", { name: "平面", exact: true }).click();
  await expectMark(page, lettersOf(area).slice(0, 3));
  await button(page, "ホーム").click();
  await searchField(page).fill("三角比");
  await page.getByRole("button", { name: "板書", exact: true }).click();
  await expectMark(page, lettersOf(far));
});

test("the note and its file have one name, and it hands over a picture of its first page", async ({ page }) => {
  await library(page);
  await page.evaluate(json => window.dispatchEvent(new CustomEvent("sigma-open", { detail: { session: "s", json, name: "数列 2" } })), JSON.stringify(sample([text("p_1", "本文の一行目")])));
  await expect(page.locator(".editor-canvas .notebook-preview")).toBeAttached();
  const tab = page.locator(".note-tabs").getByRole("tab");
  await expect(tab).toHaveText(["数列 2"]);
  await page.waitForTimeout(700);
  const size = await page.evaluate(async () => {
    const detail: { done?: Promise<object> } = {};
    window.dispatchEvent(new CustomEvent("sigma-cover", { detail }));
    return detail.done;
  });
  expect(size).toMatchObject({ width: 280 });
  await expect(page.locator(".notebook-cover")).toContainText("本文の一行目");
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-cover-done")));
  await expect(page.locator(".notebook-cover")).toHaveCount(0);
  await button(page, "その他").click();
  await button(page, "名前を変更").click();
  await page.getByRole("textbox", { name: "名前" }).fill("極限");
  await page.getByRole("dialog", { name: "名前を変更" }).getByRole("button", { name: "閉じる" }).click();
  await expect.poll(async () => (await sent(page, "workspace")).at(-1)).toEqual({ action: "workspace", operation: "rename", name: "極限" });
  // A new note can be started from here as well.
  await button(page, "その他").click();
  await button(page, "新しく作る").click();
  await expect(page.getByRole("radio", { name: "ホワイトボード" })).toBeVisible();
});

test("新しく作るにまとめた操作は空のフォルダからも使える", async ({page}) => {
  await library(page);
  const choose = async (name: string) => { await button(page,"新しく作る").click(); await page.getByRole("menuitem", { name, exact:true }).click(); };
  await choose("保存先を選ぶ");
  expect(await sent(page,"folder")).toEqual([{ action:"folder" }]);
  await choose("取り込む…");
  const dialog = transfer(page,"取り込む");
  await expect(dialog.getByRole("radio")).toHaveText(["PDF","Goodnotes","PowerPoint","TeX","画像","sigmaファイル","テキスト"]);
  // A file which is dropped now is for the dialog, not for the list under it.
  expect((await sent(page,"dragmap")).at(-1)).toEqual({ action:"dragmap", items:[] });
  await dialog.getByRole("button",{name:"閉じる"}).click();
  await expect.poll(async () => (await sent(page,"dragmap")).at(-1)).toHaveProperty("area");
  await choose("新しいフォルダ");
  await page.getByRole("textbox",{name:"名前"}).fill("演習");
  await button(page,"作成").click();
  expect(await sent(page,"workspace")).toEqual([{ action:"workspace", operation:"create", folder:true, name:"演習" }]);
});

test("2ページ目だけを変えても同じ表紙を使い、1ページ目の修正で更新する", async ({page}) => {
  await library(page);
  async function firstPage(first: string, second: string) {
    const json = JSON.stringify(sample([text("a",first),{...text("b",second),pagination:{break:true}}]));
    await page.evaluate(detail=>window.dispatchEvent(new CustomEvent("sigma-open",{detail})), {session: first+second, json});
    await expect(page.locator(".editor-canvas .notebook-preview")).toBeAttached();
    await expect(page.locator(".editor-canvas .page-flow").first()).toContainText(second);
    await page.waitForTimeout(500);
    const result = await page.evaluate(async()=>{
      const detail: { done?: Promise<{page:string}> } = {};
      window.dispatchEvent(new CustomEvent("sigma-cover",{detail}));
      return (await detail.done)?.page;
    });
    await expect(page.locator(".notebook-cover")).toContainText(first);
    await expect(page.locator(".notebook-cover")).not.toContainText(second);
    await page.evaluate(()=>window.dispatchEvent(new CustomEvent("sigma-cover-done")));
    await expect(page.locator(".notebook-cover")).toHaveCount(0);
    return result;
  }
  const before = await firstPage("数列","後のページ");
  expect(before).toBeTruthy();
  expect(await firstPage("数列","後ろだけ変更")).toBe(before);
  expect(await firstPage("微分","後ろだけ変更")).not.toBe(before);
});

test("狭い幅でも最近の3件とフォルダを行き来して、同じ表紙をリストとブックマークで見られる", async ({page}) => {
  await page.setViewportSize({width:390,height:834});
  const cover = "data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="140" height="80"><rect width="140" height="80" fill="gray"/></svg>');
  await library(page,[note("数学",{folder:true}), ...[1,2,3,4].map(i=>note("演習"+i,{opened:i,cover,starred:i===3}))]);
  const mini = page.locator(".tablet-mini");
  await expect(mini.locator("strong")).toHaveText(["演習4","演習3","演習2"]);
  await expect(page.locator(".tablet-notes img").first()).toHaveAttribute("src",cover);
  expect((await button(page,"数学").boundingBox())!.width).toBeGreaterThanOrEqual(44);
  await button(page,"サイドバーを開く").click();
  await button(page,"ブックマーク").click();
  await button(page,"リスト表示").click();
  await expect(page.locator(".tablet-notes strong")).toHaveText(["演習3"]);
  await expect(page.locator(".tablet-notes img")).toHaveAttribute("src",cover);
  await button(page,"サイドバーを開く").click();
  await button(page,"最近").click();
  await expect(page.locator(".tablet-notes strong")).toHaveText(["演習4","演習3","演習2","演習1"]);
});

test("画面に入る端末の表紙だけを一つずつ作る",async({page})=>{
  const requested:string[] = [];
  let active=0, peak=0;
  await page.exposeFunction("preview",async({method,id}:{method:string;id:string})=>{
    if(method==="account")return {configured:false,user:null};
    if(method==="libraryIndex")return [];
    if(method!=="libraryCover")return null;
    requested.push(id);
    peak=Math.max(peak,++active);
    await new Promise(done=>setTimeout(done,100));
    active--;
    return "data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="140" height="80"/>');
  });
  await library(page,[note("クラウド",{cloudOnly:true,modified:Date.now()}),...Array.from({length:60},(_,i)=>note("演習"+i))]);
  await expect.poll(()=>requested.length).toBeGreaterThanOrEqual(2);
  expect(requested).not.toContain("クラウド");
  expect(requested).not.toContain("演習59");
  await page.locator(".tablet-notes article").last().scrollIntoViewIfNeeded();
  await expect.poll(()=>requested).toContain("演習59");
  expect(peak).toBe(1);
  expect(requested.length).toBeLessThan(30);
});

test("ほかのアプリから戻ると一覧を読み直し、メニューや名前の入力の途中では終わるまで待つ",async({page})=>{
  const asked = async () => (await sent(page,"workspace")).filter(message=>message.operation==="refresh").length;
  const seen = (hidden:boolean) => page.evaluate(hidden=>{
    Object.defineProperty(document,"hidden",{configurable:true,get:()=>hidden});
    document.dispatchEvent(new Event("visibilitychange"));
  },hidden);
  const away = async () => { await seen(true); await seen(false); };
  await library(page,[note("力学")]);
  await seen(true);
  expect(await asked()).toBe(0);
  await seen(false);
  await expect.poll(asked).toBe(1);
  // What came back from the bin is in the list.
  await list(page,[note("力学"),note("戻したノート")]);
  await expect(page.locator(".tablet-notes strong")).toHaveText(["戻したノート","力学"]);

  await button(page,"力学 の操作").click();
  await away();
  await page.waitForTimeout(200);
  expect(await asked()).toBe(1);
  await page.getByRole("menuitem",{name:"名前を変更"}).click();
  const name = page.getByRole("textbox",{name:"名前"}).or(page.getByRole("dialog").getByRole("textbox")).first();
  await name.fill("力学の復習");
  await away();
  await page.waitForTimeout(200);
  expect(await asked()).toBe(1);
  await expect(name).toHaveValue("力学の復習");
  await page.keyboard.press("Escape");
  await expect.poll(asked).toBe(2);
  // The window of the other app lay over the page, which was seen all along: only the app knows that it is in front again.
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent("sigma-front",{detail:true})));
  await expect.poll(asked).toBe(3);
});
