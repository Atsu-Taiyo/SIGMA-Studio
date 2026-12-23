import { expect, test, type Page } from "@playwright/test";
import "../../../desktop/tests/electron/node-mathlive";
import { createGraphShapeFromPlotBounds } from "../../../desktop/src/components/editor/overlay-canvas/shapes/graph";
import { parseSigmaDocument } from "../../../desktop/src/lib/sigma-doc-schema";
import { openInApp } from "./fixtures";
import { action, around, hold, item, kept, library, make, material, note, pull, start, tap, touch } from "./material";
import { bodyOf, button, glyph, line, LONG, pencil, pick, shape, shapesOf, stylus, text } from "./notebook";

/**
 * The shelf of materials and the apparatus for experiments on it, in the dialogs of the editor of the material: things go on
 * the shelf and come back onto the paper with fingers and the pencil, and without a keyboard which nobody asked for.
 */
const dialog = (page: Page, name: string) => page.getByRole("dialog", { name });
const shelf = (page: Page) => dialog(page, "素材");
const edit = (page: Page) => dialog(page, "素材を編集");
const cards = (page: Page) => shelf(page).locator(".material-library-item-title strong").allTextContents();
const card = (page: Page, name: string) => shelf(page).getByRole("button", { name: `${name} を挿入`, exact: true });
const typing = (page: Page) => page.evaluate(() => document.activeElement!.matches("input, textarea, [contenteditable=true]"));
async function open(page: Page, name = "素材") {
  await button(page, "挿入").tap();
  await page.locator(".notebook-pop[data-menu=insert]").getByRole("button", { name, exact: true }).tap();
  await expect(shelf(page)).toBeVisible();
}
/** Gives it a name and puts it on the shelf. */
async function name(page: Page, value: string) {
  const adding = dialog(page, "素材に追加");
  await expect(adding).toBeVisible();
  expect(await typing(page)).toBe(false);
  await adding.getByRole("textbox", { name: "素材名" }).fill(value);
  await adding.getByRole("button", { name: "素材に追加", exact: true }).tap();
  await expect(adding).toHaveCount(0);
}
async function act(page: Page, on: string, what: string) {
  await shelf(page).getByRole("button", { name: `${on} の操作`, exact: true }).tap();
  await item(page, what).tap();
}
/** Everything in the dialog which a finger presses is high enough for it. */
const small = (page: Page) => page.getByRole("dialog").last().locator(".material-add-actions button, .material-action-menu [role=menuitem]")
  .evaluateAll(all => all.filter(el => el.checkVisibility() && el.getBoundingClientRect().height < 44).map(el => el.textContent));
const box = () => make("rectangle", "box", 120, 420, 100, 80);

test("「挿入」の「実験装置」から選ぶと、見えている紙の中央に入って選ばれる。戻すのは1回", async ({ page }, info) => {
  const lib = await library(page, info, [box()], undefined, [text("p_a", LONG)]);
  await open(page, "実験装置");
  expect(await typing(page)).toBe(false);
  // Only the apparatus is there, in its four groups.
  await expect(shelf(page).getByRole("group", { name: "実験装置" }).getByRole("button")).toHaveText(["実験装置", "器具", "ひな形", "粒子と結晶"]);
  await shelf(page).getByRole("group", { name: "実験装置" }).getByRole("button", { name: "器具" }).tap();
  expect(await cards(page)).toContain("ビーカー");
  await card(page, "ビーカー").tap();
  await expect(shelf(page)).toHaveCount(0);
  await expect(page.locator(".notebook-selection")).toBeVisible();
  const added = (await kept(page)).filter(s => s.id !== "box");
  expect(added.length).toBeGreaterThan(0);
  const chosen = (await page.locator(".notebook-selection").first().boundingBox())!;
  expect(Math.abs(chosen.x + chosen.width / 2 - 417)).toBeLessThan(6);
  await page.getByRole("button", { name: "足した図形を戻す" }).tap();
  expect(await kept(page)).toHaveLength(1);
  await page.locator("button[data-hint=redo]").tap();
  expect(await kept(page)).toHaveLength(1 + added.length);
  await lib.roundTrip();
});

test("選んだグラフと手書きを素材に追加し、別の所へ入れられる。手書きはグラフに付いたまま", async ({ page }, info) => {
  const lib = await library(page, info, [createGraphShapeFromPlotBounds("graph", { x: 120, y: 420, w: 200, h: 160 }, "quadratic")], undefined, [text("p_a", LONG)]);
  await button(page, "書く").tap();
  const at = await shape(page, "graph");
  await stylus(page, line(at.x + 60, at.y + 40, at.x + 120, at.y + 70));
  await button(page, "なげなわ").tap();
  await around(page, [at.x - 14, at.y - 14, at.x + at.width + 14, at.y + at.height + 14]);
  await action(page, "その他の操作").tap();
  await item(page, "素材に追加").tap();
  await name(page, "グラフと線");
  await expect(page.getByText("素材として保存しました")).toBeVisible();

  await touch(page, 60, 900);
  await open(page);
  expect((await cards(page))[0]).toBe("グラフと線");
  await card(page, "グラフと線").tap();
  const shapes = await kept(page), [graph, stroke] = shapes.filter(s => s.id !== "graph").slice(-2), first = shapes.find(s => s.type === "line")!;
  expect(shapes.map(s => s.type)).toEqual(["graph2dShape", "line", "graph2dShape", "line"]);
  // It hangs on the copy, and lies there as it lay on the graph it was written on.
  expect(first.props.ink).toMatchObject({ pin: { type: "figure", shapeId: "graph" } });
  expect(stroke.props.ink).toMatchObject({ pin: { type: "figure", shapeId: graph.id } });
  const on = async (line: string, under: string) => { const a = await shape(page, line), b = await shape(page, under); return [a.x - b.x, a.y - b.y]; };
  const there = await on(first.id, "graph");
  expect(await on(stroke.id, graph.id)).toEqual(there.map(v => expect.closeTo(v, 0)));
  await lib.roundTrip();
});

test("本文の段落も素材に追加でき、見えている所の下に本文として入る", async ({ page }, info) => {
  const lib = await library(page, info, [], undefined, [text("p_a", "単調に増える数列"), text("p_b", LONG)]);
  const { x, y } = await glyph(page, "単調に");
  await hold(page, [x, y], "touch");
  await item(page, "素材に追加").tap();
  await name(page, "数列の導入");
  await open(page);
  await card(page, "数列の導入").tap();
  await expect.poll(async () => bodyOf(await note(page)).map(block => block.children[0]?.text)).toEqual(["単調に増える数列", LONG, "単調に増える数列"]);
  await page.locator("button[data-hint=undo]").tap();
  await expect.poll(async () => bodyOf(await note(page)).length).toBe(2);
  await page.locator("button[data-hint=redo]").tap();
  await lib.roundTrip();
});

test("ホワイトボードには図の素材だけが並び、見えている所に入る", async ({ page }) => {
  const paper = material([box()]);
  await start(page, { ...paper, content: [], pageLayout: { ...paper.pageLayout!, preset: "whiteboard", canvas: { type: "whiteboard" } } } as never);
  await tap(page, "box");
  await action(page, "その他の操作").tap();
  await item(page, "素材に追加").tap();
  await name(page, "枠");
  await touch(page, 60, 900);
  await open(page);
  const all = await cards(page);
  expect(all[0]).toBe("枠");
  // Those which have text in the body are left out: there is nowhere to put it.
  expect(await shelf(page).locator(".material-library-preview.text-only, .material-library-preview.mixed").count()).toBe(0);
  await card(page, "枠").tap();
  await expect.poll(async () => (await kept(page)).length).toBe(2);
  await expect(page.locator(".notebook-selection")).toBeVisible();
  const copy = (await kept(page)).find(s => s.id !== "box")!, seen = await shape(page, copy.id);
  expect(seen.x).toBeGreaterThan(0);
  expect(seen.x + seen.width).toBeLessThan(834);
});

/** The app around the page, which keeps the shelf in files. */
const app = (files: Map<string, string>) => ({ method, name, text }: Record<string, unknown>) => {
  if (method === "shelfNames") return [...files.keys()];
  if (method === "shelfRead") return files.get(name as string) ?? null;
  if (method === "shelfWrite") files.set(name as string, text as string);
  if (method === "shelfRemove") files.delete(name as string);
  return method === "account" ? { configured: false, user: null } : null;
};

test("棚の見本は、紙のどこにあった図でも、文字が図の上に重なって見える", async ({ page }) => {
  const label = { ...make("text", "label", 520, 730, 120, 40) };
  Object.assign(label.props, { blocks: [{ id: "line", type: "paragraph", children: [{ type: "text", text: "■■■", color: "#ff0000" }] }] });
  const far = make("rectangle", "far", 500, 700, 160, 100), now = "2026-12-24T00:00:00.000Z";
  Object.assign(far.props, { fill: "solid", color: "#0000ff" });
  await openInApp(page, material([]), [], app(new Map([["m.json", JSON.stringify({ version: 1, id: "m", name: "名札", source: "user", createdAt: now, updatedAt: now,
    content: { blocks: [], overlaySnapshot: { version: 1, shapes: [far, label], assets: {} } } })]])));
  await open(page);
  const picture = card(page, "名札"), at = (await picture.boundingBox())!;
  const seen = await page.screenshot({ clip: at, scale: "css" });
  // Where the letters and the lines of the figure are painted. What the page says of its boxes is right even where WebKit paints them elsewhere.
  const [letters, figure] = await page.evaluate(async source => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas"), draw = canvas.getContext("2d")!;
    canvas.width = image.width; canvas.height = image.height;
    draw.drawImage(image, 0, 0);
    const { data } = draw.getImageData(0, 0, canvas.width, canvas.height);
    const area = (is: (r: number, g: number, b: number) => boolean) => {
      const box = { left: Infinity, top: Infinity, right: -1, bottom: -1 };
      for (let i = 0; i < data.length; i += 4) {
        if (!is(data[i], data[i + 1], data[i + 2])) continue;
        const x = i / 4 % canvas.width, y = Math.floor(i / 4 / canvas.width);
        Object.assign(box, { left: Math.min(box.left, x), top: Math.min(box.top, y), right: Math.max(box.right, x), bottom: Math.max(box.bottom, y) });
      }
      return box;
    };
    return [area((r, g, b) => r > 180 && g < 90 && b < 90), area((r, g, b) => b > 150 && r < 120 && g < 120)];
  }, `data:image/png;base64,${seen.toString("base64")}`);
  expect(letters.right).toBeGreaterThan(letters.left);
  expect(letters.left).toBeGreaterThan(figure.left);
  expect(letters.right).toBeLessThan(figure.right);
  expect(letters.top).toBeGreaterThan(figure.top);
  expect(letters.bottom).toBeLessThan(figure.bottom);
  // The whole figure is in the picture.
  expect(figure.left).toBeGreaterThan(0);
  expect(figure.right).toBeLessThan(at.width - 1);
});

test("素材はアプリのファイルに残り、開き直しても並ぶ。壊れたファイルは他の素材を隠さない", async ({ page }) => {
  const files = new Map([["damaged.json", "{"]]);
  await openInApp(page, material([box()]), [], app(files));
  await button(page, "なげなわ").tap();
  await tap(page, "box");
  await action(page, "その他の操作").tap();
  await item(page, "素材に追加").tap();
  await name(page, "枠");
  expect(files.size).toBe(2);
  await page.reload();
  await expect(page.locator(".tablet-editor .page-canvas")).toBeVisible();
  await open(page);
  await expect.poll(async () => (await cards(page))[0]).toBe("枠");
  await act(page, "枠", "削除");
  const asking = page.getByRole("dialog").last();
  await expect(asking).toContainText("元に戻せません");
  await asking.getByRole("button", { name: "キャンセル" }).tap();
  expect(files.size).toBe(2);
  await act(page, "枠", "削除");
  await page.getByRole("dialog").last().getByRole("button", { name: "削除する" }).tap();
  await expect.poll(() => [...files.keys()]).toEqual(["damaged.json"]);
  await expect.poll(() => cards(page)).not.toContain("枠");
});

test("素材の図を指で動かして × で閉じると、そのまま残る", async ({ page }, info) => {
  const lib = await library(page, info, [box(), make("diamond", "gem", 260, 420, 60, 60)], undefined, [text("p_a", LONG)]);
  const [l, t] = [await shape(page, "box"), await shape(page, "gem")];
  await around(page, [l.x - 14, l.y - 14, t.x + t.width + 14, l.y + l.height + 14]);
  await action(page, "その他の操作").tap();
  await item(page, "素材に追加").tap();
  await name(page, "二つ");
  await touch(page, 60, 900);
  await open(page);
  await act(page, "二つ", "編集");
  await expect(edit(page)).toBeVisible();
  expect(await typing(page)).toBe(false);
  await expect(edit(page).getByRole("button", { name: "保存", exact: true })).toHaveCount(0);
  expect(await small(page)).toEqual([]);

  const figures = edit(page).locator("[data-overlay-shape-id]");
  await expect.poll(() => figures.count()).toBeGreaterThan(1);
  const from = (await figures.first().boundingBox())!;
  const at: [number, number] = [from.x + from.width / 2, from.y + from.height / 2];
  await page.touchscreen.tap(...at);
  await pull(page, at, [at[0] + 60, at[1] + 96]);
  await expect.poll(async () => (await figures.first().boundingBox())!.y - from.y).toBeGreaterThan(60);
  await edit(page).getByRole("button", { name: "閉じる" }).tap();
  await expect(edit(page)).toHaveCount(0);

  await card(page, "二つ").tap();
  const shapes = await kept(page), [first, second] = shapes.slice(-2);
  expect(shapes).toHaveLength(4);
  expect(second.y - first.y).toBeLessThan(-60);
  await lib.roundTrip();
});

test("本文の「/」で手書きの素材を入れても、保存した教材を開ける", async ({ page }, info) => {
  const lib = await library(page, info, [], undefined, [text("p_a", LONG), text("p_b", "ここへ")]);
  await pick(page, "書く");
  await pencil(page, line(200, 560, 330, 600));
  await button(page, "なげなわ").tap();
  await around(page, [180, 530, 350, 630]);
  await action(page, "その他の操作").tap();
  await item(page, "素材に追加").tap();
  await name(page, "手書きの線");
  await button(page, "テキスト・数式").tap();
  const { x, y, width, height } = await glyph(page, "ここへ", 2);
  await touch(page, x + width - 1, y + height / 2);
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/手書き");
  await page.getByRole("option", { name: /手書きの線/ }).or(page.getByRole("menuitem", { name: /手書きの線/ })).or(page.locator("button", { hasText: "手書きの線" })).first().tap();
  await expect.poll(async () => (await kept(page)).length).toBe(2);
  const read = parseSigmaDocument(JSON.parse(JSON.stringify(await note(page))));
  expect(shapesOf(read)).toHaveLength(2);
  await lib.roundTrip();
});
