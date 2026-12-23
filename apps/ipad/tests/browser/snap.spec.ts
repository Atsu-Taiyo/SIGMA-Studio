import { expect, test, type Page } from "@playwright/test";
import { action, kept, library, make, material, one, start, touch, type Kept } from "./material";
import { button, givePen, line, shape, stylus, text } from "./notebook";

/**
 * What is dragged comes to lie on the other figures, and the end of a line is joined to the figure it is pulled onto:
 * with the reckoning, the guides and the data of the editor of the material.
 */
type Spot = [number, number];
const box = (id: string, x: number, y: number, w = 160, h = 100) => make("rectangle", id, x, y, w, h);
const joinedTo = (shape: Kept) => [shape.props.startConnection, shape.props.endConnection].map(end => (end as { shapeId: string } | undefined)?.shapeId);
const guides = (page: Page) => page.locator(".overlay-snap-guide-line");
const outline = (page: Page) => page.locator(".overlay-connection-guide");
const scaleOf = async (page: Page, id: string) => (await shape(page, id)).width / ((await one(page, id)).props.w as number);
/** The ends of a line which is seen, on the screen. */
const ends = (page: Page, selector: string) => page.locator(selector).first().evaluate(el => {
  const line = el.querySelector<SVGGeometryElement>("svg :is(path, polyline, line)")!, to = line.getScreenCTM()!;
  return [0, line.getTotalLength()].map(at => { const p = line.getPointAtLength(at).matrixTransform(to); return { x: p.x, y: p.y }; });
});
const onPage = (id: string) => `.page-canvas [data-overlay-shape-id="${id}"]:not(.notebook-reshaped *)`;
const near = ({ x, y }: { x: number; y: number }) => ({ x: expect.closeTo(x, 0), y: expect.closeTo(y, 0) });
const middleOf = async (page: Page, id: string, side: "left" | "right") => { const b = await shape(page, id); return { x: side === "left" ? b.x : b.x + b.width, y: b.y + b.height / 2 }; };

/** A finger takes hold of what lies at a place and pulls it. It stays there until `drop`, so that what is shown can be looked at. */
async function drag(page: Page, from: Spot, to: Spot) {
  await givePen(page);
  await page.evaluate(async list => {
    const target = document.elementFromPoint(...list[0])!;
    const send = (name: string, [clientX, clientY]: [number, number]) => target.dispatchEvent(new PointerEvent(name,
      { pointerId: 22, pointerType: "touch", clientX, clientY, bubbles: true, cancelable: true, composed: true, isPrimary: true, button: 0, buttons: 1 }));
    Object.assign(window, { drop: () => send("pointerup", list[list.length - 1]) });
    send("pointerdown", list[0]);
    for (const p of list.slice(1)) { send("pointermove", p); await new Promise(r => setTimeout(r, 8)); }
  }, line(...from, ...to));
  await page.waitForTimeout(60);
}
/** The middle of a figure which is chosen, by which it is moved. */
const middle = async (page: Page, id: string): Promise<Spot> => { const b = await shape(page, id); return [b.x + b.width / 2, b.y + b.height / 2]; };
/** A tap on the upper edge of a figure. Its sides are where lines are joined to it. */
const take = async (page: Page, id: string) => {
  const b = await shape(page, id);
  await touch(page, b.x + b.width / 4, b.y + 2);
  await expect(page.locator(".notebook-chrome .overlay-selection-box")).toBeVisible();
};
const drop = async (page: Page) => { await page.evaluate(() => (window as unknown as { drop(): void }).drop()); await page.waitForTimeout(200); };
const grip = async (page: Page, name: string): Promise<Spot> => { const { x, y, width, height } = (await page.locator(`[data-grip="${name}"]`).boundingBox())!; return [x + width / 2, y + height / 2]; };
const lines = async (page: Page, kind = "線") => {
  if (await button(page, "図形").getAttribute("aria-pressed") !== "true") await button(page, "図形").tap();
  await button(page, kind).tap();
};

test("動かした図形は、ほかの図形の端と真ん中にそろい、そろった線が出る。取り消し1回で戻る", async ({ page }, info) => {
  const note = await library(page, info, [box("a", 120, 320), box("b", 420, 560)]), scale = await scaleOf(page, "a");
  await take(page, "b");
  const from = await middle(page, "b"), [left, target] = [(await shape(page, "b")).x, (await shape(page, "a")).x];
  await drag(page, from, [from[0] - (left - target) + 6, from[1] + 40]);
  await expect(guides(page)).toHaveCount(1);
  // The figure and its frame lie where they will stay.
  expect((await shape(page, "b")).x).toBeCloseTo(target, 0);
  expect((await page.locator(".notebook-chrome .overlay-selection-box").last().boundingBox())!.x).toBeCloseTo(target, 0);
  await drop(page);
  await expect(guides(page)).toHaveCount(0);
  expect((await shape(page, "b")).x).toBeCloseTo(target, 0);
  expect((await one(page, "b")).x).toBeCloseTo((await one(page, "a")).x, 5);
  expect((await one(page, "b")).y).toBeCloseTo(560 + 40 / scale, 0);
  // Away from all others it lies where it is put.
  const away = await middle(page, "b");
  await drag(page, away, [away[0] + 47, away[1] + 53]);
  await expect(guides(page)).toHaveCount(0);
  await drop(page);
  expect((await shape(page, "b")).x).toBeCloseTo(target + 47, 0);
  await button(page, "取り消す").tap();
  await expect.poll(async () => (await shape(page, "b")).x).toBeCloseTo(target, 0);
  await note.roundTrip();
});

test("つまみで引いた辺も、ほかの図形の端にそろう", async ({ page }, info) => {
  const note = await library(page, info, [box("a", 120, 320), box("b", 420, 560)]);
  await take(page, "b");
  const from = await grip(page, "w"), right = (await shape(page, "a")).x + (await shape(page, "a")).width, left = (await shape(page, "b")).x;
  await drag(page, from, [from[0] - (left - right) - 5, from[1]]);
  await expect(guides(page)).toHaveCount(1);
  await drop(page);
  const [a, b] = [await one(page, "a"), await one(page, "b")];
  expect(b.x).toBeCloseTo(a.x + (a.props.w as number), 5);
  expect(b.x + (b.props.w as number)).toBeCloseTo(580, 5);
  await note.roundTrip();
});

test("線の端を図形につなぐと、図形を動かしても付いてくる", async ({ page }, info) => {
  const note = await library(page, info, [box("a", 120, 320), box("b", 460, 560)]);
  await lines(page);
  const [from, to] = [await middleOf(page, "a", "right"), await middleOf(page, "b", "left")];
  await stylus(page, line(from.x + 4, from.y + 3, to.x - 5, to.y + 4), { lift: false });
  // The figure under the end shows where it can be joined.
  await expect(outline(page).locator(".active")).toHaveCount(1);
  expect(await ends(page, ".notebook-preview [data-overlay-shape-id]")).toEqual([near(from), near(to)]);
  await stylus(page, [[to.x - 5, to.y + 4]], { down: false });
  await expect(outline(page)).toHaveCount(0);
  const drawn = (await kept(page)).find(s => s.type === "line")!, own = drawn.id;
  expect(joinedTo(drawn)).toEqual(["a", "b"]);

  await take(page, "b");
  const at = await middle(page, "b");
  await drag(page, at, [at[0] + 70, at[1] - 90]);
  // While it is dragged the line is seen between the two, and the one of the note is not.
  const moved = { x: to.x + 70, y: to.y - 90 };
  expect((await ends(page, `[data-overlay-shape-id="following-${own}"]`))).toEqual([near(from), near(moved)]);
  await expect(page.locator(onPage(own)).first()).toBeHidden();
  await drop(page);
  await expect(page.locator(onPage(own)).first()).toBeVisible();
  expect(await ends(page, onPage(own))).toEqual([near(from), near(moved)]);
  await button(page, "取り消す").tap();
  await expect.poll(() => ends(page, onPage(own))).toEqual([near(from), near(to)]);
  await button(page, "やり直す").tap();
  await expect.poll(() => ends(page, onPage(own))).toEqual([near(from), near(moved)]);

  // Made larger, the figure takes the end of the line along as well.
  await page.locator(".notebook-selection").waitFor();
  const w = await grip(page, "w");
  await drag(page, w, [w[0] - 37, w[1]]);
  expect((await ends(page, `[data-overlay-shape-id="following-${own}"]`))[1]).toEqual(near({ x: moved.x - 37, y: moved.y }));
  await drop(page);
  expect((await ends(page, onPage(own)))[1]).toEqual(near({ x: moved.x - 37, y: moved.y }));
  expect(joinedTo((await note.roundTrip()).find(s => s.id === own)!)).toEqual(["a", "b"]);
});

test("引いてある線の端も、つまみで図形につなぎ、離して外せる", async ({ page }, info) => {
  const note = await library(page, info, [box("a", 120, 320), box("b", 460, 560), make("line", "line", 340, 420, 60, 60)]);
  await touch(page, ...await middle(page, "line"));
  await expect(page.locator(".notebook-selection")).toBeVisible();
  const before = await ends(page, onPage("line")), to = await middleOf(page, "b", "left"), from = await grip(page, "point-1");
  await drag(page, from, [to.x + 5, to.y - 3]);
  await expect(outline(page).locator(".active")).toHaveCount(1);
  await drop(page);
  expect(joinedTo(await one(page, "line"))).toEqual([undefined, "b"]);
  expect(await ends(page, onPage("line"))).toEqual([near(before[0]), near(to)]);
  // The frame lies at the ends of the line which is seen, and the other end can be pulled as well.
  expect(await grip(page, "point-1")).toEqual([expect.closeTo(to.x, 0), expect.closeTo(to.y, 0)]);
  const first = await grip(page, "point-0"), side = await middleOf(page, "a", "right");
  await drag(page, first, [side.x + 2, side.y + 5]);
  await drop(page);
  expect(joinedTo(await one(page, "line"))).toEqual(["a", "b"]);
  // Pulled away it is joined to nothing.
  const end = await grip(page, "point-1");
  await drag(page, end, [end[0] - 60, end[1] + 90]);
  await drop(page);
  expect(joinedTo(await one(page, "line"))).toEqual(["a", undefined]);
  const own = (await note.roundTrip()).find(s => s.id === "line")!;
  expect(joinedTo(own)).toEqual(["a", undefined]);
});

test("本文に付いて動いた図形をつないだ線も、見えている所で選べて、端だけが動く", async ({ page }) => {
  // Both were placed when the text above them was shorter: they are drawn further down than their numbers say.
  const hung = (shape: object, dy: number) => ({ ...shape, anchor: { type: "block", blockId: "p_b", dy } });
  const joined = { ...make("line", "line", 280, 270, 180, 60) } as unknown as Kept;
  Object.assign(joined.props, { startConnection: { shapeId: "a", rx: 1, ry: .5 }, endConnection: { shapeId: "b", rx: 0, ry: .5 } });
  await start(page, material([hung(box("a", 120, 220), 60), hung(box("b", 460, 280), 120), joined], {}, [...Array.from({ length: 14 }, (_, i) => text("p" + i, "上の段落 " + i)), text("p_b", "図の付いている段落")]) as never);
  const [from, to] = [await middleOf(page, "a", "right"), await middleOf(page, "b", "left")];
  expect((await one(page, "a")).y).toBe(220);
  expect(await ends(page, onPage("line"))).toEqual([near(from), near(to)]);
  await touch(page, (from.x + to.x) / 2, (from.y + to.y) / 2);
  await expect(page.locator(".notebook-selection")).toBeVisible();
  expect([await grip(page, "point-0"), await grip(page, "point-1")]).toEqual([from, to].map(({ x, y }) => [expect.closeTo(x, 0), expect.closeTo(y, 0)]));
  await drag(page, [to.x, to.y], [to.x - 50, to.y + 140]);
  await drop(page);
  expect(await ends(page, onPage("line"))).toEqual([near(from), near({ x: to.x - 50, y: to.y + 140 })]);
  expect(joinedTo(await one(page, "line"))).toEqual(["a", undefined]);
});

test("ホワイトボードでも、そろい、つながる", async ({ page }) => {
  const doc = material([box("a", 420, 320, 100, 80), box("b", 760, 560, 100, 80)], {}, []) as { pageLayout?: object };
  await start(page, { ...doc, pageLayout: { ...doc.pageLayout, preset: "whiteboard", canvas: { type: "whiteboard" } } } as never);
  await lines(page);
  const [from, to] = [await middleOf(page, "a", "right"), await middleOf(page, "b", "left")];
  await stylus(page, line(from.x + 4, from.y, to.x - 4, to.y));
  const own = (await kept(page)).find(s => s.type === "line")!;
  expect(joinedTo(own)).toEqual(["a", "b"]);
  await take(page, "b");
  const at = await middle(page, "b"), [left, target] = [(await shape(page, "b")).x, (await shape(page, "a")).x];
  await drag(page, at, [at[0] - (left - target) + 5, at[1]]);
  await expect(guides(page)).toHaveCount(1);
  await drop(page);
  expect((await one(page, "b")).x).toBeCloseTo((await one(page, "a")).x, 5);
  expect((await ends(page, onPage(own.id)))[1]).toEqual(near(await middleOf(page, "b", "left")));
  await expect(action(page, "削除")).toBeVisible();
});
