import { expect, test, type Page, type TestInfo } from "@playwright/test";
import "../../../desktop/tests/electron/node-mathlive";
import { LocalSigmaDocStore } from "../../../desktop/electron/local-sigma-doc-store";
import { buildInsertShape } from "../../../desktop/src/components/editor/overlay-canvas/shapes/create-shape";
import type { SigmaDocument } from "../../../desktop/src/features/document";
import { createBlankDocument } from "../../../desktop/src/lib/blank-document";
import { openAgain, openInApp, savedInApp } from "./fixtures";
import { button, line, pencil, shape, shapesOf, stylus } from "./notebook";

/**
 * The look and the place of figures, with the settings of the editor of the material: a few in the bar, all of them in
 * the panel, and every operation in the menu which a long press opens. What is changed here is saved, opened with the
 * code of the desktop app, and looks the same there.
 */
type Kept = { id: string; type: string; x: number; y: number; rotation?: number; flipX?: boolean; opacity?: number; locked?: boolean; parentId?: string; stackLayer?: string; props: Record<string, unknown> };
const make = (command: string, id: string, x: number, y: number, w: number, h: number) =>
  buildInsertShape({ kind: "insert", command } as Parameters<typeof buildInsertShape>[0], { x, y }, { x: x + w, y: y + h }, id)!;
const material = (shapes: object[], assets: object = {}) => {
  const document = createBlankDocument();
  document.pageLayout!.overlay = { overlaySnapshot: { version: 1, shapes, assets } as never };
  return document;
};
const opened = new WeakMap<Page, object>();
async function start(page: Page, document: SigmaDocument) {
  opened.set(page, document);
  await openInApp(page, document);
  await button(page, "なげなわ").tap();
}
/** Made in the library of the desktop app, and opened in the app. */
async function library(page: Page, info: TestInfo, shapes: object[], assets?: object) {
  const dir = info.outputPath("library"), store = new LocalSigmaDocStore(dir);
  const { file } = await store.createFileFromDocument({ document: material(shapes, assets) });
  await start(page, (await store.loadDocument(file.fileId))!);
  return {
    /** Saved by the app, read again with the code of the desktop app, and shown: nothing looks different. */
    async roundTrip(): Promise<Kept[]> {
      await page.waitForTimeout(300);
      const seen = await looks(page);
      await kept(page);
      const note = await savedInApp(page) as SigmaDocument;
      expect(await store.saveDocument(file.fileId, note, { expectedRevision: file.revision })).toMatchObject({ ok: true });
      const back = (await new LocalSigmaDocStore(dir).loadDocument(file.fileId))!;
      const own = shapesOf(back) as Kept[];
      expect(own).toEqual(shapesOf(note));
      await openAgain(page, back, "desktop");
      expect(await looks(page)).toEqual(seen);
      return own;
    },
  };
}
/** What the page draws for each figure, without what is only there while it is chosen. Ids are new each time it is drawn. */
const looks = (page: Page) => page.evaluate(() => {
  const own = (value: string) => value.replace(/(url\(["']?)?#[^"')\s]+/g, "$1#").split(/; ?/).filter(Boolean).sort().join(";");
  const tree = (el: Element): unknown[] => [el.tagName,
    Array.from(el.attributes).filter(a => a.name !== "id" && !a.name.startsWith("data-") && !a.name.startsWith("aria-")).map(a => `${a.name}=${a.name === "class" ? a.value : own(a.value)}`).sort(),
    el.children.length ? Array.from(el.children, tree) : el.textContent];
  return Object.fromEntries(Array.from(document.querySelectorAll(".tablet-editor:not([hidden]) .page-canvas [data-overlay-shape-id]:not(.notebook-reshaped *, .notebook-preview *)"),
    el => [el.getAttribute("data-overlay-shape-id"), tree(el)]));
});
const kept = async (page: Page): Promise<Kept[]> => {
  await page.evaluate(async () => {
    window.dispatchEvent(new CustomEvent("sigma-flush", { detail: true }));
    for (let i = 0; i < 2; i++) await new Promise(r => requestAnimationFrame(r));
  });
  return shapesOf(await savedInApp(page) ?? opened.get(page));
};
const one = async (page: Page, id: string) => (await kept(page)).find(s => s.id === id)!;
const actions = (page: Page) => page.locator(".notebook-actions");
const action = (page: Page, name: string) => actions(page).getByRole("button", { name, exact: true });
const panel = (page: Page) => page.getByRole("dialog", { name: "書式" });
/** The panel finds its place once more when the part which is open has another height. */
const tab = async (page: Page, name: string) => { await panel(page).getByRole("group", { name: "書式" }).getByRole("button", { name, exact: true }).tap(); await page.waitForTimeout(200); };
const row = (page: Page, name: string) => panel(page).getByRole("group", { name, exact: true });
const item = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });
/** A finger right after the pencil is the hand which writes. */
const touch = async (page: Page, x: number, y: number) => { await page.waitForTimeout(600); await page.touchscreen.tap(x, y); };
/** A tap on the left edge of a figure. */
const tap = async (page: Page, id: string) => { await touch(page, ...await edge(page, id)); await expect(page.locator(".notebook-selection")).toBeVisible(); };
const around = async (page: Page, [l, t, r, b]: [number, number, number, number]) => stylus(page, [[l, t], [r, t], [r, b], [l, b], [l, t + 2]]);
/** A press which rests, by a finger or the pencil. */
async function hold(page: Page, [x, y]: [number, number], pointerType: "touch" | "pen", wait = 620) {
  if (pointerType === "pen") { await stylus(page, [[x, y]], { hold: wait }); return; }
  await page.waitForTimeout(600);
  await page.evaluate(async ([x, y, wait]) => {
    const target = document.elementFromPoint(x, y)!;
    const send = (name: string) => target.dispatchEvent(new PointerEvent(name, { pointerId: 41, pointerType: "touch", clientX: x, clientY: y,
      bubbles: true, cancelable: true, composed: true, isPrimary: true, button: 0, buttons: 1 }));
    send("pointerdown");
    await new Promise(r => setTimeout(r, wait));
    send("pointerup");
    target.dispatchEvent(new MouseEvent("click", { clientX: x, clientY: y, bubbles: true, cancelable: true, composed: true }));
  }, [x, y, wait] as const);
}
const edge = async (page: Page, id: string): Promise<[number, number]> => { const b = await shape(page, id); return [b.x + 2, b.y + b.height / 2]; };
const apart = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
  a.x >= b.x + b.width || a.x + a.width <= b.x || a.y >= b.y + b.height || a.y + a.height <= b.y;

test("塗り・線・太さはバーから、残りの書式はパネルから変えられ、PC のコードで開いても同じに見える", async ({ page }, info) => {
  const lib = await library(page, info, [make("rectangle", "box", 90, 420, 180, 120), make("arrow", "arrow", 90, 700, 150, 90), make("rectangle", "plain", 90, 250, 120, 90)]);
  await tap(page, "box");
  await expect(actions(page).getByRole("button")).toHaveText(["SIGMA AI に質問", "塗り", "線", "書式", "複製", "削除", "その他"]);
  // The bar has more rows for the lines than for the inside, and covers the figure with neither.
  const free = async () => expect(apart((await actions(page).boundingBox())!, await shape(page, "box"))).toBe(true);
  await action(page, "塗り").tap();
  await free();
  await action(page, "色 9").tap();
  await action(page, "線").tap();
  await free();
  await action(page, "色 6").tap();
  await action(page, "太さ 9").tap();
  expect((await one(page, "box")).props).toMatchObject({ fill: "solid", fillColor: "#a5cf3a", color: "#3b6ef7", size: "xl" });

  await action(page, "書式").tap();
  await tab(page, "線");
  await row(page, "線種").getByRole("button").nth(1).tap();
  await row(page, "手描き風").getByRole("button").nth(1).tap();
  await row(page, "角").getByRole("button").nth(1).tap();
  await tab(page, "塗り");
  const opacity = panel(page).getByRole("slider");
  const track = (await opacity.boundingBox())!;
  await page.mouse.move(track.x + track.width - 8, track.y + track.height / 2);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width / 2, track.y + track.height / 2, { steps: 8 });
  // The paper shows it while the slider is held, and the note does not have it yet.
  await expect(page.locator(".notebook-reshaped > *")).toHaveCount(1);
  expect((await one(page, "box")).props.fillOpacity ?? 1).toBe(1);
  await page.mouse.up();
  await expect(page.locator(".notebook-reshaped")).toHaveCount(0);
  const { props } = await one(page, "box");
  expect(props).toMatchObject({ dash: "dashed", fillColor: "#a5cf3a" });
  expect(props.fillOpacity).toBeGreaterThan(.35); expect(props.fillOpacity).toBeLessThan(.65);
  expect(props.sketch ?? props.roughness ?? props.cornerRadius).toBeTruthy();

  // The panel stays, and shows what the next figure has.
  const arrow = await shape(page, "arrow");
  await touch(page, arrow.x + arrow.width / 2, arrow.y + arrow.height / 2);
  await expect(panel(page).getByRole("group", { name: "書式" }).getByRole("button")).toHaveText(["線", "配置"]);
  await row(page, "線の左端").getByRole("button", { name: "丸", exact: true }).tap();
  // The four used most, and the menu with all of them.
  await row(page, "線の右端").getByRole("button", { name: /現在/ }).tap();
  await expect(page.getByRole("menuitemradio")).toHaveCount(19);
  await page.getByRole("menuitemradio", { name: "ひし形", exact: true }).tap();
  await tab(page, "配置");
  expect((await one(page, "arrow")).props).toMatchObject({ arrowheadStart: "dot", arrowheadEnd: "diamond" });
  await panel(page).getByRole("button", { name: "閉じる" }).tap();
  await expect(actions(page)).toBeVisible();

  // One step back for each of them.
  await button(page, "取り消す").tap();
  expect((await one(page, "arrow")).props).toMatchObject({ arrowheadStart: "dot", arrowheadEnd: "arrow" });
  await button(page, "やり直す").tap();
  const own = await lib.roundTrip();
  expect(own.find(s => s.id === "box")!.props).toEqual(props);
  expect(own.find(s => s.id === "plain")!.props).toMatchObject({ fill: "none" });
});

test("最近使った色が、どの図形にも、開き直した後にも出る", async ({ page }) => {
  await start(page, material([make("rectangle", "a", 90, 420, 160, 120), make("rectangle", "b", 420, 420, 160, 120)]));
  await tap(page, "a");
  await action(page, "書式").tap();
  await panel(page).getByRole("listbox", { name: "標準カラー" }).getByRole("option").nth(12).tap();
  const { fillColor } = (await one(page, "a")).props;
  expect(fillColor).toBe("#ffc400");
  await panel(page).getByRole("button", { name: "閉じる" }).tap();
  await tap(page, "b");
  await action(page, "塗り").tap();
  await action(page, "最近使った色 1").tap();
  expect((await one(page, "b")).props).toMatchObject({ fill: "solid", fillColor });
  await action(page, "塗りなし").tap();
  expect((await one(page, "b")).props.fill).toBe("none");
  await page.reload();
  await expect(page.locator(".notebook-tools")).toBeVisible();
  await page.waitForTimeout(700);
  await button(page, "なげなわ").tap();
  await tap(page, "a");
  await action(page, "線").tap();
  await expect(action(page, "最近使った色 1")).toBeVisible();
});

test("自由に選ぶ色は、混ぜている間も紙の上で見え、決めると入る", async ({ page }) => {
  await start(page, material([make("rectangle", "a", 90, 420, 160, 120)]));
  await tap(page, "a");
  await action(page, "塗り").tap();
  await action(page, "ほかの色").tap();
  await panel(page).getByRole("button", { name: /色.*作/ }).tap();
  const hex = panel(page).getByRole("textbox").first();
  await hex.fill("#12ab56");
  await hex.press("Tab");
  await expect(page.locator(".notebook-reshaped > *")).toHaveCount(1);
  expect((await kept(page))[0].props.fill).toBe("none");
  const inside = (await panel(page).boundingBox())!, dialog = (await panel(page).locator(".color-picker-dialog").boundingBox())!;
  expect(dialog.x).toBeGreaterThanOrEqual(inside.x); expect(dialog.x + dialog.width).toBeLessThanOrEqual(inside.x + inside.width);
  await panel(page).getByRole("button", { name: "OK" }).tap();
  await expect.poll(async () => (await kept(page))[0].props.fillColor).toBe("#12ab56");
});

test("長押しのメニューにすべての操作が並び、順序・整列・グループ・回転・複製が PC と同じに保存される", async ({ page }, info) => {
  const lib = await library(page, info, [make("rectangle", "a", 90, 420, 120, 90), make("rectangle", "b", 280, 450, 120, 90), make("rectangle", "c", 560, 500, 120, 90)]);
  for (const id of ["a", "b", "c"]) expect(await one(page, id)).toBeTruthy();
  // A finger on a figure which is not chosen: it is chosen, and the menu opens beside it.
  await hold(page, await edge(page, "b"), "touch");
  await expect(page.getByRole("menu")).toBeVisible();
  const bar = await actions(page).locator(".notebook-action-row button").allTextContents(), all = await page.getByRole("menuitem").allTextContents();
  expect(all).toEqual(expect.arrayContaining(bar.filter(name => name !== "その他")));
  expect(all).toEqual(["SIGMA AI に質問", "塗り", "線", "書式", "コピー", "順序", "回転", "ロック", "複製", "削除", "小さくする", "大きくする", "画像にする", "参照先", "この場所をコピー", "選択範囲にコメント"]);
  const menu = (await page.getByRole("menu").boundingBox())!, chosen = await shape(page, "b");
  expect(apart(menu, chosen)).toBe(true);
  for (const { height } of await page.getByRole("menuitem").evaluateAll(items => items.map(i => i.getBoundingClientRect().toJSON()))) expect(height).toBeGreaterThanOrEqual(44);
  await item(page, "回転").tap();
  await item(page, "右に90°回転").or(page.getByRole("menuitem", { name: /右.*回転|時計回り/ })).first().tap();
  expect((await one(page, "b")).rotation).toBeCloseTo(Math.PI / 2, 5);
  // The press did not move or let go of anything.
  await expect(page.locator(".notebook-selection")).toBeVisible();

  // Several at once.
  const [a, c] = [await shape(page, "a"), await shape(page, "c")];
  await button(page, "なげなわ").tap();
  await around(page, [a.x - 20, a.y - 30, c.x + c.width + 20, c.y + c.height + 30]);
  await action(page, "その他の操作").tap();
  await item(page, "上").tap();
  const top = Math.min(...(await kept(page)).map(s => s.rotation ? Infinity : s.y));
  expect((await one(page, "a")).y).toBeCloseTo(top, 1); expect((await one(page, "c")).y).toBeCloseTo(top, 1);
  await action(page, "その他の操作").tap();
  await item(page, "水平方向に分布").tap();
  await action(page, "その他の操作").tap();
  await item(page, "グループ化").tap();
  const group = (await kept(page)).find(s => s.type === "group")!;
  expect((await kept(page)).filter(s => s.parentId === group.id).map(s => s.id).toSorted()).toEqual(["a", "b", "c"]);
  await action(page, "複製").tap();
  expect((await kept(page)).filter(s => s.type === "group")).toHaveLength(2);
  await action(page, "その他の操作").tap();
  await item(page, "順序").tap();
  await item(page, "最背面へ").tap();
  const order = await kept(page);
  expect(order.findIndex(s => s.type === "group" && s.id !== group.id)).toBeLessThan(order.findIndex(s => s.id === group.id));
  await action(page, "その他の操作").tap();
  await item(page, "グループ解除").tap();
  expect((await kept(page)).filter(s => s.type === "group").map(s => s.id)).toEqual([group.id]);
  await lib.roundTrip();
});

test("ペンシルの長押しはなげなわのときだけメニューを開き、図形のときは今までどおり引ける", async ({ page }) => {
  await start(page, material([make("rectangle", "a", 90, 420, 160, 120)]));
  await hold(page, await edge(page, "a"), "pen");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  // On what is chosen, too, and it stays where it is.
  const before = await shape(page, "a");
  await hold(page, [before.x + before.width / 2, before.y + before.height / 2], "pen");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  expect(await shape(page, "a")).toEqual(before);
  // A slow line of the lasso is a line.
  await stylus(page, line(400, 700, 600, 800), { hold: 700 });
  await expect(page.getByRole("menu")).toHaveCount(0);

  await button(page, "図形").tap();
  await button(page, "四角形").tap();
  const [x, y] = await edge(page, "a");
  await stylus(page, [[x, y]], { lift: false, hold: 700 });
  await expect(page.getByRole("menu")).toHaveCount(0);
  await stylus(page, line(x, y, x + 200, y + 200), { down: false });
  expect((await kept(page)).filter(s => s.type === "geo")).toHaveLength(2);
});

test("ロックした図形は動かず、消えず、押すとロック解除だけが出る。PDF のページは選べない", async ({ page }, info) => {
  const paper = { id: "paper", type: "image", x: 0, y: 0, locked: true, stackLayer: "background", anchor: { type: "page" }, props: { assetId: "page", w: 794, h: 1123 } };
  const src = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 794 1123"><path d="M80 80H700"/></svg>');
  const assets = { page: { id: "page", type: "image", props: { w: 794, h: 1123, name: "page-1.svg", isAnimated: false, mimeType: "image/svg+xml", src, fileSize: src.length } } };
  const lib = await library(page, info, [paper, make("rectangle", "a", 90, 420, 160, 120), make("ellipse", "b", 420, 430, 90, 90)], assets);
  await tap(page, "a");
  await action(page, "その他の操作").tap();
  await item(page, "ロック").tap();
  expect((await one(page, "a")).locked).toBe(true);
  await expect(actions(page).getByRole("button")).toHaveText(["SIGMA AI に質問", "ロック解除", "その他"]);
  await expect(page.locator("[data-grip]")).toHaveCount(0);
  const before = await shape(page, "a"), middle: [number, number] = [before.x + before.width / 2, before.y + before.height / 2];
  await stylus(page, line(middle[0], middle[1], middle[0] + 80, middle[1] + 60));
  expect(await shape(page, "a")).toEqual(before);

  // Nothing is chosen on the page of the PDF, neither by a tap nor by a press, and the lasso leaves out what is locked.
  await touch(page, 700, 1000);
  await expect(page.locator(".notebook-selection")).toHaveCount(0);
  await touch(page, 620, 900);
  await hold(page, [620, 900], "touch");
  await expect(page.locator(".notebook-selection")).toHaveCount(0);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await button(page, "消しゴム").tap();
  await stylus(page, line(before.x - 20, middle[1], before.x + before.width + 20, middle[1], 30));
  expect((await kept(page)).map(s => s.id)).toContain("a");

  await button(page, "なげなわ").tap();
  await tap(page, "a");
  await expect(action(page, "ロック解除")).toBeVisible();
  await touch(page, 620, 900);
  await hold(page, await edge(page, "a"), "touch");
  await expect(item(page, "削除")).toHaveAttribute("aria-disabled", "true");
  await expect(item(page, "書式")).toHaveCount(0);
  await item(page, "複製").tap();
  // The copy is free, as in the desktop app.
  expect((await kept(page)).filter(s => s.type === "geo" && !s.locked)).toHaveLength(2);
  await tap(page, "a");
  await action(page, "ロック解除").tap();
  await expect(action(page, "書式")).toBeVisible();
  expect((await one(page, "a")).locked).toBeFalsy();
  await lib.roundTrip();
});

for (const [name, size] of [["縦", { width: 834, height: 1194 }], ["横", { width: 1194, height: 834 }]] as const) {
  test(`${name}向きで、書式のパネルは選んだものに重ならず、指で押せる大きさ`, async ({ page }) => {
    await page.setViewportSize(size);
    await start(page, material([make("rectangle", "left", 80, 180, 160, 120), make("rectangle", "right", 560, 200, 140, 120), make("rectangle", "wide", 80, 620, 620, 110), make("rectangle", "low", 300, 880, 160, 100)]));
    let opened = false;
    for (const id of ["left", "right", "wide", "low"]) {
      await page.locator(`.editor-canvas [data-overlay-shape-id="${id}"]`).scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
      const cover = opened ? await panel(page).boundingBox() : undefined, [x, y] = await edge(page, id);
      // What lies behind the open panel is reached once the panel is closed.
      if (cover && x > cover.x && x < cover.x + cover.width && y > cover.y && y < cover.y + cover.height) { await panel(page).getByRole("button", { name: "閉じる" }).tap(); opened = false; }
      await tap(page, id);
      if (!opened) await action(page, "書式").tap();
      opened = true;
      for (const part of ["塗り", "線", "配置"]) {
        await tab(page, part);
        const chosen = (await page.locator(".notebook-selection").boundingBox())!, box = (await panel(page).boundingBox())!;
        expect(apart(box, chosen), `${id} ${part}`).toBe(true);
        expect(box.y).toBeGreaterThanOrEqual(0); expect(box.y + box.height).toBeLessThanOrEqual(size.height);
        // The fine grid of colors is as large as in the color picker of iPadOS.
        const small = await panel(page).locator("button, [role=slider], input").evaluateAll(all => all.filter(el => !el.closest(".color-palette-grid")).map(el => ({ name: el.getAttribute("aria-label") ?? el.textContent, box: el.getBoundingClientRect() })).filter(({ box }) => box.width < 43.5 || box.height < 43.5).map(({ name, box }) => `${name} ${box.width}x${box.height}`));
        expect(small, `${id} ${part}`).toEqual([]);
      }
    }
  });
}

test("手書きと一緒に選んでも、手書きは切れず、図形だけが書式を受ける", async ({ page }) => {
  await start(page, material([make("rectangle", "a", 90, 420, 160, 120)]));
  await button(page, "書く").tap();
  await pencil(page, line(120, 480, 240, 500));
  await pencil(page, line(120, 520, 240, 540));
  await expect.poll(async () => (await kept(page)).filter(s => s.props.ink).length).toBe(2);
  const ink = (await kept(page)).filter(s => s.props.ink).map(s => s.id);
  await button(page, "なげなわ").tap();
  const box = await shape(page, "a");
  await around(page, [box.x - 20, box.y - 20, box.x + box.width + 40, box.y + box.height + 30]);
  await expect(actions(page).getByRole("button")).toHaveText(["SIGMA AI に質問", "色", "塗り", "書式", "複製", "削除", "その他"]);
  await action(page, "塗り").tap();
  await action(page, "色 10").tap();
  await action(page, "その他の操作").tap();
  await item(page, "順序").tap();
  await item(page, "最前面へ").tap();
  const all = await kept(page);
  expect(all.map(s => s.id)).toEqual([...ink, "a"]);
  expect(all.at(-1)!.props).toMatchObject({ fillColor: "#dde640" });
  expect(all.filter(s => s.props.ink).every(s => s.props.color !== "#dde640")).toBe(true);
});
