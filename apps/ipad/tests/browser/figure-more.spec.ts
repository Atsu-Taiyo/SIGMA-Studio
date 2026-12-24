import { expect, test, type Page } from "@playwright/test";
import { action, actions, apart, item, kept, library, make, one, paint, panel, start, material, tab, tap, touch, type Kept } from "./material";
import { button, line, shape, stylus, text } from "./notebook";

/**
 * What else can be done with a figure in the editor of the material: turn it by hand, put it by numbers, make another
 * kind of it, and write in a callout. What is changed here is saved, opened with the code of the desktop app, and looks
 * the same there.
 */
const grip = async (page: Page, name: string): Promise<[number, number]> => {
  const { x, y, width, height } = (await page.locator(`[data-grip="${name}"]`).boundingBox())!;
  return [x + width / 2, y + height / 2];
};
/** Takes hold of a grip and draws it to another place, where it is let go unless told. */
async function drag(page: Page, name: string, to: (from: [number, number]) => [number, number], lift = true) {
  const from = await grip(page, name);
  await page.mouse.move(...from); await page.mouse.down();
  await page.mouse.move(...to(from), { steps: 6 });
  if (lift) await page.mouse.up();
  await page.waitForTimeout(150);
}
/** Turned about the middle of what is chosen. */
const about = (middle: [number, number], degrees: number) => ([x, y]: [number, number]): [number, number] => {
  const by = degrees * Math.PI / 180, dx = x - middle[0], dy = y - middle[1];
  return [middle[0] + dx * Math.cos(by) - dy * Math.sin(by), middle[1] + dx * Math.sin(by) + dy * Math.cos(by)];
};
const middleOf = async (page: Page, id: string): Promise<[number, number]> => { const b = await shape(page, id); return [b.x + b.width / 2, b.y + b.height / 2]; };
const degrees = ({ rotation = 0 }: Kept) => Math.round(rotation * 1800 / Math.PI) / 10;
const field = (page: Page, name: string) => panel(page).getByRole("spinbutton", { name, exact: true });
const numbers = async (page: Page) => { await action(page, "その他").tap(); await item(page, "位置とサイズ").tap(); await expect(panel(page)).toBeFocused(); };
const callout = (id: string, x: number, y: number, value: string) => { const made = make("callout", id, x, y, 200, 120) as unknown as Kept; return { ...made, props: { ...made.props, blocks: [text(id + "-1", value)] } }; };
const letters = ({ props }: Kept) => (props.blocks as { children: { text?: string }[] }[]).map(({ children }) => children.map(c => c.text).join("")).join("\n");
const MM = 96 / 25.4;

test("上のつまみで好きな角度に回せ、回した図形は自分の向きのまま大きさを変えられる", async ({ page }, info) => {
  const lib = await library(page, info, [make("rectangle", "box", 300, 420, 200, 100), make("line", "line", 90, 700, 150, 60)]);
  await tap(page, "box");
  const middle = await middleOf(page, "box");
  await drag(page, "turn", about(middle, 29), false);
  // It lies as the hand has turned it, and the page shows it before the note has it. With Shift it keeps to every 15°, as in the editor of the material.
  await expect(page.locator(".overlay-drag-readout")).toHaveText("29°");
  await page.keyboard.down("Shift");
  await expect(page.locator(".overlay-drag-readout")).toHaveText("30°");
  expect(degrees(await one(page, "box"))).toBe(0);
  const label = (await page.locator(".overlay-drag-readout").boundingBox())!;
  expect(apart(label, await shape(page, "box"))).toBe(true);
  await page.mouse.up(); await page.keyboard.up("Shift");
  await expect(page.locator(".overlay-drag-readout")).toHaveCount(0);
  const turned = await one(page, "box");
  expect(degrees(turned)).toBe(30);
  expect(turned.props).toMatchObject({ w: 200, h: 100 });

  // The frame lies as the figure does. Its right side is pulled along it, and the left one stays.
  const frame = page.locator(".notebook-selection"), [w, e] = [await grip(page, "w"), await grip(page, "e")];
  expect(e[1] - w[1]).toBeGreaterThan(50);
  expect(await frame.evaluate(el => el.style.rotate)).toMatch(/^0\.52/);
  await drag(page, "e", ([x, y]) => [x + 60 * Math.cos(Math.PI / 6), y + 60 * Math.sin(Math.PI / 6)]);
  const wide = await one(page, "box"), scale = (e[0] - w[0]) / Math.cos(Math.PI / 6) / 200;
  expect(wide.props.w as number * scale).toBeCloseTo(200 * scale + 60, 0); expect(wide.props.h).toBeCloseTo(100, 6);
  const still = await grip(page, "w");
  expect(Math.hypot(still[0] - w[0], still[1] - w[1])).toBeLessThan(1.5);
  // The bar and the grip leave each other in peace.
  const knob = (await page.locator('[data-grip="turn"]').boundingBox())!;
  expect(apart((await actions(page).boundingBox())!, knob)).toBe(true);
  // One step back each.
  await button(page, "取り消す").tap(); await button(page, "取り消す").tap();
  expect(degrees(await one(page, "box"))).toBe(0);
  await button(page, "やり直す").tap(); await button(page, "やり直す").tap();
  // A line has its ends to be turned by, as in the editor of the material.
  await touch(page, ...await middleOf(page, "line"));
  await expect(page.locator('[data-kind="point"]')).toHaveCount(2);
  await expect(page.locator('[data-kind="turn"]')).toHaveCount(0);
  const own = await lib.roundTrip();
  expect(degrees(own.find(s => s.id === "box")!)).toBe(30);
});

test("位置・大きさ・角度を数値で決められ、打った桁はひとまとめに戻る", async ({ page }, info) => {
  const lib = await library(page, info, [make("rectangle", "box", 120, 420, 180, 120), make("rectangle", "other", 90, 800, 120, 90)]);
  await tap(page, "box");
  await numbers(page);
  await expect(field(page, "幅")).toHaveValue(String(Math.round(180 / MM * 10) / 10));
  await field(page, "幅").fill("");
  await field(page, "幅").pressSequentially("60", { delay: 30 });
  expect((await one(page, "box")).props).toMatchObject({ w: 60 * MM, h: 120 });
  await field(page, "角度").fill("30");
  expect(degrees(await one(page, "box"))).toBe(30);
  // The figure is in sight while it is changed.
  await page.waitForTimeout(300);
  expect(apart((await panel(page).boundingBox())!, await shape(page, "box"))).toBe(true);
  // − and + are large steps for a finger.
  const { x } = await one(page, "box");
  await panel(page).getByRole("button", { name: "Xを増やす" }).tap(); await panel(page).getByRole("button", { name: "Xを増やす" }).tap();
  expect((await one(page, "box")).x - x).toBeCloseTo(2 * MM, 0);
  for (const { width, height } of await panel(page).getByRole("button", { name: /を(増やす|減らす)$/ }).evaluateAll(all => all.map(b => b.getBoundingClientRect().toJSON()))) expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
  for (let i = 0; i < 3; i++) await button(page, "取り消す").tap();
  // Both digits of the width are one step.
  expect((await one(page, "box")).props.w).toBe(60 * MM); expect(degrees(await one(page, "box"))).toBe(0);
  await button(page, "取り消す").tap();
  expect(await one(page, "box")).toMatchObject({ x: 120, y: 420, props: { w: 180, h: 120 } });
  // The figure stays chosen, and the numbers follow it back and forth.
  await expect(field(page, "角度")).toHaveValue("0"); await expect(field(page, "幅")).toHaveValue(String(Math.round(180 / MM * 10) / 10));
  for (let i = 0; i < 4; i++) await button(page, "やり直す").tap();

  // Another figure shows its own numbers, and the sheet is what it is lined up with.
  await tap(page, "other");
  await expect(field(page, "幅")).toHaveValue(String(Math.round(120 / MM * 10) / 10));
  await panel(page).getByRole("button", { name: "右揃え", exact: true }).or(panel(page).getByRole("button", { name: "右", exact: true })).tap();
  await expect.poll(async () => { const { x, props } = await one(page, "other"); return Math.round((x + (props.w as number)) / MM); }).toBe(210);
  await panel(page).getByRole("button", { name: "戻る" }).tap();
  await expect(panel(page).getByRole("button", { name: "位置とサイズ" })).toBeVisible();
  await lib.roundTrip();
});

test("横のつまみで幅を変えた文字の箱は、行が増えた分だけ高くなる", async ({ page }, info) => {
  const note = make("text", "note", 90, 300, 320, 60) as unknown as Kept;
  const long = "三角形の内角の和は180度であることを、平行線の錯角を使って説明しなさい。";
  const lib = await library(page, info, [{ ...note, props: { ...note.props, blocks: [text("note-1", long)] } }, callout("say", 200, 560, long)]);
  const height = async (id: string) => (await one(page, id)).props.h as number;
  for (const id of ["note", "say"]) {
    await tap(page, id);
    const { props: { w } } = await one(page, id);
    await drag(page, "e", ([x, y]) => [x - 110, y]);
    expect((await one(page, id)).props.w).toBeLessThan(w as number - 90);
    // What is written has room, and the frame goes around all of it.
    const lines = () => page.locator(`.page-canvas [data-overlay-shape-id="${id}"] .overlay-text-shape-content`).first().evaluate(el => (el as HTMLElement).scrollHeight);
    if (id === "note") await expect.poll(async () => Math.abs(await height(id) - await lines())).toBeLessThanOrEqual(2);
    else await expect.poll(async () => await height(id) - await lines()).toBeGreaterThanOrEqual(23);
    const narrow = await height(id);
    // Both are one step back.
    await button(page, "取り消す").tap();
    await expect.poll(async () => (await one(page, id)).props.w).toBe(w);
    await button(page, "やり直す").tap();
    await expect.poll(() => height(id)).toBe(narrow);
  }
  await lib.roundTrip();
});

test("図形の種類を、場所と書式を残したまま変えられる", async ({ page }, info) => {
  const lib = await library(page, info, [make("rectangle", "box", 120, 420, 180, 120)]);
  await tap(page, "box");
  await paint(page, "内部塗りつぶし", "#a5cf3a");
  const before = await one(page, "box");
  await action(page, "その他").tap();
  await item(page, "図形の種類を変更").tap();
  for (const { width, height } of await page.locator(".overlay-shape-type-grid [role=menuitem]").evaluateAll(all => all.map(b => b.getBoundingClientRect().toJSON()))) expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
  await item(page, "正六角形").tap();
  const after = await one(page, "box");
  expect(after).toMatchObject({ x: before.x, y: before.y, props: { geo: "regularPolygon", w: 180, h: 120, fill: "solid", fillColor: before.props.fillColor } });
  await expect(page.locator(".notebook-selection")).toBeVisible();
  await lib.roundTrip();
});

test("吹き出しを描いて中に書け、しっぽの先と角の丸みも動かせる", async ({ page }, info) => {
  const lib = await library(page, info, []);
  await button(page, "図形").tap();
  await button(page, "ほかの図形").tap();
  await page.locator(".notebook-pop").getByRole("button", { name: "吹き出し", exact: true }).tap();
  await page.keyboard.press("Escape");
  await stylus(page, line(200, 420, 460, 560));
  const [{ id }] = await kept(page);
  expect(await one(page, id)).toMatchObject({ type: "callout" });
  await button(page, "なげなわ").tap();
  await tap(page, id);
  // Its letters are set as those of a text box, and it has a line, but no inside of its own.
  await action(page, "編集").tap();
  await expect(page.locator(".notebook-shape-editor .ProseMirror")).toBeFocused();
  await page.keyboard.type("ここに注目");
  // The bubble stays in sight around what is written.
  const bubble = await shape(page, id), writing = (await page.locator(".notebook-shape-editor .ProseMirror").boundingBox())!;
  expect(writing.x).toBeGreaterThanOrEqual(bubble.x); expect(writing.x + writing.width).toBeLessThanOrEqual(bubble.x + bubble.width + 1);
  await page.locator(".overlay-table-floating-toolbar").getByRole("button", { name: "閉じる" }).tap();
  expect(letters(await one(page, id))).toBe("ここに注目");
  await action(page, "書式").tap(); await tab(page, "文字");
  await panel(page).getByRole("button", { name: "太字", exact: true }).tap();
  await panel(page).getByRole("button", { name: "閉じる" }).tap();
  expect((await one(page, id)).props.blocks).toMatchObject([{ children: [{ text: "ここに注目", marks: ["bold"] }] }]);

  const before = await one(page, id);
  await drag(page, "point-1", ([x, y]) => [x + 90, y + 40]);
  const tail = await one(page, id);
  expect(tail.props.tail).not.toEqual(before.props.tail); expect([tail.x, tail.props.w]).toEqual([before.x, before.props.w]);
  // The point of the corner lies close to that of the frame. Each is taken where the tip meets it.
  await drag(page, "point-0", ([x, y]) => [x + 20, y + 20]);
  const round = await one(page, id);
  expect(round.props.radius).toBeGreaterThan(before.props.radius as number); expect(round.props.w).toBe(before.props.w);
  await drag(page, "nw", ([x, y]) => [x - 30, y - 20]);
  const large = await one(page, id);
  expect(large.props.w).toBeGreaterThan(before.props.w as number); expect(large.x).toBeLessThan(before.x);
  const own = await lib.roundTrip();
  expect(letters(own[0])).toBe("ここに注目");
});

test("文字の道具で吹き出しを押すと、その中に書ける", async ({ page }) => {
  await start(page, material([callout("say", 200, 420, "条件")]));
  await button(page, "テキスト・数式").tap();
  await touch(page, ...await middleOf(page, "say").then(([x, y]) => [x, y - 20] as const));
  await expect(page.locator('.page-canvas [data-overlay-shape-id="say"] .ProseMirror')).toBeFocused();
  // The small handles of the desktop layout are none for a finger.
  await expect(page.locator(".overlay-point-handle, .overlay-resize-handle:not(.hit-only)").filter({ visible: true })).toHaveCount(0);
  await page.keyboard.press("End");
  await page.keyboard.type("を満たす");
  await touch(page, 600, 900);
  await expect.poll(async () => letters(await one(page, "say"))).toBe("条件を満たす");
  // No box of its own has been made beside or in it.
  expect(await kept(page)).toHaveLength(1);
});
