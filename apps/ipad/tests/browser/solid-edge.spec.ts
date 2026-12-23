import { expect, test, type Page } from "@playwright/test";
import { getSolidStrokes, shapePointTransform } from "../../../desktop/src/features/drawing";
import { action, library, make, material, one, panel, row, start, tab, tap, touch } from "./material";
import { button, stylus } from "./notebook";

/**
 * One edge of a solid with a line of its own, as in the editor of the material: the first tap takes the solid, and the
 * next one on a line of it takes that edge.
 */
type Solid = Parameters<typeof getSolidStrokes>[0];
const solid = (id: string, x: number, y: number, more: object = {}) => ({ ...make("prism4", id, x, y, 200, 180), ...more }) as Solid;
/** Two edges in front, with a place on each which is beside all the others. */
const UPRIGHT = { index: 9, share: .3 }, TOP = { index: 4, share: .25 };
type Edge = typeof UPRIGHT;
/** A place in the box of a solid as the page draws it, on the screen. */
async function onScreen(page: Page, shape: Solid, x: number, y: number): Promise<[number, number]> {
  return page.locator(".editor-canvas .page-canvas").first().evaluate((canvas, { x, y }): [number, number] => {
    const box = canvas.getBoundingClientRect(), scale = box.width / (canvas as HTMLElement).offsetWidth;
    return [box.left + x * scale, box.top + y * scale];
  }, shapePointTransform(shape)({ x: shape.x + x, y: shape.y + y }));
}
const on = (page: Page, shape: Solid, { index, share }: Edge) => {
  const [a, b] = getSolidStrokes(shape).find(s => s.index === index)!.points;
  return onScreen(page, shape, a.x + (b.x - a.x) * share, a.y + (b.y - a.y) * share);
};
const mark = (page: Page) => page.locator("[data-solid-edge-highlight]");
/** The mark lies on the edge which was touched. As in the editor of the material, the line of the frame moves it by its 1.5 px to the right and down. */
async function expectMarked(page: Page, shape: Solid, { index }: Edge) {
  await expect(mark(page)).toHaveAttribute("data-solid-edge-highlight", String(index));
  const [x, y] = await on(page, shape, { index, share: .5 }), box = (await mark(page).locator(".core").boundingBox())!;
  expect(Math.hypot(box.x + box.width / 2 - x, box.y + box.height / 2 - y)).toBeLessThan(3);
}
const lines = async (page: Page, id: string) => (await one(page, id)).props as { dash: string; size: string; color: string; solidEdgeDash: string[]; solidEdgeSize?: string[] };
const only = <T>(list: readonly T[], index: number, value: T) => list.map((own, i) => i === index ? value : own);

test("選んだ立体の線に触れると、その辺だけの太さと線種になり、線の外に触れると全体に戻る。PC のコードで開いても同じに見える", async ({ page }, info) => {
  const box = solid("box", 120, 480), before = box.props.solidEdgeDash!, lib = await library(page, info, [box, solid("other", 480, 480)]);
  await tap(page, "box");
  await expect(mark(page)).toHaveCount(0);
  const at = await on(page, box, UPRIGHT), { index: first } = UPRIGHT;
  await touch(page, ...at);
  await expectMarked(page, box, UPRIGHT);
  await action(page, "線").tap();
  await action(page, "太さ 9").tap();
  expect(await lines(page, "box")).toMatchObject({ size: "m", solidEdgeSize: before.map((_, i) => i === first ? "xl" : "m"), solidEdgeDash: before });

  // The panel shows the line of the edge, and changes only that. The color is one of the whole solid.
  await action(page, "書式").tap();
  await tab(page, "線");
  const pressed = (name: string) => row(page, name).locator("[aria-pressed=true]");
  await expect(pressed("線幅")).toHaveAttribute("title", "極太");
  await row(page, "線種").getByRole("button").nth(1).tap();
  expect((await lines(page, "box")).solidEdgeDash).toEqual(only(before, first, "dashed"));
  await panel(page).getByRole("listbox", { name: "標準カラー" }).getByRole("option").nth(12).tap();
  const styled = await lines(page, "box");
  expect(styled).toMatchObject({ dash: "solid", solidEdgeDash: only(before, first, "dashed") });
  expect(styled.color).not.toBe(box.props.color);
  await panel(page).getByRole("button", { name: "閉じる" }).tap();

  // Another edge, and beside all of them the solid again.
  await touch(page, ...await on(page, box, TOP));
  await expectMarked(page, box, TOP);
  await touch(page, ...await onScreen(page, box, 100, 90));
  await expect(mark(page)).toHaveCount(0);
  await expect(page.locator(".notebook-selection")).toBeVisible();

  // A step back takes the edge back, which is still the one that is changed.
  await touch(page, ...at);
  await action(page, "線").tap();
  await action(page, "太さ 1.2").tap();
  expect((await lines(page, "box")).solidEdgeSize![first]).not.toBe("xl");
  await button(page, "取り消す").tap();
  expect(await lines(page, "box")).toEqual(styled);
  await expectMarked(page, box, UPRIGHT);
  // Another figure has no edge chosen.
  await tap(page, "other");
  await expect(mark(page)).toHaveCount(0);
  const own = await lib.roundTrip();
  expect(own.find(s => s.id === "box")!.props).toEqual(styled);
  expect((own.find(s => s.id === "other")!.props as typeof styled).solidEdgeDash).toEqual(before);
});

test("回した立体と反転した立体でも、鉛筆で触れた辺が選ばれる", async ({ page }) => {
  const turned = solid("turned", 120, 480, { rotation: Math.PI / 5 }), mirrored = solid("mirrored", 480, 480, { flipX: true });
  await start(page, material([turned, mirrored]));
  for (const [shape, edge] of [[turned, UPRIGHT], [mirrored, TOP]] as const) {
    const at = await on(page, shape, edge);
    await stylus(page, [at]);
    await expect(page.locator(".notebook-selection")).toBeVisible();
    await expect(mark(page)).toHaveCount(0);
    await stylus(page, [at]);
    await expectMarked(page, shape, edge);
  }
  // A locked one has no edges to be changed.
  await page.getByRole("button", { name: "その他の操作" }).tap();
  await page.getByRole("menuitem", { name: "ロック", exact: true }).tap();
  await expect(mark(page)).toHaveCount(0);
});
