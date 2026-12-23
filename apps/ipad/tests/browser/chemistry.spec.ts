import { expect, test, type Page } from "@playwright/test";
import { methanol } from "../../../desktop/tests/helpers/chemistry";
import { action, hold, item, kept, library, make, material, one, start, tap, touch } from "./material";
import { button, givePen, line, LONG, shape, text } from "./notebook";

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
/** A finger which pulls from one place to another. */
async function pull(page: Page, [x, y]: [number, number], [toX, toY]: [number, number]) {
  await givePen(page);
  await page.evaluate(async list => {
    const target = document.elementFromPoint(...list[0])!;
    const send = (name: string, [clientX, clientY]: [number, number]) => target.dispatchEvent(new PointerEvent(name,
      { pointerId: 21, pointerType: "touch", clientX, clientY, bubbles: true, cancelable: true, composed: true, isPrimary: true, button: 0, buttons: 1 }));
    send("pointerdown", list[0]);
    for (const p of list.slice(1)) { send("pointermove", p); await new Promise(r => setTimeout(r, 8)); }
    send("pointerup", list[list.length - 1]);
  }, line(x, y, toX, toY));
}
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
  await expect(action(page, "編集")).toBeVisible();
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
