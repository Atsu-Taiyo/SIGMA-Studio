import { expect, test, type Page } from "@playwright/test";
import { findApparatus } from "../../../desktop/src/features/apparatus/catalog";
import { methanol } from "../../../desktop/tests/helpers/chemistry";
import { action, hold, item, kept, library, make, material, one, pull, start, tap, touch } from "./material";
import { button, LONG, shape, text } from "./notebook";

/** The structural formulas: the templates and the drawing of the editor of the material, with fingers. */
type Structure = { id: string; type: string; x: number; y: number; props: { w: number; h: number; spec: { width: number; height: number; nodes: { key: string; label: string; x: number; y: number }[]; bonds: { order: number }[] } } };
const structures = async (page: Page) => (await kept(page) as unknown as Structure[]).filter(s => s.type === "chemicalStructureShape");
const labels = async (page: Page) => (await structures(page)).map(s => s.props.spec.nodes.map(n => n.label).join(" "));
const dialog = (page: Page) => page.getByRole("dialog");
const press = (page: Page, name: string | RegExp) => dialog(page).getByRole("button", { name, exact: true }).tap();
async function insert(page: Page) {
  await button(page, "挿入").tap();
  await page.getByRole("button", { name: "構造式", exact: true }).tap();
  await expect(dialog(page)).toBeVisible();
}
const middle = async (page: Page, name: string): Promise<[number, number]> => {
  const box = (await dialog(page).getByRole("button", { name, exact: true }).boundingBox())!;
  return [box.x + box.width / 2, box.y + box.height / 2];
};
const typing = (page: Page) => page.evaluate(() => document.activeElement instanceof HTMLInputElement);

test("「挿入」の「構造式」でひな形を選ぶと、見えている紙の中央に入り、選ばれている。キーボードは出ない", async ({ page }, info) => {
  const lib = await library(page, info, [make("rectangle", "box", 120, 420, 100, 80)], undefined, [text("p_a", LONG)]);
  await insert(page);
  expect(await typing(page)).toBe(false);
  await press(page, "メタン");
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator(".notebook-selection")).toBeVisible();
  const [methane] = await structures(page), { w, h, spec } = methane.props;
  expect([w, h]).toEqual([spec.width, spec.height]);
  const box = await shape(page, methane.id);
  expect(Math.abs(box.x + box.width / 2 - 417)).toBeLessThan(3);
  // One step of undo, which says what it is.
  await page.getByRole("button", { name: "足した図形を戻す" }).tap();
  expect(await labels(page)).toEqual([]);
  await page.locator("button[data-hint=redo]").tap();
  expect(await labels(page)).toHaveLength(1);
  await lib.roundTrip();
});

test("新しく描いた構造式は、1手ごとに残る。閉じるまでが取り消し1回分で、何も描かなければ何も残らない。PC のコードで開いても同じに見える", async ({ page }, info) => {
  const lib = await library(page, info, [make("rectangle", "box", 120, 420, 100, 80)], undefined, [text("p_a", LONG)]);
  await insert(page);
  await press(page, "新しく描く");
  await press(page, "閉じる");
  expect(await labels(page)).toEqual([]);

  await insert(page);
  await press(page, "新しく描く");
  await press(page, "右から時計回りに0°へ追加");
  await press(page, "OH");
  expect(await labels(page)).toEqual(["C OH"]);
  // A press on a part takes it, and never brings the keyboard. A mark tells where the next bond goes.
  await press(page, "原子 1 C");
  expect(await typing(page)).toBe(false);
  await touch(page, ...await middle(page, "右から時計回りに180°へ追加"));
  expect(await labels(page)).toEqual(["C OH C"]);
  // A bond is drawn by pulling as well, in the kind which is chosen.
  await press(page, "二重結合");
  const [x, y] = await middle(page, "原子 1 C");
  await pull(page, [x, y], [x, y - 90]);
  await expect.poll(() => labels(page)).toEqual(["C OH C C"]);
  const [drawn] = await structures(page);
  expect(drawn.props.spec.bonds.map(b => b.order)).toEqual([1, 1, 2]);
  expect([drawn.props.w, drawn.props.h]).toEqual([drawn.props.spec.width, drawn.props.spec.height]);
  // Its own arrows go back and forward one bond at a time.
  await press(page, "元に戻す");
  expect(await labels(page)).toEqual(["C OH C"]);
  await press(page, "やり直す");
  await press(page, "閉じる");
  await expect(page.locator(".notebook-selection")).toBeVisible();
  const box = await shape(page, drawn.id);
  expect(Math.abs(box.x + box.width / 2 - 417)).toBeLessThan(3);
  await page.getByRole("button", { name: "足した図形を戻す" }).tap();
  expect(await labels(page)).toEqual([]);
  await page.locator("button[data-hint=redo]").tap();
  expect(await labels(page)).toEqual(["C OH C C"]);
  await lib.roundTrip();
});

test("紙の構造式をもう一度押すと直せる。長押しで PC の右クリックと同じ操作が出て、拡大した図は指で動く", async ({ page }, info) => {
  const lib = await library(page, info, [{ ...methanol, id: "drug", x: 200, y: 480 }, { ...methanol, id: "locked", x: 500, y: 480, locked: true }], undefined, [text("p_a", LONG)]);
  await tap(page, "drug");
  await expect(action(page, "編集")).toHaveCount(0);
  const { x, y, width, height } = await shape(page, "drug");
  await touch(page, x + width / 2, y + height / 2);
  await expect(dialog(page)).toBeVisible();
  // The menu of the second button, with what is only there. The end of the press takes nothing else.
  await hold(page, await middle(page, "原子 2 OH"), "touch");
  await expect(item(page, "OHを上下に反転")).toBeVisible();
  await item(page, "表記の左右を入れ替える").tap();
  await expect.poll(() => labels(page)).toEqual(["H3C HO", "H3C OH"]);
  await hold(page, await middle(page, "結合 1（1 本）"), "pen");
  await item(page, "三重結合").tap();
  await expect.poll(async () => (await structures(page))[0].props.spec.bonds[0].order).toBe(3);
  // It stays in its box, as on the PC.
  expect(await one(page, "drug")).toMatchObject({ x: 200, y: 480, props: { w: methanol.props.w, h: methanol.props.h } });

  // Beside the parts a finger moves what is zoomed in.
  for (let i = 0; i < 4; i++) await press(page, "拡大");
  const view = dialog(page).locator("[data-touch]"), [left, top] = await view.evaluate(el => [el.scrollLeft, el.scrollTop]);
  const area = (await view.boundingBox())!;
  await pull(page, [area.x + 60, area.y + 200], [area.x + 20, area.y + 120]);
  await expect.poll(() => view.evaluate(el => [Math.round(el.scrollLeft), Math.round(el.scrollTop)])).toEqual([left + 40, top + 80]);
  await press(page, "閉じる");
  await expect(page.locator(".notebook-selection")).toBeVisible();

  // All of it was one step.
  await page.getByRole("button", { name: "図形の変更を戻す" }).tap();
  expect(await labels(page)).toEqual(["H3C OH", "H3C OH"]);
  await page.locator("button[data-hint=redo]").tap();
  expect(await labels(page)).toEqual(["H3C HO", "H3C OH"]);
  await lib.roundTrip();
});

test("ホワイトボードにも、見えている所の中央に入る", async ({ page }) => {
  const note = material([]);
  await start(page, { ...note, content: [], pageLayout: { ...note.pageLayout!, preset: "whiteboard", canvas: { type: "whiteboard" } } as never });
  await expect(page.locator(".editor-canvas .whiteboard-canvas")).toBeVisible();
  await insert(page);
  await press(page, "メタン");
  const [methane] = await structures(page), box = await shape(page, methane.id);
  expect(Math.abs(box.x + box.width / 2 - 417)).toBeLessThan(3);
  await expect(page.locator(".notebook-selection")).toBeVisible();
});

test("化学反応式の記号を押しても入力を続けられ、紙に戻ると式が残る", async ({ page }, info) => {
  const lib = await library(page, info, [], undefined, [text("p_a", LONG)]);
  await button(page, "挿入").tap();
  await button(page, "化学反応式").tap();
  const field = page.locator("textarea.inline-math-tex-field");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("\\ce{2H2 + O2 -> 2H2O}");
  await field.fill("\\ce{Fe}");
  await page.getByRole("group", { name: "化学反応式" }).getByRole("button", { name: "²⁺" }).tap();
  await expect(field).toHaveValue("\\ce{Fe^2+}");
  await expect(field).toBeFocused();
  await page.touchscreen.tap(90, 250);
  await expect(field).toHaveCount(0);
  const [box] = await lib.roundTrip();
  expect(box.props.blocks).toMatchObject([{ children: [{ type: "mathInline", tex: "\\ce{Fe^2+}" }] }]);
});

test("実験図を分解せず、ラベルをタップして化学式を直せる", async ({ page }, info) => {
  const kit = findApparatus("electrolysis")!.content.overlaySnapshot.shapes.map(s => ({ ...s, x: s.x + 200, y: s.y + 225 }));
  const label = kit.find(s => s.type === "text" && s.parentId && JSON.stringify(s.props.blocks).includes("H2SO4"))!;
  const lib = await library(page, info, kit, undefined, [text("p_a", LONG)]);
  await tap(page, label.id);
  const b = await shape(page, label.id);
  await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
  const field = page.locator("textarea.inline-math-tex-field");
  await expect(field).toBeFocused();
  await field.fill("\\ce{NaCl (aq)}");
  await page.touchscreen.tap(90, 250);
  await expect(field).toHaveCount(0);
  const saved = (await lib.roundTrip()).find(s => s.id === label.id);
  expect(saved).toMatchObject({ parentId: label.parentId, props: {
    blocks: [{ children: [{ type: "mathInline", tex: "\\ce{NaCl (aq)}" }] }],
  } });
});

test("書式・数式ツールの数式ボタンから、マウスなしで化学反応式を本文に入れられる", async ({ page }) => {
  await start(page, material([], undefined, [text("p_a", LONG)]));
  await button(page, "テキスト・数式").tap();
  await button(page, "書式・数式ツール").tap();
  await button(page, "数式").tap();
  const section = page.locator(".inline-math-template-group").filter({ hasText: "化学反応式" });
  await section.getByRole("button").first().tap();
  await expect(page.locator("textarea.inline-math-tex-field")).toHaveValue("\\ce{2H2 + O2 -> 2H2O}");
});
